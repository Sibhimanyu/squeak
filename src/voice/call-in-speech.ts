// The Mac's voice for what a call hears: the read-back, an answer, a refusal. Each is rendered within a budget and rides
// in the reply message (the first clip, with later parts as `replyaudio-` documents). Nothing here decides what is said.
import type { Clip } from "./clips.js";
import { canAsk, type SpeechDependencies } from "./call-in-types.js";
import { canStartAnswer, laterPartMinChars, speechParts } from "./natural-cache.js";
import { memoReadBackSpeech } from "./read-back-parts.js";
import {
  audioPath,
  MAX_ANSWER_CHARS,
  MAX_ANSWER_PARTS,
  replyAudioId,
  sealAudio,
  type AudioFollows,
  type DownMessage,
} from "./memo-protocol.js";

export const READ_BACK_BUDGET_MS = 8_000;
/** The longest transcript a `transcript` carries (`readDown`'s cap); a longer one is never streamed. */
const MAX_TRANSCRIPT_CHARS = 1500;
export type AudioFollowsFields = { audio?: Clip; audioFollows?: AudioFollows };
/**
 * An answer or status read out in the Mac's voice: several sentences, about a second each and more when the voice is
 * busy. A budget shorter than that leaves the add-on to say it in its plain voice, the "different voice" heard on a
 * status. The add-on waits for it (uplink.ts), and says "Still working on it" meanwhile.
 */
const ANSWER_AUDIO_BUDGET_MS = 20_000;
/** A refusal is short and made ahead; if its clip is not ready this fast it goes without. */
const REFUSAL_AUDIO_BUDGET_MS = 1_500;
/** How long the later sentences of an answer stay in the database: the add-on deletes them, this is the backstop. */
const REPLY_AUDIO_TTL_MS = 10 * 60_000;
const REPLY_AUDIO_WRITE_MS = 90_000;
export class CallSpeech {
  constructor(
    private readonly deps: SpeechDependencies,
    private readonly hooks: { now: () => number },
  ) {}

  /** The memo read-back's clip: in parts as they are made for an add-on that follows, else the one clip. */
  async memoReadBackFields(id: string, text: string, label: string): Promise<AudioFollowsFields> {
    const streamed = await this.readBackParts(id, text, memoReadBackSpeech(text, label, canAsk(this.deps)));
    if (streamed) return streamed;
    const audio = await this.readBackAudio(text, label);
    return audio ? { audio } : {};
  }

