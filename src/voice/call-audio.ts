import { LINE_RATE, NATURAL_SOURCE_RATE } from "./voice-constants.js";
import { MAX_CLIP_BYTES, type Clip } from "./clips.js";
import { CallDialog, type CallScript } from "./dialog.js";
import { readBackParts } from "./prompts.js";
import type { RenderPriority } from "./natural-engine.js";
import type { NaturalVoice } from "./natural-voice.js";

/**
 * The call audio of the natural voice: what a call says (the dialog's prompts, the read-back), made as telephone clips
 * through `NaturalVoice.clip`, the clip caches, and the 24 kHz to 8 kHz line conversion. The only part of the voice that
 * knows a `CallScript`: the engine (`natural-engine.ts`) and the sentence cache (`natural-cache.ts`) do not.
 */

/** Most time a call waits for its clips before ringing without the rest. */
export const CLIPS_BUDGET_MS = 25_000;
/** An add-on that cannot take clips after dialling gets them in the request, so the ring waits: keep that short. */
export const OLD_GATEWAY_CLIPS_BUDGET_MS = 6_000;
/** Silence around every line clip: media takes a moment to start, and the first syllable was eaten ("egram"). */
export const LEAD_SILENCE_MS = 300;
export const TAIL_SILENCE_MS = 250;

/** Most seconds of speech one rebuild of the call-in prompts renders anew (cached ones cost nothing). */
export const PROMPT_RENDER_SECONDS = 60;

/**
 * The Mac's recordings of call-in prompts, remembered by voice and words so a rebuild renders only what is missing.
 * What a rebuild no longer asks for is forgotten, so the cache cannot grow past the current prompts.
 */
export class PromptClipCache {
  private readonly made = new Map<string, Clip>();

  constructor(
    private readonly natural: Pick<NaturalVoice, "clip" | "usable">,
    private readonly voice: () => string,
    private readonly maxSeconds = PROMPT_RENDER_SECONDS,
  ) {}

  /**
   * `onProgress(done, total)` runs after each prompt that has a clip, cached or made. `priority` "background" is for
   * preparing ahead: a call's own speech or a sample must not wait behind it on a shared worker.
   */
  async clips(
    texts: readonly string[],
    onProgress?: (done: number, total: number) => void,
    priority: RenderPriority = "urgent",
  ): Promise<Clip[]> {
    if (!this.natural.usable) return [];
    const voice = this.voice();
    const wanted = new Map<string, string>(texts.map((text) => [`${voice}\n${text}`, text]));
    const out: Clip[] = [];
    let renderedBytes = 0;
    for (const [id, text] of wanted) {
      let clip = this.made.get(id);
      if (!clip && renderedBytes < this.maxSeconds * LINE_RATE) {
        clip = (await this.natural.clip(text, { priority })) ?? undefined;
        if (clip) {
          this.made.set(id, clip);
          renderedBytes += Math.floor((clip.mulaw.length * 3) / 4);
        }
      }
      if (clip) {
        out.push(clip);
        onProgress?.(out.length, wanted.size);
      }
    }
    for (const id of [...this.made.keys()]) if (!wanted.has(id)) this.made.delete(id);
    return out;
  }
}

/** Silence kept between the two halves of a joined clip. */
export const JOIN_GAP_MS = 120;
/** A read-back whose heard part is longer than this is left to the add-on's voice: it would take too long to make. */
export const READ_BACK_HEAD_MAX_CHARS = 300;

/** Two line clips as one saying `text`: the first's tail pad and the second's lead pad go, a short gap stays. */
export function joinClips(first: Clip, second: Clip, text: string, gapMs = JOIN_GAP_MS): Clip {
  const a = Buffer.from(first.mulaw, "base64");
  const b = Buffer.from(second.mulaw, "base64");
  const cutA = Math.min(a.length, Math.round((TAIL_SILENCE_MS / 1000) * LINE_RATE));
  const cutB = Math.min(b.length, Math.round((LEAD_SILENCE_MS / 1000) * LINE_RATE));
  const gap = Buffer.alloc(Math.round((gapMs / 1000) * LINE_RATE), 0xff); // mu-law zero
  return { text, mulaw: Buffer.concat([a.subarray(0, a.length - cutA), gap, b.subarray(cutB)]).toString("base64") };
}

/**
 * The read-back in the Mac's voice, made fast: the suffix ("Press 1 to send it to ...") is fixed per chat, so it is
 * rendered once per voice and kept; a call renders only what was heard and joins the two into one clip.
 */
export class ReadBackClips {
  private readonly tails = new Map<
    string,
    { made: Promise<Clip | null>; priority: RenderPriority; pending: boolean }
  >();

  constructor(
    private readonly natural: Pick<NaturalVoice, "clip" | "usable">,
    private readonly voice: () => string,
  ) {}

  private tailClip(tail: string, priority: RenderPriority = "urgent"): Promise<Clip | null> {
    const id = `${this.voice()}\n${tail}`;
    let entry = this.tails.get(id);
    // A call wanting a tail that is only queued as background work must not wait behind that queue: it asks again as
    // urgent (the cache and in-flight renders make a repeat cheap) and its answer replaces the entry.
    if (!entry || (priority === "urgent" && entry.priority === "background" && entry.pending)) {
      const made = this.natural.clip(tail, { priority }).catch(() => null);
      const mine = { made, priority, pending: true };
      entry = mine;
      this.tails.set(id, entry);
      void made.then((clip) => {
        mine.pending = false;
        if (!clip && this.tails.get(id)?.made === made) this.tails.delete(id);
      });
      while (this.tails.size > 60) this.tails.delete(this.tails.keys().next().value as string);
    }
    return entry.made;
  }

