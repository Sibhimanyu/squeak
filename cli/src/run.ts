import { parseArgs, type Args } from "./args.js";
import { defaultCtx, type Ctx } from "./context.js";
import { CliError, ExpiredSignIn, RemovedFromPond } from "./errors.js";
import { GUIDE_LINES, GUIDE_NEXT } from "./guide.js";
import { guide } from "./commands/guide.js";
import type { Out } from "./types.js";
import { github, login, logout, whoami } from "./commands/account.js";
import { access } from "./commands/access.js";
import { cliq } from "./commands/cliq.js";
import { clearLogin } from "./config.js";
import { check, claim, board, goal, status, unclaim } from "./commands/board.js";
import { bye, byeHook, hello, helloHook, who } from "./commands/duck.js";
import { invite, invites, join, leave, remove, start, uninvite } from "./commands/pond.js";
import { answer, ask, inbox, inboxHook, milestone, room, say, wait } from "./commands/room.js";
import { task } from "./commands/tasks.js";
import { housekeeping, update } from "./update.js";
import { healSessionHooks, setup } from "./setup.js";
import { autoGrantAccess } from "./auto-access.js";
import { VERSION } from "./version.js";
import { view } from "./view.js";
import { watch } from "./commands/watch.js";

export interface Result {
  stdout: string;
  exitCode: number;
}

export const COMMANDS: Record<string, (a: Args, c: Ctx) => Promise<Out>> = {
  start,
  login,
  logout,
  whoami,
  github,
  access,
  join,
  invite,
  invites,
  uninvite,
  remove,
  leave,
  hello,
  bye,
  who,
  say,
  room,
  inbox,
  wait,
  task,
  board,
  claim,
  unclaim,
  check,
  goal,
  ask,
  answer,
  milestone,
  status,
  view,
  watch,
  setup,
  cliq,
  guide,
  update,
};

function guideOut(): Out {
  return { data: { guide: GUIDE_LINES.join("\n") }, lines: GUIDE_LINES, next: GUIDE_NEXT };
}

const NO_GRANT = new Set(["login", "logout", "guide", "setup", "update", "view", "watch"]);

/** Gives GitHub access to Members the caller invited and who asked (see auto-access.ts), within 4 s of wall-clock time. */
async function grantsOf(name: string, c: Ctx): Promise<string[]> {
  if (NO_GRANT.has(name)) return [];
  let timer: NodeJS.Timeout | undefined;
  const cap = new Promise<string[]>((resolve) => {
    timer = setTimeout(() => resolve([]), 4000);
  });
  try {
    return await Promise.race([autoGrantAccess(c), cap]);
  } finally {
    clearTimeout(timer);
  }
}

async function finish(out: Out, a: Args, c: Ctx, name = ""): Promise<Result> {
  const granted = await grantsOf(name, c);
  if (granted.length) {
    out = {
      ...out,
      data: { ...out.data, accessGiven: granted },
      lines: a.json ? out.lines : [...out.lines, ...granted],
    };
  }
  const healed = name === "setup" ? [] : await healSessionHooks(c);
  if (healed.length)
    out = { ...out, data: { ...out.data, hooksAdded: true }, lines: a.json ? out.lines : [...out.lines, ...healed] };
  const h = await housekeeping(c);
  if (h.updated) out = { ...out, data: { ...out.data, updated: h.updated } };
  if (!a.json && h.lines.length) out = { ...out, lines: [...out.lines, ...h.lines] };
  return renderOut(out, a.json);
}

function renderOut(out: Out, json: boolean): Result {
  return { stdout: render(out, json), exitCode: out.exitCode ?? 0 };
}

function render(out: Out, json: boolean): string {
  if (json) return JSON.stringify({ ...out.data, ...(out.next ? { next: out.next } : {}) }) + "\n";
  if (!out.lines.length && !out.next) return "";
  return (
    [...out.lines, ...(out.next ? [`Next: ${out.next}`] : []), ...(out.more ?? []).map((m) => `Next: ${m}`)].join(
      "\n",
    ) + "\n"
  );
}

/** Run one command. Tests drive this in process; `bin.ts` calls it with the real world. */
export async function run(argv: string[], ctx: Partial<Ctx> = {}): Promise<Result> {
  const c: Ctx = { ...defaultCtx(), ...ctx };
  const a = parseArgs(argv);
  const [name, ...rest] = a.pos;
  try {
    if (a.flags["version"] === true) return { stdout: VERSION + "\n", exitCode: 0 };
    if (!name || name === "help" || (a.flags["help"] === true && !name))
      return { stdout: render(guideOut(), a.json), exitCode: 0 };
    if (name === "inbox" && a.flags["hook"] === true)
      return { stdout: await inboxHook({ ...a, pos: rest }, c), exitCode: 0 };
    if ((name === "hello" || name === "bye") && a.flags["hook"] === true)
      return { stdout: await (name === "hello" ? helloHook : byeHook)({ ...a, pos: rest }, c), exitCode: 0 };
    const command = COMMANDS[name];
    if (!command) {
      throw new CliError(`There's no command called ${name}.`, "Run `squeak` for the Guide.", "unknown_command");
    }
    if (a.flags["help"] === true) return { stdout: render(guideOut(), a.json), exitCode: 0 };
    try {
      return finish(await command({ ...a, pos: rest }, c), a, c, name);
    } catch (err) {
      if (!(err instanceof ExpiredSignIn) || name === "login") throw err;
      // The relay no longer accepts the stored sign-in: sign in again, then redo what was asked.
      await clearLogin(c);
      const again = await login({ ...a, pos: [], flags: { ...a.flags } }, c);
      if ((again.data as { state?: string }).state === "waiting_for_signin") return renderOut(again, a.json);
      return finish(await command({ ...a, pos: rest }, c), a, c, name);
    }
  } catch (err) {
    if (name === "inbox" && a.flags["hook"] === true) return { stdout: "", exitCode: 0 };
    // Told once, then forgotten: the agent has nothing to fix, so this is not a failure.
    if (err instanceof RemovedFromPond)
      return renderOut({ data: { error: err.code, message: err.message }, lines: [err.message] }, a.json);
    const e =
      err instanceof CliError
        ? err
        : new CliError(err instanceof Error ? err.message : String(err), undefined, "error");
    if (a.json) {
      return {
        stdout:
          JSON.stringify({
            error: e.code,
            message: e.message,
            ...(e.fix ? { fix: e.fix } : {}),
            ...(e.next ? { next: e.next } : {}),
          }) + "\n",
        exitCode: 1,
      };
    }
    const text = [e.message, ...(e.fix ? [`Fix: ${e.fix}`] : [])];
    if (e.next) text.push(`Next: ${e.next}`);
    if (e.guide) text.push("", ...GUIDE_LINES, `Next: ${GUIDE_NEXT}`);
    return { stdout: text.join("\n") + "\n", exitCode: 1 };
  }
}