  async readBackAudio(text: string, label: string): Promise<Clip | undefined> {
    if (!this.deps.readBack) return undefined;
    try {
      return await Promise.race([
        this.deps.readBack(text, label, canAsk(this.deps)),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), READ_BACK_BUDGET_MS).unref()),
      ]);
    } catch {
      return undefined;
    }
  }

  /** The recording's words in the Mac's voice, within a short budget; undefined leaves it to the add-on. */
  async answerAudio(text: string, budgetMs = ANSWER_AUDIO_BUDGET_MS): Promise<Clip | undefined> {
    if (!this.deps.speech) return undefined;
    try {
      return await Promise.race([
        this.deps.speech(text),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), budgetMs).unref()),
      ]);
    } catch {
      return undefined;
    }
  }

  /**
   * A refusal in the Mac's voice: its clip rides in the message (add-on 0.20.0), so none of these lines has to be held
   * by the add-on. Made ahead (`prepareMacSays`), so this is normally a cache hit; not ready within the short budget,
   * it goes as text and the add-on speaks it.
   */
  async withRefusalAudio(answer: DownMessage): Promise<DownMessage> {
    if (answer.status !== "refused" || answer.audio || !this.deps.refusalAudio?.()) return answer;
    const clip = await this.answerAudio(answer.reason, REFUSAL_AUDIO_BUDGET_MS);
    return clip && clip.text === answer.reason ? { ...answer, audio: clip } : answer;
  }

  /**
   * The spoken part of an answer. With an add-on that follows (`streamsAnswers`) and a text of two or
   * more sentences: waits only for the first sentence's clip (within the same budget), returns it with `audioFollows`,
   * and writes each later sentence's clip, in order, as it is made. Otherwise the whole text as one clip, as before.
   */
  async spokenFields(id: string, text: string): Promise<{ audio?: Clip; audioFollows?: AudioFollows }> {
    const { speechStream, streamsAnswers } = this.deps;
    const pace = this.deps.speechPace?.();
    const laterMin = pace ? laterPartMinChars(pace.rtf) : undefined;
    const parts = speechParts(text, laterMin);
    if (!speechStream || !streamsAnswers?.() || parts.length < 2 || parts.length > MAX_ANSWER_PARTS) {
      const audio = await this.answerAudio(text);
      return audio ? { audio } : {};
    }
    return this.streamedSpeech(id, parts, (onPart) => speechStream(text, onPart, laterMin), ANSWER_AUDIO_BUDGET_MS);
  }

  /**
   * The read-back as parts when the add-on plays them as they are made: the head first (made ahead, so it is ready at
   * once), the words, the tail. `parts` is what `memoReadBackSpeech` / `newChatReadBackSpeech` cut. Anything else
   * (an older add-on, no streaming voice, a text too long for the transcript) is `undefined`: the caller sends the one
   * clip as before.
   */
  async readBackParts(id: string, text: string, parts: string[]): Promise<AudioFollowsFields | undefined> {
    const { speechParts: render, streamsReadBack } = this.deps;
    if (!render || !streamsReadBack?.() || parts.length < 2 || parts.length > MAX_ANSWER_PARTS) return undefined;
    if (text.length > MAX_TRANSCRIPT_CHARS || parts.some((part) => part.length > MAX_ANSWER_CHARS)) return undefined;
    // Tried once: a head that is not ready in time leaves the whole read-back to the add-on, never a second wait.
    return this.streamedSpeech(id, parts, (onPart) => render(parts, onPart), READ_BACK_BUDGET_MS);
  }

  /**
   * Waits only for the first part's clip (within `budgetMs`), returns it with `audioFollows`, and writes each later
   * part's clip as the document `replyaudio-<id>-<n>`, in order, as it is made. No first clip in time: `{}` and the
   * rest is dropped.
   */
  async streamedSpeech(
    id: string,
    parts: string[],
    render: (onPart: (part: { index: number; total: number; clip: Clip }) => void) => Promise<void>,
    budgetMs: number,
  ): Promise<{ audio?: Clip; audioFollows?: AudioFollows }> {
    const { store, channel, key } = this.deps;
    let release: (clip: Clip | undefined) => void = () => undefined;
    const go = new Promise<Clip | undefined>((resolve) => (release = resolve));
    let abandoned = false;
    let chain: Promise<void> = Promise.resolve();
    const written: string[] = [];
    // The first clip is held back until the rest cannot fall behind it (`canStartAnswer`): audio rendered so far
    // against the estimated render time of the parts still to come. No pace known: it goes at once, as before.
    const pace = this.deps.speechPace?.();
    let firstClip: Clip | undefined;
    let renderedMs = 0;
    let remainingChars = parts.reduce((sum, part) => sum + part.length, 0);
    const clipMs = (clip: Clip) => Buffer.byteLength(clip.mulaw, "base64") / 8;
    const maybeGo = () => {
      if (!firstClip) return;
      if (!pace || canStartAnswer({ renderedMs, remainingChars, ...pace })) release(firstClip);
    };
    void render(({ index, clip }) => {
      if (clip.text !== parts[index]) {
        if (index === 0) release(undefined);
        return;
      }
      renderedMs += clipMs(clip);
      remainingChars -= clip.text.length;
      if (index === 0) firstClip = clip;
      if (index > 0) {
        chain = chain.then(async () => {
          if (abandoned) return;
          const docId = replyAudioId(id, index);
          try {
            await store.set(audioPath(channel, docId), sealAudio(key, docId, id, [clip], this.hooks.now()), {
              timeoutMs: REPLY_AUDIO_WRITE_MS,
            });
            written.push(docId);
          } catch {
            // The add-on speaks what does not arrive.
          }
        });
      }
      maybeGo();
    })
      .catch(() => undefined)
      // Everything rendered (or given up): whatever first clip there is goes.
      .finally(() => release(firstClip));
    // Out of budget: what is ready goes, as before.
    const audio = await Promise.race([
      go,
      new Promise<Clip | undefined>((resolve) => setTimeout(() => resolve(firstClip), budgetMs).unref()),
    ]);
    // The backstop: the add-on deletes these when the answer is spoken; a call that dropped leaves them to this.
    setTimeout(() => {
      abandoned = true;
      void chain.then(() => Promise.allSettled(written.map((docId) => store.delete(audioPath(channel, docId)))));
    }, REPLY_AUDIO_TTL_MS).unref();
    if (!audio) {
      abandoned = true;
      return {};
    }
    return { audio, audioFollows: { parts } };
  }
}
