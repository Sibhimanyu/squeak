import type { TitleModelCall } from "./auto-title.js";
import { flag } from "../squeak/flags.js";
import { readRoomCard, ROOM_CARD_LIMITS, ROOM_CARD_STATUSES, type RoomCard } from "../shared/pond-documents.js";
import { check, renderCard, RULE } from "./room-voice.js";

/**
 * The Room message a Duck did not write. A Duck posts its own message at the end of a Task; when it finishes the Task's
 * turn without one, the host writes one from the turn's final result: two or three plain sentences saying what it did,
 * what it found and what it needs. The on-device model writes it, Haiku when the device cannot. The post is marked as
 * written on the Duck's behalf (`onBehalf` on the wire), never passed off as the Duck's own words.
 */

/** A fallback post's id starts with this, so a replayed finish is a no-op and the feed can mark it. */
export const FINISH_ID_PREFIX = "fb:";
/** Most characters of a Room message (the same cap as `ROOM_MAX_TEXT`). */
const MAX_CHARS = 500;

export const FINISH_SYSTEM = [
  "You write one message in a team room for a coding agent that has just finished a task, from the agent's last reply.",
  "Write two or three plain sentences in the first person: what you did, what you found, and what you need from the reader (leave that out if nothing).",
  "No greeting or preamble, no markdown, no code blocks, and never copy tool output or logs. Reply with the message only.",
  RULE,
].join(" ");

/** The regenerate ask (17.3): the model's first answer and why it was refused. */
export interface CardRetry {
  previous: string;
  reason: string;
}

/** The card the model is asked for (17.3, flag `roomCards`): the fields as JSON, with the limits stated. */
export const CARD_FORMAT = [
  "Reply with one JSON object and nothing else, with these fields:",
  `"headline" (what happened, at most ${ROOM_CARD_LIMITS.headline} characters),`,
  `"status" (exactly one of: ${ROOM_CARD_STATUSES.join(", ")}),`,
  `"points" (an array of at most ${ROOM_CARD_LIMITS.points} short lines, each at most ${ROOM_CARD_LIMITS.point} characters, no bullets),`,
  `"forYou" (optional: one line of what the reader needs to do, at most ${ROOM_CARD_LIMITS.forYou} characters),`,
  `"details" (optional: a longer write-up, at most ${ROOM_CARD_LIMITS.details} characters).`,
  "Every field is plain words for a reader who is not an engineer.",
].join(" ");

export interface FinishInput {
  /** What the person asked for (the Task's text). */
  task: string;
  /** The turn's final reply, the agent's own words. */
  reply: string;
  /** 17.3 (flag `roomCards`): ask for a card as JSON instead of prose. */
  card?: boolean;
  /** 17.3: the second ask, after a card was refused. */
  retry?: CardRetry;
}

/** The system prompt for this ask: prose as before, or the card format. */
export function finishSystem(input: Pick<FinishInput, "card">): string {
  return input.card ? `${FINISH_SYSTEM} ${CARD_FORMAT}` : FINISH_SYSTEM;
}

/** The note that goes with a second ask: what was said and why it was refused. */
export function retryNote(retry: CardRetry): string {
  return `Your last answer was refused: ${retry.reason}.\nYour last answer:\n${retry.previous.slice(0, 1500)}\nAnswer again, fixing that.`;
}

/** The model's answer as a checked card, or the reason it is not one (for the second ask). */
export function parseCard(raw: string): { card: RoomCard } | { reason: string } {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return { reason: "it is not a JSON object" };
  let json: unknown;
  try {
    json = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return { reason: "it is not valid JSON" };
  }
  const card = readRoomCard(json);
  if (!card) {
    return {
      reason: `it is not a card: it needs a headline, a status (${ROOM_CARD_STATUSES.join(", ")}) and at most ${ROOM_CARD_LIMITS.points} points, each within its length limit`,
    };
  }
  const verdict = check(card);
  return verdict.ok ? { card } : { reason: verdict.rewrite };
}

/**
 * Asks once for a card and, when the answer is refused, once more with the reason; null when both are (the caller falls
 * back to prose). `ask` makes one model call under its own timeout. Never throws.
 */