  /** Renders the suffix for each of these chats ahead of any call. */
  async prepare(labels: readonly string[], ask = false): Promise<void> {
    if (!this.natural.usable) return;
    for (const label of new Set(labels)) await this.tailClip(readBackParts("", label, ask).tail, "background");
  }

  /** Renders these fixed words ahead (the streamed read-back's head and tail), so a call finds them in the cache. */
  async prepareTexts(texts: readonly string[]): Promise<void> {
    if (!this.natural.usable) return;
    for (const text of new Set(texts)) await this.tailClip(text, "background");
  }

  /** One clip saying exactly `readBackSentence(text, label)`; undefined when it should be left to the add-on. */
  async clip(text: string, label: string, ask = false): Promise<Clip | undefined> {
    if (!this.natural.usable) return undefined;
    const { head, tail } = readBackParts(text, label, ask);
    if (head.length > READ_BACK_HEAD_MAX_CHARS) return undefined;
    const [first, second] = await Promise.all([this.natural.clip(head), this.tailClip(tail)]);
    if (!first || !second) return undefined;
    return joinClips(first, second, `${head} ${tail}`);
  }
}

/** The words a dialog may ask for, most important first, for the Mac to record. */
export function callPrompts(script: CallScript, pin: "ask" | "none" | "both"): string[] {
  const withPin = new CallDialog(script, "0000", true).prompts();
  const withoutPin = new CallDialog(script, null, true).prompts();
  // withPin: [greeting + ask, question, wrong again, wrong goodbye, sent...]; withoutPin: [greeting + question, sent...]
  const [ask, question, again, goodbye, ...sent] = withPin;
  const combined = withoutPin[0]!;
  // Nothing to press: the call only tells, in one piece.
  if (script.options.length === 0) return [combined, ...(script.keypad ? [script.keypad] : [])];
  const order =
    pin === "ask"
      ? [ask, question, again, goodbye, ...sent]
      : pin === "none"
        ? [combined, question, ...sent]
        : [ask, question, combined, again, goodbye, ...sent];
  // A voice call that falls back to keys says the keypad's own wording: last, since it is the rarest.
  if (script.keypad) order.push(script.keypad);
  return [...new Set(order.filter((text): text is string => typeof text === "string" && text.length > 0))];
}

/**
 * The clips for one call, made within `budgetMs` and the request's size cap; whatever is not ready (or does not fit)
 * is left for the add-on's own voice. Undefined when none could be made.
 */
export async function renderCallClips(
  natural: Pick<NaturalVoice, "clip" | "usable">,
  script: CallScript,
  pin: "ask" | "none" | "both",
  budgetMs = CLIPS_BUDGET_MS,
  now: () => number = Date.now,
  /** Told each clip the moment it is made, so a call already ringing can have it. */
  onClip?: (clip: Clip) => void,
): Promise<Clip[] | undefined> {
  if (!natural.usable) return undefined;
  const deadline = now() + budgetMs;
  const clips: Clip[] = [];
  let bytes = 0;
  for (const text of callPrompts(script, pin)) {
    if (now() >= deadline) break;
    const clip = await Promise.race([
      natural.clip(text),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), Math.max(0, deadline - now())).unref()),
    ]);
    if (!clip) continue;
    const size = Math.floor((clip.mulaw.length * 3) / 4);
    if (bytes + size > MAX_CLIP_BYTES) continue;
    bytes += size;
    clips.push(clip);
    onClip?.(clip);
  }
  return clips.length > 0 ? clips : undefined;
}

/** A Kaiser-free, plain Hamming-windowed sinc low-pass at 3.6 kHz for the 3:1 step from 24 kHz to the line's 8 kHz. */
const TAPS = (() => {
  const length = 97;
  const cutoff = 3600 / NATURAL_SOURCE_RATE;
  const half = (length - 1) / 2;
  const taps = new Float64Array(length);
  let sum = 0;
  for (let i = 0; i < length; i += 1) {
    const x = i - half;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    taps[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (length - 1)));
    sum += taps[i]!;
  }
  for (let i = 0; i < length; i += 1) taps[i]! /= sum;
  return taps;
})();

/** 24 kHz to the phone line's 8 kHz: low-pass first (nothing above the line's band folds back), then every third sample. */
export function downsampleToLine(pcm: Int16Array): Int16Array {
  const step = NATURAL_SOURCE_RATE / LINE_RATE;
  const half = (TAPS.length - 1) / 2;
  const out = new Int16Array(Math.floor(pcm.length / step));
  for (let n = 0; n < out.length; n += 1) {
    const centre = n * step;
    let acc = 0;
    for (let k = 0; k < TAPS.length; k += 1) {
      const at = centre + k - half;
      if (at >= 0 && at < pcm.length) acc += pcm[at]! * TAPS[k]!;
    }
    out[n] = Math.max(-32768, Math.min(32767, Math.round(acc)));
  }
  return out;
}

/** Line audio with a little silence before and after, so a clip starts and ends cleanly. */
export function padLine(line: Int16Array): Int16Array {
  const lead = Math.round((LEAD_SILENCE_MS / 1000) * LINE_RATE);
  const tail = Math.round((TAIL_SILENCE_MS / 1000) * LINE_RATE);
  const out = new Int16Array(lead + line.length + tail);
  out.set(line, lead);
  return out;
}
