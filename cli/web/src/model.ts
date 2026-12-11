// What the page decides from the relay's answers, as plain functions with no DOM: the Room's lines, the Board's marks, the
// Task groups, the @mention picker and the Ponds list order. The relay computes state; this only chooses how to show it.

import type {
  BoardDuck,
  DuckRef,
  DuckCounts,
  DuckStatus,
  Me,
  Member,
  PondEvent,
  PondState,
  Question,
  Task,
  TaskState,
} from "./types.js";

const HARNESS: Record<string, string> = {
  "claude-code": "Claude",
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  gemini: "Gemini",
  "gemini-cli": "Gemini",
};
export const harnessLabel = (h: string): string => HARNESS[h] ?? h;

const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? name;

/** "Pip (Priya's Codex)", or "Pip (your Codex)" when the Duck is the viewer's own. */
export function duckLabel(duck: DuckRef, me: Pick<Me, "userId">): string {
  const whose = duck.owner.userId === me.userId ? "your" : `${firstName(duck.owner.name)}'s`;
  return `${duck.name} (${whose} ${harnessLabel(duck.harness)})`;
}

/** The mark a Board Duck carries: the animated pixel glyph only when working, a triangle for waiting, nothing for idle. */
export type Mark = "tide" | "triangle" | "none";
export const markOf = (status: DuckStatus): Mark =>
  status === "working" ? "tide" : status === "needs_you" ? "triangle" : "none";

/** The small label on a Duck card, one word per status. */
export const STATUS_LABEL: Record<DuckStatus, string> = {
  working: "Working",
  waiting: "Waiting",
  needs_you: "Needs you",
  paused: "Paused \u2014 say anything to resume",
  idle: "Idle",
  away: "Away",
};

/** "3 Ducks · 2 working · 1 waiting": zero parts are left out; "No Ducks" when there are none. */
export function countText(c: DuckCounts): string {
  if (c.ducks === 0) return "No Ducks";
  const parts = [`${c.ducks} ${c.ducks === 1 ? "Duck" : "Ducks"}`];
  if (c.working) parts.push(`${c.working} working`);
  if (c.waiting) parts.push(`${c.waiting} waiting`);
  if (c.needs_you) parts.push(`${c.needs_you} ${c.needs_you === 1 ? "needs" : "need"} you`);
  if (c.paused) parts.push(`${c.paused} paused`);
  if (c.idle) parts.push(`${c.idle} idle`);
  if (c.away) parts.push(`${c.away} away`);
  return parts.join(" · ");
}

