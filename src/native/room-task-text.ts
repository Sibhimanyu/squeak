// Room Tasks' pure text rules: the task check's prompt and answer, word counts, titles, the "make it a task" phrase, and the
// thread reference a routing line shows. No store, no Room, no clock; they never touch the Task's state (05.5).

import { tokenize } from "./words.js";
import { oneLine } from "./room-turns.js";
import type { RoomThread } from "./room.js";
import type { TaskThreadRef } from "./room-task-types.js";
import type { DuckRow } from "./store.js";
import type { SessionRow } from "./types.js";

export const TASK_CHECK_SYSTEM = [
  "You read one message from a team room where people and coding agents work on an app's code.",
  'Reply with strict JSON only: {"job": boolean, "text": string}.',
  "job is true only when the message asks for work to be done on the code or the app (a change, a fix, a feature, a check to run).",
  "Chat, greetings, thanks, opinions, status talk and questions answered by reading or explaining are not jobs.",
  "text is the job as one short paragraph in the person's own words, or an empty string when job is false.",
].join(" ");

const IMPERATIVE = new Set(
  "fix add make build change update remove rename refactor implement create write delete move set show hide use run test ship deploy merge revert bump check clean drop wire hook split extract replace tweak polish improve review document open close install upgrade move".split(
    " ",
  ),
);

/** Lowercase words of 3+ letters, plural "s" dropped, no stop words. */
export function tokens(text: string): Set<string> {
  return new Set(tokenize(text, { keepJoiners: true }));
}

/** `text` without the `@Name` mention (and the run of spaces it leaves). */
export function stripMention(text: string, name: string): string {
  const escaped = name
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s+");
  return text
    .replace(new RegExp(`(^|[^\\w@])@${escaped}(?![\\w])[,:]?`, "gi"), "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function looksImperative(text: string): boolean {
  const first = text
    .trim()
    .toLowerCase()
    .match(/[a-z]+/)?.[0];
  return !!first && IMPERATIVE.has(first);
}

/** The model's answer to the check, or null when it is not the strict shape. */
export function parseTaskCheck(raw: string): { task: boolean; text: string } | null {
  const m = /\{[\s\S]*\}/.exec(raw);
  if (!m) return null;
  try {
    const v = JSON.parse(m[0]) as unknown;
    if (typeof v !== "object" || v === null) return null;
    const o = v as { job?: unknown; text?: unknown };
    if (typeof o.job !== "boolean") return null;
    return { task: o.job, text: typeof o.text === "string" ? o.text : "" };
  } catch {
    return null;
  }
}

export function ago(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 12) return `${h} h ago`;
  if (h < 36) return "today";
  const d = Math.round(h / 24);
  return d <= 1 ? "yesterday" : `${d} days ago`;
}

export interface Scored {
  duck: DuckRow;
  session: SessionRow | null;
  state: RoomThread["state"];
  score: number;
  reason: string;
  pitch: string;
}

/** The decider's reason in the first person, for the Duck to say "I <pitch>". */
export function pitchOf(reason: string): string {
  const related = reason.match(/^related to (.+) work$/);
  if (related) return `have worked on ${related[1]}`;
  const knows = reason.match(/^knows (.+)$/);
  return knows ? `know ${knows[1]}` : reason;
}

export function ref(s: Scored): TaskThreadRef {
  return {
    duckId: s.duck.id,
    name: s.duck.name ?? s.session?.title ?? "Duck",
    sessionId: s.session?.id ?? "",
    title: s.session?.title ?? s.duck.name ?? "Untitled",
    reason: s.reason,
    pitch: s.pitch,
    state: s.state === "working" ? "working" : "idle",
  };
}

/** A new thread's title from the task: its first clause, at most 60 characters. */
export function taskTitle(text: string): string {
  const t = oneLine(text, 60).replace(/[.!?]+$/, "");
  return t || "New task";
}

/**
 * A person saying to make a Task of the recent discussion: "make it a task", "make this a task", "make that into a task",
 * "turn this into a task", "make a task of it". Rules only; a negation ("don't make it a task") or a question about it
 * is not a request.
 */
