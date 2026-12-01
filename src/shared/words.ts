// The one place Squeak's counts, plurals, relative times, Duck status lines and Pad lines are worded. The Mac's wording
// is the spec (05.1); macos Words.swift says the same bytes (Fixtures/words/words.json pins both). Node-free; owns words
// only: it reads no clock (callers pass seconds) and decides no state.

const whole = (seconds: number): number => (Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0);

/** "file" or "files": the word alone, for a count drawn elsewhere. */
export const noun = (n: number, one: string, many: string = `${one}s`): string => (n === 1 ? one : many);

/** "1 file", "3 people". */
export const count = (n: number, one: string, many: string = `${one}s`): string => `${n} ${noun(n, one, many)}`;

/** "12 min", "2 h 5 min", "3 d": a span in words, never shorter than a minute. */
export function span(seconds: number): string {
  const m = Math.max(1, Math.floor(whole(seconds) / 60));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 === 0 ? `${h} h` : `${h} h ${m % 60} min`;
  return `${Math.floor(h / 24)} d`;
}

/** "just now", "5m ago", "2h ago", "yesterday", "3d ago". */
export function ago(seconds: number): string {
  const s = whole(seconds);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 2 * 86_400) return "yesterday";
  return `${Math.floor(s / 86_400)}d ago`;
}

/** "just now", "12 min ago", "2 h 5 min ago": the long form People and thread cards use. */
export function agoLong(seconds: number): string {
  return whole(seconds) < 60 ? "just now" : `${span(seconds)} ago`;
}

/** "now", "2m", "3h", "3d", "2w": a row's corner. Null from eight weeks on; the caller draws the date. */
export function shortAge(seconds: number): string | null {
  const s = whole(seconds);
  if (s < 60) return "now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  const w = Math.floor(d / 7);
  return w < 8 ? `${w}w` : null;
}

export type DuckActivity = "working" | "needsYou" | "error" | "idle" | "ready";

export interface DuckStatusInput {
  activity: DuckActivity;
  /** False for a Closed Duck. */
  open: boolean;
  /** What it is working on, when no progress is known. */
  task: string | null;
  /** Steps done and steps in all. */
  progress: [number, number] | null;
  /** Seconds since it last did anything; null when unknown. */
  idleSeconds: number | null;
}

/** "Working · 3 of 5", "Waiting on you", "Idle · 2h ago", "Hit an error · 5m ago", "Closed 3d ago". */
export function duckStatusLine(d: DuckStatusInput): string {
  if (!d.open) return d.idleSeconds === null ? "Closed" : `Closed ${ago(d.idleSeconds)}`;
  const task = d.task?.trim() ?? "";
  switch (d.activity) {
    case "working":
      if (d.progress) return `Working · ${d.progress[0]} of ${d.progress[1]}`;
      return task ? `Working on ${task}` : "Working";
    case "needsYou":
      return "Waiting on you";
    case "ready":
      return "Ready for a job";
    default: {
      const lead = d.activity === "error" ? "Hit an error" : "Idle";
      return d.idleSeconds === null ? lead : `${lead} · ${ago(d.idleSeconds)}`;
    }
  }
}

/** "3 Pads"; long ("3 Lily Pads") in running text. GLOSSARY.md: never "artboard". */
export const pads = (n: number, long = false): string => count(n, long ? "Lily Pad" : "Pad");
