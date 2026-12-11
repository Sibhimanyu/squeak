import { flag, type Args } from "../args.js";
import type { Ctx } from "../context.js";
import { accountOf, linkGithub, signedInLine } from "./account.js";
import { loadLogin } from "../config.js";
import { loadDevice, sessionIdOf } from "../device.js";
import { findRepo } from "../git.js";
import { hookSession, withinCap } from "../hook.js";
import { canWaitInBackground, listenLines, WAIT_LINE } from "../listen.js";
import { nextFor, nextLine, stepOut } from "../next.js";
import { readState } from "../state.js";
import { detectHarness, normaliseHarness } from "../harness.js";
import { autoSetup } from "../setup.js";
import { duckLabel, ownerName } from "../render.js";
import { openSession, type Session } from "../session.js";
import type { Duck, Out, PondState } from "../types.js";

/** Say hello: the Pond makes a Duck for this agent session and local state remembers it. */
export async function sayHello(s: Session, sessionOverride?: string): Promise<Out> {
  const given = flag(s.a, "harness");
  const harness = given ? normaliseHarness(given) : detectHarness(s.c.env);
  const model = flag(s.a, "model");
  const intent = flag(s.a, "intent");
  // The harness session id and this computer's id let `squeak watch` resume this very session for a later Task.
  const session = sessionOverride ?? sessionIdOf(s.c.env);
  const device = await loadDevice(s.c).catch(() => undefined);
  const body = {
    harness,
    ...(model ? { model } : {}),
    ...(intent ? { intent } : {}),
    ...(session ? { session } : {}),
    ...(device ? { device: device.id } : {}),
  };
  const { duck, resumed } = await s.call<{ duck: Duck; resumed?: boolean }>(
    "POST",
    `/cli/ponds/${s.pond().id}/ducks`,
    body,
  );
  const owner = ownerName(duck) || s.login.name;
  const kind = duck.harness ?? harness;
  s.st.ducks = s.st.ducks.filter((d) => d.id !== duck.id);
  s.st.ducks.push({ id: duck.id, name: duck.name, harness: kind, owner, ...(session ? { session } : {}) });
  await s.save();
  const pond = s.pond();
  return {
    data: { duck: { id: duck.id, name: duck.name, harness: kind, owner }, pond, ...(resumed ? { resumed: true } : {}) },
    lines: [
      `You're ${duckLabel({ id: duck.id, name: duck.name, harness: kind, owner: { name: owner } })}, in Pond ${pond.name}.`,
    ],
  };
}

export async function hello(a: Args, c: Ctx): Promise<Out> {
  const s = await openSession(c, a);
  s.pond();
  const as = flag(a, "as");
  const account = accountOf(s.login);
  const linked = [...(await linkGithub(s.c, s.api, s.login)), ...(await autoSetup(c)).lines];
  const existing = as ? s.st.ducks.find((d) => d.name.toLowerCase() === as.replace(/^@/, "").toLowerCase()) : undefined;
  const given = flag(a, "goal") ?? flag(a, "intent");
  if (!existing) {
    const hi = await sayHello(s);
    // A goal given with --goal rides on the first hello (--intent already did).
    if (given && !flag(a, "intent")) await s.post("goal", { text: given });
    const step = nextFor("said_hello", { hasGoal: Boolean(given) }, { background: canWaitInBackground(c) });
    return {
      ...hi,
      data: { account, ...hi.data },
      lines: [signedInLine(account), ...linked, ...hi.lines, ...(given ? [] : [NO_GOAL_LINE]), ...listenLines(c)],
      ...stepOut(step),
    };
  }
  let hasGoal = Boolean(given);
  if (given) await s.post("goal", { text: given });
  else {
    await s.beat();
    const state = await s.call<PondState>("GET", `/cli/ponds/${s.pond().id}/state`);
    hasGoal = Boolean(state.ducks.find((d) => d.id === existing.id)?.goal);
  }
  const step = nextFor("said_hello", { hasGoal }, { background: canWaitInBackground(c) });
  return {
    data: { account, duck: existing, pond: s.pond() },
    lines: [
      signedInLine(account),
      ...linked,
      `You're ${existing.name} again in Pond ${s.pond().name}.`,
      ...(hasGoal ? [] : [NO_GOAL_LINE]),
      ...listenLines(c),
    ],
    ...stepOut(step),
  };
}

