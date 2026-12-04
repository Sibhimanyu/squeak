// The one-shot split (spec 30, flag `planFirst`): when a Task from the Room starts plan-first, ONE model call may cut it
// into 2-5 sub-Tasks, each with its own words and the paths it likely touches. Same port pattern as the decider: the
// on-device model first, Haiku after it (the caller's `TitleModelCall` does that), a timeout, and it never throws: a
// failed, unsure or junk answer is no split. The model's reasoning goes nowhere; only each part's text and paths are kept.

import type { TitleModelCall } from "./auto-title.js";

export const SPLIT_MIN_PARTS = 2;
export const SPLIT_MAX_PARTS = 5;
export const SPLIT_TIMEOUT_MS = 8000;
const PART_TEXT_MAX = 500;
const PART_PATHS_MAX = 6;
const FILES_SHOWN = 60;

/** One sub-Task the model proposed. */
export interface SplitPart {
  text: string;
  /** Repo-relative files or directories it likely touches (may be empty). */
  paths: string[];
}

export interface SplitInput {
  task: string;
  /** The Room discussion the Task carries (context for the model; never copied into a sub-Task). */
  discussion?: string;
  /** The Pond's file list, so the model can name real paths. */
  files?: string[];
}

/** The adapter seam. null = the model is not sure, or answered nothing usable. */
export interface TaskSplitPort {
  split(input: SplitInput, signal?: AbortSignal): Promise<SplitPart[] | null>;
}

export const SPLIT_SYSTEM = [
  "You decide whether one big task for AI coding agents should be cut into smaller sub-tasks that separate agents can work on at the same time.",
  `Split only when the task clearly has ${SPLIT_MIN_PARTS} to ${SPLIT_MAX_PARTS} parts that work in different files or folders and do not wait on each other. If it is one piece of work, the parts depend on each other, or you are unsure, answer with no parts.`,
  "Each part is a complete instruction an agent can follow alone (do not refer to the other parts), with the files or folders it likely touches (repo-relative, no patterns).",
  'Reply with only JSON: {"parts":[{"text":"...","paths":["dir/file.ts"]}]} or {"parts":[]}.',
].join(" ");

/** The one prompt every adapter sends. */
export function splitPrompt(input: SplitInput): string {
  const files = (input.files ?? []).slice(0, FILES_SHOWN).join("\n");
  const discussion = (input.discussion ?? "").trim().slice(0, 800);
  return [
    `Task:\n${input.task.slice(0, 1500)}`,
    discussion && `Discussion so far:\n${discussion}`,
    files && `Files in the project (some):\n${files}`,
    "JSON:",
  ]
    .filter(Boolean)
    .join("\n\n");
}

const GLOB = /[*?[\]{}]/;

/** A path the model named, as a safe repo-relative path; null when it is a pattern, absolute or leaves the project. */
function cleanPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const p = raw.trim().replace(/\\/g, "/");
  if (!p || GLOB.test(p) || p.startsWith("/") || p.startsWith("~")) return null;
  const parts = p.split("/").filter((x) => x !== "" && x !== ".");
  if (parts.length === 0 || parts.includes("..")) return null;
  return p.endsWith("/") ? `${parts.join("/")}/` : parts.join("/");
}

/**
 * The model's answer as parts. Anything that is not strictly 2-5 usable parts is null (no split): junk, a wrong count, an
 * empty or non-text part, two parts with the same words. A bad path drops that path only.
 */
export function parseSplit(raw: string | null | undefined): SplitPart[] | null {
  if (typeof raw !== "string") return null;
  const from = raw.indexOf("{");
  const to = raw.lastIndexOf("}");
  if (from < 0 || to <= from) return null;
  let o: unknown;
  try {
    o = JSON.parse(raw.slice(from, to + 1));
  } catch {
    return null;
  }
  const list = (o as { parts?: unknown } | null)?.parts;
  if (!Array.isArray(list) || list.length < SPLIT_MIN_PARTS || list.length > SPLIT_MAX_PARTS) return null;
  const out: SplitPart[] = [];
  for (const item of list) {
    const rec = typeof item === "string" ? { text: item } : (item as { text?: unknown; paths?: unknown } | null);
    if (!rec || typeof rec !== "object" || typeof rec.text !== "string") return null;
    const text = rec.text.replace(/\s+/g, " ").trim().slice(0, PART_TEXT_MAX);
    if (!text) return null;
    const paths: string[] = [];
    const named = (rec as { paths?: unknown }).paths;
    for (const p of Array.isArray(named) ? (named as unknown[]) : []) {
      const c = cleanPath(p);
      if (c && !paths.includes(c) && paths.length < PART_PATHS_MAX) paths.push(c);
    }
    if (out.some((x) => x.text.toLowerCase() === text.toLowerCase())) return null;
    out.push({ text, paths });
  }
  return out;
}

/** The port over a small-model call (the host passes on-device first, Haiku behind it; tests pass a fake). */
export function splitterOver(call: () => TitleModelCall): TaskSplitPort {
  return {
    async split(input, signal) {
      const raw = await call()({
        prompt: splitPrompt(input),
        system: SPLIT_SYSTEM,
        signal: signal ?? new AbortController().signal,
      });
      return parseSplit(raw);
    },
  };
}

/** Asks the port once. A timeout, a throw, an unsure answer and junk are all null: the Task stays one Task. */
export async function trySplit(
  port: TaskSplitPort,
  input: SplitInput,
  timeoutMs = SPLIT_TIMEOUT_MS,
  onError?: (error: unknown) => void,
): Promise<SplitPart[] | null> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const timedOut = new Promise<never>((_, reject) =>
      abort.signal.addEventListener("abort", () => reject(new Error("split timed out")), { once: true }),
    );
    const parts = await Promise.race([port.split(input, abort.signal), timedOut]);
    // A port that returns its own parts is held to the same bounds as the parser's.
    if (!parts || parts.length < SPLIT_MIN_PARTS || parts.length > SPLIT_MAX_PARTS) return null;
    return parts.every((p) => p && typeof p.text === "string" && p.text.trim()) ? parts : null;
  } catch (error) {
    onError?.(error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
