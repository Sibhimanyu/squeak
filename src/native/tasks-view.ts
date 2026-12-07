// TasksView: what the Tasks tool of the Mac's right toolbar draws, decided once here so no surface sorts or words it.
// `GET /native/projects/:id/tasks`. Pure: the route gathers the Pond's Task items, its Open Ducks and their chats' status;
// this turns them into three lanes (Needs you, Working, Done today), the "Ducks right now" strip and one summary line.
//
// Lane rule (first match wins, per Task), read from the Task's `work` view (WorkState's `TaskView.status.k`):
//   - needs you: `needsYou` (a real Need: a question, an approval, the three-failures rule) or `failed` (it stopped before
//     finishing and waits for a retry);
//   - working: `working`, or `queued` ("Not picked up yet"); proposed Tasks are not in any lane;
//   - done: `done` since local midnight, newest first. `dropped` Tasks are in no lane.
// A Task whose view is not on the item (WorkState does not hold it) is read from its row and card the way it always was.
import type { RoomTaskItem } from "./room-task-types.js";
import type { SessionStatus } from "./types.js";

export type TasksViewState = "working" | "needsYou" | "idle";

export interface TasksViewDuck {
  sessionId: string;
  name: string;
  state: TasksViewState;
  taskTitle?: string;
  /** "now: editing relay/retry.ts", "waiting for your OK", "asking you a question". */
  nowLine?: string;
  steps?: { done: number; total: number };
  /** ms: when it started this work, or when it last did anything (idle). */
  since: number;
}

export interface TasksViewAsk {
  /** The Task the answer goes to (a split parent's card names its sub-Task). */
  taskId: string;
  requestId: string;
  kind: "question" | "approval";
  /** Questions: the choices (`key` is the letter the pill shows). Approvals: empty, the surface draws Allow once and Deny. */
  options: { key: string; label: string; recommended?: boolean }[];
}

export interface TasksViewItem {
  taskId: string;
  title: string;
  duck?: { sessionId: string; name: string };
  state: "needsYou" | "working" | "waiting" | "done";
  /** The words under the title. */
  line: string;
  /** ms: when the Task started (working), asked for you (needs you) or ended (done). */
  at: number;
  ask?: TasksViewAsk;
  pr?: { number: number; url: string; state: "open" | "merged" | "closed" };
  steps?: { done: number; total: number };
}

export interface TasksView {
  ducks: TasksViewDuck[];
  lanes: { needsYou: TasksViewItem[]; working: TasksViewItem[]; done: TasksViewItem[] };
  /** The expanded page's line: "2 need you · 3 working · 6 done today". */
  summary: string;
  /** The popout header's short count: "2 need you", else "3 working"; absent when neither. */
  headline?: string;
}

/** An Open Duck and its chat, as the route reads them. */
export interface TasksViewDuckInput {
  sessionId: string;
  name: string;
  status: SessionStatus;
  /** ms of the chat's last activity. */
  activeAt: number;
  /** WorkState's one working rule for this Duck (an open turn or a running Duckling); absent: the chat's status says. */
  working?: boolean;
  /** WorkState: the Duck holds a real Need (a question or an approval); absent: the chat's status says. */
  needsYou?: boolean;
}

export const DONE_LANE_MAX = 50;

const RECOMMENDED = /\s*\((?:recommended|suggested)\)\s*$/i;