export async function askForCard(
  ask: (retry: CardRetry | undefined, signal: AbortSignal) => Promise<string | null>,
  timeoutMs: number,
  onError?: (error: unknown) => void,
): Promise<RoomCard | null> {
  let retry: CardRetry | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const timedOut = new Promise<never>((_, reject) =>
        abort.signal.addEventListener("abort", () => reject(new Error("card timed out")), { once: true }),
      );
      const raw = (await Promise.race([ask(retry, abort.signal), timedOut])) ?? "";
      if (!raw.trim()) return null;
      const parsed = parseCard(raw);
      if ("card" in parsed) return parsed.card;
      retry = { previous: raw, reason: parsed.reason };
    } catch (error) {
      onError?.(error);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

/** A model that turns a finished turn into a Room message. null = no answer (the next one is tried). */
export interface FinishWriterPort {
  write(input: FinishInput, signal: AbortSignal): Promise<string | null>;
}

export function finishPrompt(input: FinishInput): string {
  const clip = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n)}…` : t);
  return [
    `The task:\n${clip(input.task.trim(), 600)}`,
    `Your final reply:\n${clip(input.reply.trim(), 3000)}`,
    ...(input.retry ? [retryNote(input.retry)] : []),
    input.card ? "Room card (JSON):" : "Room message:",
  ].join("\n\n");
}

/** The model's answer as a Room message: at most three sentences and 500 characters, no markdown or preamble; else null. */
export function cleanFinish(raw: string): string | null {
  const flat = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[`*_#>]+/g, "")
    .replace(/^\s*(?:room )?message\s*:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!flat) return null;
  const sentences = flat.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g)?.map((x) => x.trim()) ?? [flat];
  let text = sentences.filter(Boolean).slice(0, 3).join(" ");
  const chars = [...text];
  if (chars.length > MAX_CHARS)
    text = `${chars
      .slice(0, MAX_CHARS - 1)
      .join("")
      .trimEnd()}…`;
  return text || null;
}

/** A writer that answers with a line already worded (a trace line): `writeFinish` still checks it against RoomVoice. */
export function fixedFinishWriter(line: string): FinishWriterPort {
  return { write: async () => line };
}

/** The Haiku port: the same small-model call the titles and the task check use. */
export function haikuFinishWriter(call: () => TitleModelCall): FinishWriterPort {
  return {
    async write(input, signal) {
      return call()({ prompt: finishPrompt(input), system: finishSystem(input), signal });
    },
  };
}

/** Tries each writer in turn (on-device first, Haiku after) and returns the first clean message, else null. Never throws. */
export async function writeFinish(
  writers: FinishWriterPort[],
  input: FinishInput,
  timeoutMs: number,
  onError?: (error: unknown) => void,
): Promise<string | null> {
  for (const w of writers) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const timedOut = new Promise<never>((_, reject) =>
        abort.signal.addEventListener("abort", () => reject(new Error("finish message timed out")), { once: true }),
      );
      const text = cleanFinish((await Promise.race([w.write(input, abort.signal), timedOut])) ?? "");
      // A line that reads like a commit log is not posted: the next writer is tried, and none left drops it.
      if (text && check(text).ok) return text;
    } catch (error) {
      onError?.(error);
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

/** A model-written line as the Room posts it: its text, and its card when it was written as one (17.3). */
export interface FinishLine {
  text: string;
  card?: RoomCard;
}

/**
 * With `roomCards` on: asks each writer for a card (one regenerate on a refused answer), and the first valid card is the
 * line (`text` = its plain rendering). A writer that gives none is followed by the next, and when none does the line is
 * written as prose exactly as with the flag off, so nothing new is ever posted invalid or not posted at all.
 */
export async function writeFinishLine(
  writers: FinishWriterPort[],
  input: FinishInput,
  timeoutMs: number,
  onError?: (error: unknown) => void,
): Promise<FinishLine | null> {
  if (flag("roomCards")) {
    for (const w of writers) {
      const card = await askForCard(
        (retry, signal) => w.write({ ...input, card: true, ...(retry ? { retry } : {}) }, signal),
        timeoutMs,
        onError,
      );
      if (card) return { text: renderCard(card), card };
    }
  }
  const text = await writeFinish(writers, input, timeoutMs, onError);
  return text ? { text } : null;
}
