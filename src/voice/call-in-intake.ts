// Memo intake: a recording as it arrives (the whole Opus file, or pieces in `upaudio-` documents decoded as they come),
// gathered, checked against its hashes and turned into words. It writes nothing but the deletion of pieces it used.
import type { ChannelDoc } from "../cloud/store.js";
import type { IntakeDependencies } from "./call-in-types.js";
import { PARTS_SAYS } from "./prompts.js";
import { readUpPart, UP_AUDIO_PREFIX, UP_KIND, upAudioId, upPartHash, upPath } from "./memo-protocol.js";

/** Pieces of a recording (`upaudio-` documents): how long the Mac keeps what it decoded, and how long a document may sit. */
const PART_CACHE_TTL_MS = 3 * 60_000;
const PART_DOC_TTL_MS = 10 * 60_000;
const MAX_CACHED_STREAMS = 8;
/** How long a message naming pieces waits for one that has not arrived yet. */
const PARTS_WAIT_MS = 10_000;
const PARTS_POLL_MS = 250;

/** A recording as it reaches the transcriber: the whole Opus file, or the decoded pieces joined (with a note for the trace). */
export type UpSpeech =
  | { kind: "opus"; audio: Buffer; note: string }
  | { kind: "pcm"; pcm: Buffer; note: string }
  | { kind: "refused"; reason: string };

interface PartEntry {
  hash: string;
  bytes: number;
  at: number;
  pcm: Promise<Buffer>;
}

export class MemoIntake {
  /** Pieces of recordings still going up, by the stream (the up message's id) and the piece's number, decoded as they arrive. */
  private readonly partCache = new Map<string, Map<number, PartEntry>>();
  private partsSwept = false;

  constructor(
    private readonly deps: IntakeDependencies,
    private readonly hooks: { now: () => number },
  ) {}

  /** Whether this Mac can take a recording in pieces: it needs a transcriber that decodes them and reads the joined audio. */
  get canParts(): boolean {
    const { transcriber } = this.deps;
    return Boolean(transcriber.decode && transcriber.transcribePcm);
  }

  /** Reads one `upaudio-` document and starts decoding it. A stale one is deleted; one that does not check out is ignored. */
  takePart(id: string, doc: ChannelDoc): void {
    const { store, channel, key } = this.deps;
    const now = this.hooks.now();
    if (typeof doc.at === "number" && now - doc.at > PART_DOC_TTL_MS) {
      void Promise.resolve(store.delete(upPath(channel, id))).catch(() => undefined);
      return;
    }
    const read = readUpPart(key, id, doc);
    if (!read || !this.canParts) return;
    for (const [stream, entries] of [...this.partCache]) {
      const newest = Math.max(...[...entries.values()].map((entry) => entry.at));
      if (now - newest > PART_CACHE_TTL_MS) this.partCache.delete(stream);
    }
    const hash = upPartHash(read.opus);
    let entries = this.partCache.get(read.stream);
    if (!entries) {
      entries = new Map();
      this.partCache.set(read.stream, entries);
      while (this.partCache.size > MAX_CACHED_STREAMS)
        this.partCache.delete(this.partCache.keys().next().value as string);
    }
    if (entries.get(read.index)?.hash === hash) return;
    const pcm = this.deps.transcriber.decode!(read.opus);
    pcm.catch(() => undefined);
    entries.set(read.index, { hash, bytes: read.opus.length, at: now, pcm });
  }

  /** Deletes every `upaudio-` document older than ten minutes, or (at start) all of them: a call cannot outlive the daemon. */
  async sweepParts(all: boolean): Promise<void> {
    if (all && this.partsSwept) return;
    if (all) this.partsSwept = true;
    const { store, channel } = this.deps;
    const now = this.hooks.now();
    for (const { id, doc } of await store.list(`channels/${channel}/${UP_KIND}`)) {
      if (!id.startsWith(UP_AUDIO_PREFIX)) continue;
      if (all || typeof doc.at !== "number" || now - doc.at > PART_DOC_TTL_MS) {
        await store.delete(upPath(channel, id)).catch(() => undefined);
      }
    }
  }

  /**
   * The audio an up message carries: its whole recording, or the pieces it names, gathered (from what was decoded ahead,
   * else fetched; one that has not arrived is waited for) and checked against their hashes. Anything short of exact is
   * refused, never a partial recording. The pieces' documents are deleted once used.
   */
  async audioOf(message: { id: string; audio?: string; audioParts?: string[] }): Promise<UpSpeech> {
    const { parts } = { parts: message.audioParts };
    if (!parts) {
      const audio = Buffer.from(message.audio ?? "", "base64");
      return { kind: "opus", audio, note: `${Math.max(1, Math.round(audio.length / 1024))} KB` };
    }
    if (!this.canParts) return { kind: "refused", reason: PARTS_SAYS.unsupported };
    const { store, channel } = this.deps;
    try {
      const deadline = Date.now() + (this.deps.partsWaitMs ?? PARTS_WAIT_MS);
      for (;;) {
        const entries = this.partCache.get(message.id);
        const missing = parts.map((_, index) => index).filter((index) => !entries?.has(index));
        if (missing.length === 0) break;
        for (const index of missing) {
          const id = upAudioId(message.id, index);
          try {
            const doc = await store.get(upPath(channel, id));
            if (doc) this.takePart(id, doc);
          } catch {
            // The next look tries again; the deadline ends it.
          }
        }
        if (parts.every((_, index) => this.partCache.get(message.id)?.has(index))) break;
        if (Date.now() >= deadline) return { kind: "refused", reason: PARTS_SAYS.missing };
        await new Promise((resolve) => setTimeout(resolve, this.deps.partsPollMs ?? PARTS_POLL_MS));
      }
      const have = this.partCache.get(message.id)!;
      for (const [index, hash] of parts.entries()) {
        if (have.get(index)?.hash !== hash) return { kind: "refused", reason: PARTS_SAYS.missing };
      }
      let pcm: Buffer[];
      try {
        pcm = await Promise.all(parts.map((_, index) => have.get(index)!.pcm));
      } catch {
        return { kind: "refused", reason: PARTS_SAYS.missing };
      }
      const bytes = parts.reduce((sum, _, index) => sum + have.get(index)!.bytes, 0);
      return {
        kind: "pcm",
        pcm: Buffer.concat(pcm),
        note: `${Math.max(1, Math.round(bytes / 1024))} KB in ${parts.length} pieces`,
      };
    } finally {
      this.partCache.delete(message.id);
      await Promise.allSettled(parts.map((_, index) => store.delete(upPath(channel, upAudioId(message.id, index)))));
    }
  }

  transcribeUp(speech: Exclude<UpSpeech, { kind: "refused" }>): Promise<string> {
    return speech.kind === "opus"
      ? this.deps.transcriber.transcribe(speech.audio)
      : this.deps.transcriber.transcribePcm!(speech.pcm);
  }
}