/** "Running swift test" becomes "running swift test"; a step that starts with a name or acronym keeps its capital. */
export function nowWords(step: string | undefined): string | undefined {
  const s = step?.trim();
  if (!s) return undefined;
  return `now: ${/^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s}`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function stepsOf(t: RoomTaskItem): { done: number; total: number } | undefined {
  const done = t.milestones?.length ?? 0;
  if (t.state !== "working" || !t.nextStep) return undefined;
  return { done, total: done + 1 };
}

/** The Task's status in WorkState's words: its view's, else read from the row and card (no view on the item). */
function kOf(t: RoomTaskItem): "queued" | "working" | "needsYou" | "done" | "failed" | "dropped" {
  if (t.work) return t.work.status.k;
  if (t.state === "dropped") return "dropped";
  if (t.state === "done") return "done";
  if (t.card?.status === "asking" || t.needsYou) return "needsYou";
  if (t.state === "blocked" || t.card?.status === "failed") return "failed";
  return t.state === "waiting" ? "queued" : "working";
}

function askOf(t: RoomTaskItem): TasksViewAsk | undefined {
  const need = t.work?.status.k === "needsYou" ? t.work.status.need : undefined;
  if (need && need.kind !== "failures") {
    const taskId = t.card?.moment?.taskId ?? t.id;
    if (need.kind === "approval") return { taskId, requestId: need.requestId, kind: "approval", options: [] };
    return {
      taskId,
      requestId: need.requestId,
      kind: "question",
      options: need.options.map((label, i) => {
        const recommended = need.recommended === i || RECOMMENDED.test(label);
        return {
          key: String.fromCharCode(65 + (i % 26)),
          label: label.replace(RECOMMENDED, ""),
          ...(recommended ? { recommended: true } : {}),
        };
      }),
    };
  }
  if (t.work) return undefined;
  const m = t.card?.moment;
  if (!m || (m.kind !== "question" && m.kind !== "approval") || m.answered) return undefined;
  const taskId = m.taskId ?? t.id;
  if (m.kind === "approval") return { taskId, requestId: m.requestId, kind: "approval", options: [] };
  const options = m.options.map((label, i) => {
    const recommended = RECOMMENDED.test(label);
    return {
      key: String.fromCharCode(65 + (i % 26)),
      label: label.replace(RECOMMENDED, ""),
      ...(recommended ? { recommended } : {}),
    };
  });
  return { taskId, requestId: m.requestId, kind: "question", options };
}

function needsYou(t: RoomTaskItem): boolean {
  const k = kOf(t);
  return k === "needsYou" || k === "failed";
}

function dayStart(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function duckOf(t: RoomTaskItem): { sessionId: string; name: string } | undefined {
  if (t.owner?.sessionId) return { sessionId: t.owner.sessionId, name: t.owner.name };
  const d = t.card?.duck;
  return d?.sessionId ? { sessionId: d.sessionId, name: d.name } : undefined;
}

/** The line under a needs-you Task, in the words of what it waits for. */
function needsYouLine(t: RoomTaskItem, ask: TasksViewAsk | undefined, who: string | undefined): string {
  const m = t.card?.moment;
  if (m?.kind === "approval") {
    const what = m.command?.trim() || m.text.trim();
    return what
      ? `${who ?? "A Duck"} wants to ${what.replace(/^wants to\s+/i, "")}`
      : `${who ?? "A Duck"} is waiting for your OK`;
  }
  if (m?.kind === "question" && ask) {
    const list = ask.options.map((o) => `${o.key} · ${o.label}${o.recommended ? " (recommended)" : ""}`).join("   ");
    return list || m.text;
  }
  if (m?.kind === "failure") return m.detail ? `${m.title}: ${m.detail}` : m.title;
  return t.needsYou?.reason ?? t.card?.outcome ?? "Stopped before it finished";
}

function needsYouNow(ask: TasksViewAsk | undefined, t: RoomTaskItem): string {
  if (ask?.kind === "approval") return "waiting for your OK";
  if (ask?.kind === "question") return "asking you a question";
  return t.needsYou?.reason ?? "stopped, needs you";
}

function workingLine(t: RoomTaskItem): string {
  if (kOf(t) === "queued") {
    return t.routing?.kind === "wait" || !t.routing
      ? "The router will give it to a free Duck."
      : "Waiting for a Duck to pick it up.";
  }
  const parts: string[] = [];
  const steps = stepsOf(t);
  if (steps) parts.push(`${steps.done} of ${steps.total} steps`);
  else if (t.card?.stepCount) parts.push(plural(t.card.stepCount, "step"));
  const step = t.card?.currentStep;
  if (step) parts.push(step[0]!.toLowerCase() + step.slice(1));
  return parts.join(" · ") || "Working on it";
}

function doneLine(t: RoomTaskItem): string {
  const parts = ["Done"];
  const pr = t.card?.moment?.kind === "result" ? t.card.moment.pr : undefined;
  if (pr) parts.push(`PR #${pr.number}`);
  if (t.card?.stepCount) parts.push(plural(t.card.stepCount, "step"));
  return parts.join(" · ");
}

export function buildTasksView(input: { items: RoomTaskItem[]; ducks: TasksViewDuckInput[]; now: number }): TasksView {
  const { now } = input;
  const needs: TasksViewItem[] = [];
  const working: TasksViewItem[] = [];
  const done: TasksViewItem[] = [];
  const midnight = dayStart(now);
  // What each Duck holds, by its chat: the Task that needs you wins over the one it works on.
  const heldBy = new Map<string, { state: TasksViewState; t: RoomTaskItem; ask?: TasksViewAsk }>();

  for (const t of input.items) {
    if (t.proposed || kOf(t) === "dropped") continue;
    const duck = duckOf(t);
    const title = t.card?.title || t.title;
    if (needsYou(t)) {
      const ask = askOf(t);
      const q = t.card?.moment?.kind === "question" ? t.card.moment.text.trim() : "";
      needs.push({
        taskId: t.id,
        title: q || title,
        ...(duck ? { duck } : {}),
        state: "needsYou",
        line: needsYouLine(t, ask, duck?.name),
        at: t.needsYou?.at ?? t.updatedAt,
        ...(ask ? { ask } : {}),
      });
      if (duck) heldBy.set(duck.sessionId, { state: "needsYou", t, ...(ask ? { ask } : {}) });
    } else if (kOf(t) === "working" || kOf(t) === "queued") {
      const steps = stepsOf(t);
      working.push({
        taskId: t.id,
        title,
        ...(duck ? { duck } : {}),
        state: kOf(t) === "queued" ? "waiting" : "working",
        line: workingLine(t),
        at: t.card?.startedAt ?? t.createdAt,
        ...(steps ? { steps } : {}),
      });
      if (duck && kOf(t) === "working" && !heldBy.has(duck.sessionId))
        heldBy.set(duck.sessionId, { state: "working", t });
    } else if (kOf(t) === "done" && (t.card?.endedAt ?? t.updatedAt) >= midnight) {
      const pr = t.card?.moment?.kind === "result" ? t.card.moment.pr : undefined;
      done.push({
        taskId: t.id,
        title,
        ...(duck ? { duck } : {}),
        state: "done",
        line: doneLine(t),
        at: t.card?.endedAt ?? t.updatedAt,
        ...(pr ? { pr } : {}),
      });
    }
  }
  needs.sort((a, b) => b.at - a.at || a.taskId.localeCompare(b.taskId));
  working.sort(
    (a, b) =>
      Number(a.state === "waiting") - Number(b.state === "waiting") || b.at - a.at || a.taskId.localeCompare(b.taskId),
  );
  done.sort((a, b) => b.at - a.at || a.taskId.localeCompare(b.taskId));

  const ducks: TasksViewDuck[] = input.ducks.map((d) => {
    const held = heldBy.get(d.sessionId);
    if (held?.state === "needsYou") {
      const steps = stepsOf(held.t);
      return {
        sessionId: d.sessionId,
        name: d.name,
        state: "needsYou",
        taskTitle: held.t.card?.title || held.t.title,
        nowLine: needsYouNow(held.ask, held.t),
        ...(steps ? { steps } : {}),
        since: held.t.needsYou?.at ?? held.t.updatedAt,
      };
    }
    if (held || d.working || (d.working === undefined && d.status === "working")) {
      const steps = held ? stepsOf(held.t) : undefined;
      const nowLine = nowWords(held?.t.card?.currentStep);
      return {
        sessionId: d.sessionId,
        name: d.name,
        state: "working",
        ...(held ? { taskTitle: held.t.card?.title || held.t.title } : {}),
        ...(nowLine ? { nowLine } : {}),
        ...(steps ? { steps } : {}),
        since: held?.t.card?.startedAt ?? d.activeAt,
      };
    }
    if (
      d.needsYou ||
      (d.needsYou === undefined &&
        (d.status === "awaiting_approval" || d.status === "awaiting_plan" || d.status === "awaiting_answer"))
    ) {
      return { sessionId: d.sessionId, name: d.name, state: "needsYou", nowLine: "waiting for you", since: d.activeAt };
    }
    return { sessionId: d.sessionId, name: d.name, state: "idle", since: d.activeAt };
  });
  const rank: Record<TasksViewState, number> = { needsYou: 0, working: 1, idle: 2 };
  ducks.sort((a, b) => rank[a.state] - rank[b.state] || b.since - a.since || a.name.localeCompare(b.name));

  const bits: string[] = [];
  if (needs.length) bits.push(`${needs.length} ${needs.length === 1 ? "needs" : "need"} you`);
  if (working.length) bits.push(`${working.length} working`);
  if (done.length) bits.push(`${done.length} done today`);
  const headline = bits.find((b) => /need/.test(b)) ?? bits.find((b) => /working/.test(b));
  return {
    ducks,
    lanes: { needsYou: needs, working, done: done.slice(0, DONE_LANE_MAX) },
    summary: bits.length ? bits.join(" · ") : "Nothing yet",
    ...(headline ? { headline } : {}),
  };
}