/** "25 min", "2 h": how long since a goal or Task started. */
export const span = (from: number, now: number): string => {
  const m = Math.max(0, Math.round((now - from) / 60000));
  if (m < 1) return "under a minute";
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h` : `${Math.round(h / 24)} d`;
};

/** Needs you first, then working, waiting, away; within one, the relay's order (most recently seen first). Stable. */
export function boardOrder(ducks: BoardDuck[]): BoardDuck[] {
  const rank: Record<DuckStatus, number> = { needs_you: 0, paused: 1, working: 2, waiting: 3, idle: 4, away: 5 };
  return ducks
    .map((d, i) => ({ d, i }))
    .sort((a, b) => rank[a.d.status] - rank[b.d.status] || a.i - b.i)
    .map((x) => x.d);
}

// ---- the Room ------------------------------------------------------------------------------------------------------

export type RoomItem =
  | {
      key: number;
      at: number;
      type: "line";
      who: string;
      mine: boolean;
      person: boolean;
      /** The person it belongs to (the Duck's owner, or the poster): their colour. */
      uid: string;
      text: string;
      mentions: string[];
    }
  | { key: number; at: number; type: "note"; text: string }
  | { key: number; at: number; type: "milestone"; who: string; title: string; text: string; pr?: string }
  | {
      key: number;
      at: number;
      type: "question";
      who: string;
      n: number;
      to: string;
      text: string;
      answered: boolean;
      forMe: boolean;
    };

const who = (e: PondEvent, me: Pick<Me, "userId">): { label: string; mine: boolean; person: boolean; uid: string } => {
  if (e.duck)
    return {
      label: duckLabel(e.duck, me),
      mine: e.duck.owner.userId === me.userId,
      person: false,
      uid: e.duck.id,
    };
  const m = e.member;
  return { label: m ? m.name : "Someone", mine: !!m && m.userId === me.userId, person: true, uid: m?.userId ?? "" };
};

/**
 * The Room as items, oldest first: a line per `say`, a card per Milestone and per question, a quiet note for what happens
 * around them. What the Board and Tasks already show (claims, goals, takes) is left out. `questions` says which are answered.
 */
export function roomItems(events: PondEvent[], me: Pick<Me, "userId">, questions: Question[] = []): RoomItem[] {
  const answered = new Map(questions.map((q) => [q.n, q.answered]));
  const out: RoomItem[] = [];
  for (const e of events) {
    const w = who(e, me);
    const base = { key: e.seq, at: e.at };
    switch (e.kind) {
      case "say":
        if (e.auto || e.notice) out.push({ ...base, type: "note", text: e.text ?? "" });
        else
          out.push({
            ...base,
            type: "line",
            who: w.label,
            mine: w.mine,
            person: w.person,
            uid: w.uid,
            text: e.text ?? "",
            mentions: e.mentions ?? [],
          });
        break;
      case "ask":
        out.push({
          ...base,
          type: "question",
          who: w.label,
          n: e.question ?? 0,
          to: e.to?.name ?? "",
          text: e.text ?? "",
          answered: answered.get(e.question ?? -1) ?? false,
          forMe: e.to?.userId === me.userId,
        });
        break;
      case "answer":
        out.push({
          ...base,
          type: "line",
          who: w.label,
          mine: w.mine,
          person: true,
          uid: w.uid,
          text: `Answered q${e.question}: ${e.text ?? ""}`,
          mentions: [],
        });
        break;
      case "task.done":
        out.push({
          ...base,
          type: "milestone",
          who: w.label,
          title: `Task #${e.task} done`,
          text: [e.summary, e.branch ? `On branch ${e.branch}.` : ""].filter(Boolean).join(" "),
          ...(e.pr ? { pr: e.pr } : {}),
        });
        break;
      case "milestone":
        out.push({
          ...base,
          type: "milestone",
          who: w.label,
          title:
            e.what === "pr.opened" ? "Pull request opened" : e.what === "pr.merged" ? "Pull request merged" : "Note",
          text: e.text ?? "",
          ...(e.pr ? { pr: e.pr } : {}),
        });
        break;
      case "hello":
        out.push({ ...base, type: "note", text: `${w.label} said hello` });
        break;
      case "bye":
        out.push({ ...base, type: "note", text: `${w.label} said goodbye` });
        break;
      case "join":
        out.push({ ...base, type: "note", text: `${e.member?.name ?? "Someone"} joined the Pond` });
        break;
      case "paused":
        out.push({ ...base, type: "note", text: "Ducks paused \u2014 say anything to resume" });
        break;
      case "task.add":
        out.push({
          ...base,
          type: "note",
          text: `${w.label} added Task #${e.task}: ${e.title ?? ""}${e.to ? ` for ${e.to.name}` : ""}`,
        });
        break;
      case "task.give":
        out.push({ ...base, type: "note", text: `${w.label} gave Task #${e.task} to ${e.to?.name ?? "someone"}` });
        break;
      case "task.block":
        out.push({ ...base, type: "note", text: `${w.label} is blocked on Task #${e.task}: ${e.reason ?? ""}` });
        break;
      default:
        break;
    }
  }
  return out;
}

/** The ids newer than `after`, so a poll can append only what is new and never redraw what is shown. */
export const mergeEvents = (have: PondEvent[], fresh: PondEvent[]): PondEvent[] => {
  const seen = new Set(have.map((e) => e.seq));
  const add = fresh.filter((e) => !seen.has(e.seq));
  return add.length ? [...have, ...add].sort((a, b) => a.seq - b.seq) : have;
};

// ---- the crew's page ----------------------------------------------------------------------------------------------

/** The Questions waiting on this person: the Home's "Needs you" and the Room's pinned card. */
export const askedOf = (state: Pick<PondState, "questions">, me: Pick<Me, "userId">): Question[] =>
  state.questions.filter((q) => !q.answered && q.to.userId === me.userId);

