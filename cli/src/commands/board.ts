import { flag, type Args } from "../args.js";
import type { Ctx } from "../context.js";
import { CliError } from "../errors.js";
import { nextLine } from "../next.js";
import { duckLabel, warningLine } from "../render.js";
import { openSession } from "../session.js";
import type { Duck, Out, PondState } from "../types.js";

/** A Duck's state in words. Idle shows nothing, as in the apps. */
export function stateWords(d: Duck): string {
  if (d.presence === "away") return "away";
  if (d.state === "working") return "working";
  if (d.state === "waiting") return "waiting for an answer";
  return "";
}

export function duckBoardLines(d: Duck): string[] {
  const head = [duckLabel(d), stateWords(d), d.task ? `Task #${d.task}` : ""].filter(Boolean).join(" · ");
  const lines = [head];
  const goal = d.goal ?? d.intent;
  if (goal) lines.push(`  goal: ${goal}`);
  const where = [d.branch ? `branch ${d.branch}` : "", d.claim?.length ? `claims ${d.claim.join(", ")}` : ""].filter(
    Boolean,
  );
  if (where.length) lines.push(`  ${where.join(" · ")}`);
  if (d.changed?.length) lines.push(`  ${d.changed.length} ${d.changed.length === 1 ? "file" : "files"} changed`);
  return lines;
}

export async function board(a: Args, c: Ctx): Promise<Out> {
  const s = await openSession(c, a);
  s.duck();
  await s.beat();
  const state = await s.call<PondState>("GET", `/cli/ponds/${s.pond().id}/state`);
  const lines = [`Pond ${state.pond.name}`];
  for (const d of state.ducks) lines.push(...duckBoardLines(d));
  if (!state.ducks.length) lines.push("Nobody has said hello yet.");
  return { data: { ducks: state.ducks, tasks: state.tasks, seq: state.seq }, lines, next: nextLine("board_shown", {}) };
}

export async function status(a: Args, c: Ctx): Promise<Out> {
  const s = await openSession(c, a);
  const state = await s.call<PondState>("GET", `/cli/ponds/${s.pond().id}/state`);
  const count = (k: string) => state.tasks.filter((t) => t.state === k).length;
  const working = state.ducks.filter((d) => d.state === "working").length;
  const open = state.questions.filter((q) => !q.answered).length;
  const lines = [
    `${state.pond.name}: ${state.ducks.length} ${state.ducks.length === 1 ? "Duck" : "Ducks"} (${working} working), ${state.members.length} ${state.members.length === 1 ? "Member" : "Members"}.`,
    `Tasks: ${count("open")} open, ${count("taken")} taken, ${count("blocked")} blocked, ${count("done")} done.`,
  ];
  if (open) lines.push(`${open} ${open === 1 ? "question is" : "questions are"} waiting for an answer.`);
  return {
    data: {
      pond: state.pond,
      ducks: state.ducks.length,
      working,
      tasks: { open: count("open"), taken: count("taken"), blocked: count("blocked"), done: count("done") },
      questionsOpen: open,
    },
    lines,
    next: nextLine("status_shown", {}),
  };
}

function pathArgs(a: Args): string[] {
  return a.pos
    .flatMap((p) => p.split(","))
    .map((p) => p.trim())
    .filter(Boolean);
}

export async function claim(a: Args, c: Ctx): Promise<Out> {
  const paths = pathArgs(a);
  if (!paths.length)
    throw new CliError("Say which paths you're changing.", 'Run `squeak claim "src/api/**" "docs/**"`.', "bad_request");
  const s = await openSession(c, a);
  await s.beat();
  const goal = flag(a, "goal");
  if (goal) await s.post("goal", { text: goal });
  const r = await s.post("claim", { paths });
  const duck = s.duck();
  return {
    data: { claim: paths, warnings: r.warnings ?? [] },
    lines: [`${duck.name} claimed ${paths.join(", ")}.`, ...(r.warnings ?? []).map(warningLine)],
    next: nextLine("claimed", {}, { overlap: (r.warnings ?? []).some((w) => w.kind === "overlap") }),
  };
}

export async function unclaim(a: Args, c: Ctx): Promise<Out> {
  const s = await openSession(c, a);
  await s.beat();
  await s.post("unclaim");
  return { data: { claim: [] }, lines: [`${s.duck().name} cleared their claim.`], next: nextLine("claim_cleared", {}) };
}

export async function goal(a: Args, c: Ctx): Promise<Out> {
  const text = a.pos.join(" ").trim();
  if (!text)
    throw new CliError("Say what you're working on.", 'Run `squeak goal "Add refunds to the API"`.', "bad_request");
  const s = await openSession(c, a);
  await s.beat();
  await s.post("goal", { text });
  return { data: { goal: text }, lines: [`${s.duck().name} is working on: ${text}`], next: nextLine("goal_set", {}) };
}

export async function check(a: Args, c: Ctx): Promise<Out> {
  const paths = pathArgs(a);
  if (!paths.length)
    throw new CliError("Say which paths to check.", "Run `squeak check src/api/refunds.ts`.", "bad_request");
  const s = await openSession(c, a);
  const r = await s.asDuck<{ overlaps: { path: string; duck: Duck; claim: string[] }[] }>(
    "GET",
    `/cli/ponds/${s.pond().id}/check?paths=${encodeURIComponent(paths.join(","))}`,
  );
  const lines = r.overlaps.length
    ? r.overlaps.map((o) => warningLine({ kind: "overlap", path: o.path, duck: o.duck, claim: o.claim }))
    : [
        `${paths.length === 1 ? paths[0] : "Those paths"} ${paths.length === 1 ? "is" : "are"} not claimed by anyone else.`,
      ];
  return {
    data: { overlaps: r.overlaps },
    lines,
    next: nextLine("paths_checked", {}, { overlap: r.overlaps.length > 0 }),
  };
}
