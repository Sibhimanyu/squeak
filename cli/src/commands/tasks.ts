import { flag, type Args } from "../args.js";
import type { Ctx } from "../context.js";
import { CliError } from "../errors.js";
import { duckLabel, eventLine, OVERLAP_NEXT, taskNumber, warningLine, who } from "../render.js";
import { openSession } from "../session.js";
import type { Out, PondState, TaskRec } from "../types.js";

const SUBCOMMANDS = "add, give, take, release, block, done, split, list";

function paths(a: Args): string[] | undefined {
  const p = flag(a, "paths");
  return p
    ? p
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
    : undefined;
}

function taskLine(t: TaskRec): string {
  const holder = t.by ? ` (${duckLabel(t.by)})` : t.to ? ` (given to ${who(t.to)})` : "";
  const extra = t.state === "blocked" && t.reason ? ` - ${t.reason}` : t.pr ? ` ${t.pr}` : "";
  return `#${t.n} ${t.state}${holder}: ${t.title}${extra}`;
}

export async function task(a: Args, c: Ctx): Promise<Out> {
  const [sub, ...rest] = a.pos;
  const sa: Args = { ...a, pos: rest };
  const usage = (example: string): never => {
    throw new CliError(`That needs more: \`${example}\`.`, `Subcommands: ${SUBCOMMANDS}.`, "bad_request");
  };
  if (!sub) return usage("squeak task list");
  const s = await openSession(c, sa);
  if (sub === "list") {
    const state = await s.call<PondState>("GET", `/cli/ponds/${s.pond().id}/state`);
    const stateFlag = flag(a, "state");
    const owner = flag(a, "owner");
    const mine = new Set(s.st.ducks.map((d) => d.name.toLowerCase()));
    let tasks = state.tasks;
    if (stateFlag) tasks = tasks.filter((t) => t.state === stateFlag);
    if (owner) {
      const want = owner.replace(/^@/, "").toLowerCase();
      tasks = tasks.filter((t) => {
        const holder = (t.by?.name ?? who(t.to)).toLowerCase();
        return owner === "me" ? mine.has(holder) : holder === want;
      });
    }
    return {
      data: { tasks },
      lines: tasks.length ? tasks.map(taskLine) : ["No Tasks match."],
      next: tasks.some((t) => t.state === "open") ? "squeak task take <n>" : "squeak task add <title>",
    };
  }
  await s.beat();
  const done = async (kind: string, fields: Record<string, unknown>, next: string): Promise<Out> => {
    const r = await s.post(kind, fields);
    return {
      data: { event: r.event, warnings: r.warnings ?? [], ...(r.routed ? { routed: r.routed } : {}) },
      lines: [
        eventLine(r.event),
        ...(r.routed
          ? [`Routed to ${r.routed.to.name} by ${r.routed.why === "paths" ? "claimed paths" : "goal"}.`]
          : []),
        ...(r.warnings ?? []).map(warningLine),
      ],
      next: (r.warnings ?? []).some((w) => w.kind === "overlap") ? OVERLAP_NEXT : next,
    };
  };
  switch (sub) {
    case "add": {
      const title = rest.join(" ").trim();
      if (!title) return usage('squeak task add "Add the refund route" --detail "..." --to pip');
      const to = flag(a, "to")?.replace(/^@/, "");
      const parent = flag(a, "parent");
      return done(
        "task.add",
        {
          title,
          ...(flag(a, "detail") ? { detail: flag(a, "detail") } : {}),
          ...(to ? { to } : {}),
          ...(paths(a) ? { paths: paths(a) } : {}),
          ...(parent ? { parent: taskNumber(parent) } : {}),
        },
        "squeak task list",
      );
    }
    case "give": {
      if (rest.length < 2) return usage("squeak task give 3 pip");
      return done(
        "task.give",
        { task: taskNumber(rest[0]), to: (rest[1] as string).replace(/^@/, "") },
        "squeak inbox --wait 60",
      );
    }
    case "take":
      return done("task.take", { task: taskNumber(rest[0]) }, "squeak claim <paths>; more: squeak guide task");
    case "release":
      return done("task.release", { task: taskNumber(rest[0]) }, "squeak task list --state open");
    case "block": {
      const reason = flag(a, "reason") ?? rest.slice(1).join(" ").trim();
      if (!reason) return usage('squeak task block 3 "Waiting on the schema change"');
      return done("task.block", { task: taskNumber(rest[0]), reason }, "squeak inbox --wait 60");
    }
    case "done": {
      const summary = flag(a, "summary");
      const pr = flag(a, "pr");
      return done(
        "task.done",
        { task: taskNumber(rest[0]), ...(summary ? { summary } : {}), ...(pr ? { pr } : {}) },
        "squeak inbox; before you stop: squeak guide end",
      );
    }
    case "split": {
      const parent = taskNumber(rest[0]);
      const titles = rest.slice(1);
      if (!titles.length) return usage('squeak task split 3 "Write the route" "Write the tests"');
      const events = [];
      const lines: string[] = [];
      for (const title of titles) {
        const r = await s.post("task.add", { title, parent });
        events.push(r.event);
        lines.push(eventLine(r.event));
      }
      return { data: { events }, lines, next: "squeak task list" };
    }
    default:
      throw new CliError(`There's no \`task ${sub}\`.`, `Subcommands: ${SUBCOMMANDS}.`, "bad_request");
  }
}