export interface Overlap {
  a: BoardDuck;
  b: BoardDuck;
  /** The claimed path of each Duck that meets the other's. */
  pathA: string;
  pathB: string;
}
const stem = (glob: string): string => glob.replace(/\/?\*+$/, "").replace(/\/+$/, "");
const meets = (x: string, y: string): boolean => {
  const a = stem(x);
  const b = stem(y);
  return a === b || a === "" || b === "" || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
};
/** Where two Ducks' claimed paths meet (the same path, or one inside the other's folder), once per pair of claims. */
export function claimOverlaps(ducks: BoardDuck[]): Overlap[] {
  const out: Overlap[] = [];
  ducks.forEach((a, i) => {
    for (const b of ducks.slice(i + 1))
      for (const pathA of a.claim)
        for (const pathB of b.claim) if (meets(pathA, pathB)) out.push({ a, b, pathA, pathB });
  });
  return out;
}

// ---- Tasks ---------------------------------------------------------------------------------------------------------

export const TASK_ORDER: TaskState[] = ["open", "taken", "blocked", "done"];
export const taskGroups = (tasks: Task[]): { state: TaskState; tasks: Task[] }[] =>
  TASK_ORDER.map((state) => ({ state, tasks: tasks.filter((t) => t.state === state) })).filter(
    (g) => g.tasks.length > 0,
  );

// ---- @mentions -----------------------------------------------------------------------------------------------------

export interface MentionOption {
  /** What gets written after the @ (the relay resolves it: a Duck's name, a person's name without spaces). */
  insert: string;
  label: string;
  kind: "duck" | "person";
}

/** Ducks and people of the Pond, for the picker. A person is written as their name with no spaces: `@PriyaNair`. */
export function mentionOptions(
  query: string,
  ducks: BoardDuck[],
  members: Member[],
  me: Pick<Me, "userId">,
): MentionOption[] {
  const q = query.toLowerCase();
  const all: MentionOption[] = [
    ...ducks.map((d): MentionOption => ({ insert: d.name, label: duckLabel(d, me), kind: "duck" })),
    ...members.map((m): MentionOption => ({ insert: m.name.replace(/\s+/g, ""), label: m.name, kind: "person" })),
  ];
  return all.filter((o) => o.insert.toLowerCase().startsWith(q) || o.label.toLowerCase().startsWith(q)).slice(0, 6);
}

/** The `@word` the caret is at the end of, if any: where the picker opens. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)@([A-Za-z0-9_-]*)$/.exec(text.slice(0, caret));
  if (!m) return null;
  return { start: caret - m[2]!.length - 1, query: m[2]! };
}

/** The text with the picked option written over the `@word`, and where the caret goes. */
export function insertMention(text: string, caret: number, option: MentionOption): { text: string; caret: number } {
  const at = mentionAt(text, caret);
  if (!at) return { text, caret };
  const added = `@${option.insert} `;
  return { text: text.slice(0, at.start) + added + text.slice(caret), caret: at.start + added.length };
}

// ---- Ponds list ----------------------------------------------------------------------------------------------------

export interface PondSummary {
  id: string;
  name: string;
  remote: string;
  role: "owner" | "member";
  /** Time of the Pond's newest event; the Pond's creation when it has none. */
  activityAt: number;
  working: number;
  forMe: number;
}
/** Newest activity first; ties by name, so the list never shuffles. */
export const pondOrder = (ponds: PondSummary[]): PondSummary[] =>
  [...ponds].sort((a, b) => b.activityAt - a.activityAt || a.name.localeCompare(b.name));

export const summarise = (state: PondState, lastEventAt: number, me: Pick<Me, "userId">): PondSummary => ({
  id: state.pond.id,
  name: state.pond.name,
  remote: state.pond.remote,
  role: state.pond.role,
  activityAt: Math.max(lastEventAt, state.pond.createdAt),
  working: state.ducks.filter((d) => d.status === "working").length,
  forMe: state.questions.filter((q) => !q.answered && q.to.userId === me.userId).length,
});

// ---- small words ---------------------------------------------------------------------------------------------------

export const ago = (at: number, now: number): string => {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
};

/** What a person with no Ponds pastes to their agent; `<teammate>` is theirs to fill in. */
export const PASTE_LINE = "Use Squeak to work on this with <teammate>. Run `npx -y squeak-cli@latest`";

/** What a person pastes to any coding agent to start a Duck in this Pond; `remote` is like `github.com/acme/payments`. */
export const starterPrompt = (remote: string): string => {
  const slug = remote.replace(/^[^/]+\//, "");
  return `Use Squeak to work on ${slug} with my team. Run \`npx -y squeak-cli@latest join ${remote}\` and follow what it prints.`;
};