const TASK_PHRASES = [
  /\bmake (?:it|this|that|these|them) (?:into )?(?:a )?tasks?\b/,
  /\b(?:turn|convert) (?:it|this|that|these|them) into (?:a )?tasks?\b/,
  /\bmake (?:a )?tasks? (?:of|from|out of) (?:it|this|that|these|them)\b/,
];

function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function asksForTask(text: string): boolean {
  const t = plain(text);
  const hit = TASK_PHRASES.map((re) => re.exec(t)).find((m) => m);
  if (!hit) return false;
  const before = t.slice(0, hit.index);
  if (
    /\b(?:don't|dont|do not|not|never|no need to|shouldn't|should not|won't|can't|cannot|without)\s+(?:\w+\s+){0,2}$/.test(
      before,
    )
  ) {
    return false;
  }
  // "Should we make it a task?" asks; "can you make this a task?" requests.
  const lead = before.split(/[.!?]/).pop()!.trim();
  return !/^(?:should|shall|do|does|did|is|are|why|how|what|when|whether|if)\b/.test(lead);
}

const FILLER = "please|pls|let's|lets|can you|could you|would you|just|ok|okay|then|and|so";

/** The message with the "make it a task" phrase and the filler around it taken out ("please make this a task" is empty). */
export function stripTaskPhrase(text: string): string {
  let t = text.replace(/\s+/g, " ").trim();
  for (const re of TASK_PHRASES) t = t.replace(new RegExp(re.source, "i"), " ");
  const edge = new RegExp(`^(?:(?:${FILLER})\\b|[\\s,.;:!?-])+|(?:(?:\\b(?:${FILLER}))|[\\s,.;:!?-])+$`, "gi");
  t = t.replace(edge, "").trim();
  return /[a-z0-9]/i.test(t) ? t : "";
}

/**
 * The conversation-level check (task-suggester.ts): the model reads the recent Room discussion, numbered, and says
 * whether it has landed on something to do, and which messages carry it.
 */
export const SUGGEST_SYSTEM = [
  "You read the recent discussion in a team room where people and coding agents work on an app's code.",
  "Messages are numbered, oldest first. Decide one thing: has this conversation landed on something to do on the code or the app (a change, a fix, a feature, a check to run)?",
  'Reply with strict JSON only: {"task": boolean, "title": string, "text": string, "carries": number[]}.',
  "task is true only when people have settled on, or clearly asked for, a piece of work. Greetings, thanks, small talk, opinions, status talk, and questions put to people are not work. A question that is answered by explaining is not work.",
  "title is the work in at most 8 words. text is the work as one short paragraph in the people's own words, covering what the whole conversation settled on, not only the last message.",
  "carries lists the numbers of the messages that make up the work (the ones a person would need to read to understand it).",
  'When task is false, use "title": "", "text": "" and "carries": [].',
].join(" ");

export interface SuggestAnswer {
  task: boolean;
  title: string;
  text: string;
  /** 1-based message numbers as the prompt printed them. */
  carries: number[];
}

/** The model's answer to the conversation check, or null when it is not the strict shape. */
export function parseSuggestion(raw: string): SuggestAnswer | null {
  const m = /\{[\s\S]*\}/.exec(raw);
  if (!m) return null;
  try {
    const v = JSON.parse(m[0]) as unknown;
    if (typeof v !== "object" || v === null) return null;
    const o = v as { task?: unknown; title?: unknown; text?: unknown; carries?: unknown };
    if (typeof o.task !== "boolean") return null;
    const carries = Array.isArray(o.carries)
      ? [...new Set(o.carries.filter((n): n is number => Number.isInteger(n) && (n as number) > 0))]
      : [];
    return {
      task: o.task,
      title: typeof o.title === "string" ? o.title.trim() : "",
      text: typeof o.text === "string" ? o.text.trim() : "",
      carries,
    };
  } catch {
    return null;
  }
}