const NO_GOAL_LINE = "Your card shows no goal yet, so teammates can't see what you're doing.";

/**
 * The SessionStart hook: a Claude Code session in a Squeak repository gets its Duck (the same one when this session came
 * back), and is told to listen. Quiet everywhere else, never fails, never blocks past 2 s.
 */
export async function helloHook(a: Args, c: Ctx): Promise<string> {
  return withinCap(async () => {
    if (!(await loadLogin(c))) return "";
    const repo = await findRepo(c);
    if (!repo || !(await readState(repo.gitDir)).pond) return "";
    const session = await hookSession(c);
    const s = await openSession(c, a);
    const hi = await sayHello(s, session);
    const again = hi.data["resumed"] === true;
    const line = (hi.lines[0] ?? "").replace("You're", again ? "You're back as" : "You're");
    return [`Squeak: ${line}`, WAIT_LINE, `Next: ${nextLine("listening", {})}`].join("\n") + "\n";
  });
}

/** The SessionEnd hook: this session's Duck is away at once. Its Claims and Tasks wait for a resume. */
export async function byeHook(a: Args, c: Ctx): Promise<string> {
  return withinCap(async () => {
    if (!(await loadLogin(c))) return "";
    const repo = await findRepo(c);
    if (!repo || !(await readState(repo.gitDir)).pond) return "";
    const session = await hookSession(c);
    if (!session) return "";
    const s = await openSession(c, a);
    const duck = s.st.ducks.find((d) => d.session === session);
    if (duck) await s.call("POST", `/cli/ponds/${s.pond().id}/ducks/${duck.id}/away`);
    return "";
  });
}

export async function bye(a: Args, c: Ctx): Promise<Out> {
  const s = await openSession(c, a);
  const duck = s.duck();
  await s.call("DELETE", `/cli/ponds/${s.pond().id}/ducks/${duck.id}`);
  s.st.ducks = s.st.ducks.filter((d) => d.id !== duck.id);
  delete s.st.seen[duck.id];
  await s.save();
  return {
    data: { duck: duck.name, left: true },
    lines: [`${duck.name} said goodbye. Its open Tasks went back to open.`],
    next: nextLine("bye", { ducksLeft: s.st.ducks.length > 0 }),
  };
}

/** One line per Member: their role and Ducks, or "no Duck right now". */
export function memberLines(state: PondState): string[] {
  return state.members.map((m) => {
    const ducks = state.ducks
      .filter((d) => typeof d.owner === "object" && d.owner?.userId === m.userId)
      .map((d) => d.name);
    const role = m.role === "owner" ? "Owner" : "Member";
    return `  ${m.name} (${role}): ${ducks.length ? `Ducks ${ducks.join(", ")}` : "no Duck right now"}`;
  });
}

export async function who(a: Args, c: Ctx): Promise<Out> {
  const s = await openSession(c, a);
  const state = await s.call<PondState>("GET", `/cli/ponds/${s.pond().id}/state`);
  const mine = new Set(s.st.ducks.map((d) => d.id));
  const lines = state.ducks.map((d) => {
    const bits = [d.presence === "away" ? "away" : "active"];
    if (d.goal) bits.push(d.goal);
    return `${duckLabel(d)}${mine.has(d.id) ? " (you)" : ""} · ${bits.join(" · ")}`;
  });
  if (!lines.length) lines.push("Nobody has said hello in this Pond yet.");
  lines.push("Members (joined = Member; a Member may have no Duck right now):", ...memberLines(state));
  return { data: { ducks: state.ducks, members: state.members }, lines, next: nextLine("who_shown", {}) };
}
