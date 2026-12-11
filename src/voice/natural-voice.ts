import { LINE_RATE } from "./voice-constants.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { logger } from "../utils/logger.js";
import { encodeMulaw, type Clip } from "./clips.js";
import { fixedPhrases as catalogFixedPhrases, VOICE_PREVIEW } from "./prompts.js";
import {
  assembleLine,
  engineTag,
  SentenceCache,
  speechGroups,
  splitSentences,
  wavOfPcm,
  type LineStats,
} from "./natural-cache.js";
import { downsampleToLine, LEAD_SILENCE_MS, padLine, TAIL_SILENCE_MS } from "./call-audio.js";
import {
  availableVoices,
  BACKGROUND_NICE,
  naturalInstalled,
  type NaturalPaths,
  RtfTracker,
  type RenderPriority,
  WorkerProc,
} from "./natural-engine.js";
import type { Speaker } from "./tts.js";
import {
  DEFAULT_ENGINE,
  DEFAULT_NATURAL_VOICE,
  engineHasVoice,
  ENGINE_IDS,
  isEngineId,
  migrateVoice,
  NATURAL_VOICE,
  NATURAL_VOICES,
  referenceClip,
  resolveVoiceRequest,
  usesReferenceClips,
  VOICE_ENGINES,
  type EngineId,
} from "./voice-engines.js";
import { DEFAULT_SPEED, isSpeechSpeed, timeStretch } from "./time-stretch.js";
import { DEFAULT_EMOTION, EMOTION_LEVELS, moodFor, type EmotionLevel, type Mood } from "./voice-mood.js";

/**
 * A realistic voice for phone calls, made on this Mac: Kokoro-82M, or one of three expressive engines on mlx-audio
 * (voice-engines.ts), running locally (helpers: a Python venv and the model in the engine's own folder of the support
 * directory, put there by `squeakd voice-tts-setup`). The Home Assistant add-on can only run
 * espeak-ng or Piper on a small box, so the Mac renders the call's words and sends them with the request
 * (relay-protocol.ts `audio`); a Mac that places the call itself plays them directly. On any failure the plain
 * voice speaks, so a call is never lost to a speech problem.
 */

export {
  CLIPS_BUDGET_MS,
  callPrompts,
  downsampleToLine,
  JOIN_GAP_MS,
  joinClips,
  LEAD_SILENCE_MS,
  OLD_GATEWAY_CLIPS_BUDGET_MS,
  padLine,
  PROMPT_RENDER_SECONDS,
  PromptClipCache,
  READ_BACK_HEAD_MAX_CHARS,
  ReadBackClips,
  renderCallClips,
  TAIL_SILENCE_MS,
} from "./call-audio.js";
export { engineTag } from "./natural-cache.js";
export {
  availableVoices,
  BACKGROUND_NICE,
  naturalInstalled,
  naturalPaths,
  type NaturalPaths,
  readPcm24k,
  refreshWorker,
  type RenderPriority,
  writeEngineFiles,
} from "./natural-engine.js";

export const NATURAL_DIR = VOICE_ENGINES.kokoro.folder;
export { DEFAULT_NATURAL_VOICE, NATURAL_VOICE, NATURAL_VOICES };

export interface NaturalSettings {
  enabled: boolean;
  /** The current engine's voice. */
  voice: string;
  /** Absent in a caller that knows only Kokoro: Kokoro. */
  engine?: EngineId;
  /** Absent: subtle. Engines without emotion ignore it. */
  emotion?: EmotionLevel;
  /** Speaking speed, a multiplier of the engine's pace (`SPEED_STEPS`). Absent: 1. */
  speed?: number;
  /** Each engine's own pick. */
  voices?: Partial<Record<EngineId, string>>;
}

/**
 * `voice-natural.json`: on by default once installed, which engine, each engine's voice and how much emotion. The
 * first form of the file (`{ enabled, voice }`) reads as Kokoro with that voice, and `voice` (Kokoro's) is still
 * written, so an older daemon that reads the file after a rollback keeps working.
 */
export class NaturalSettingsStore {
  private current: Required<Omit<NaturalSettings, "voice">> = {
    enabled: true,
    engine: DEFAULT_ENGINE,
    emotion: DEFAULT_EMOTION,
    speed: DEFAULT_SPEED as number,
    voices: {},
  };

  constructor(
    private readonly file: string,
    /** Whether an engine is on disk; a switch to one that is not is refused. Absent: every engine counts. */
    private readonly installed: (engine: EngineId) => boolean = () => true,
    /**
     * Whether an engine can speak a voice now (a cloning engine needs its reference clip). A saved voice that cannot
     * is not changed: `settings.voice` falls back to Heart while the saved pick stays for when its clip is made.
     */
    private readonly speakable: (engine: EngineId, voice: string) => boolean = () => true,
  ) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
      if (typeof raw.enabled === "boolean") this.current.enabled = raw.enabled;
      if (isEngineId(raw.engine)) this.current.engine = raw.engine;
      if (EMOTION_LEVELS.includes(raw.emotion as EmotionLevel)) this.current.emotion = raw.emotion as EmotionLevel;
      if (isSpeechSpeed(raw.speed)) this.current.speed = raw.speed;
      if (typeof raw.voices === "object" && raw.voices !== null) {
        for (const id of ENGINE_IDS) {
          const voice = migrateVoice(id, (raw.voices as Record<string, unknown>)[id]);
          if (engineHasVoice(id, voice)) this.current.voices[id] = voice;
        }
      }
      if (this.current.voices.kokoro === undefined && engineHasVoice("kokoro", raw.voice)) {
        this.current.voices.kokoro = raw.voice;
      }
    } catch {
      // The defaults stand.
    }
  }

  get settings(): Required<NaturalSettings> {
    const { engine } = this.current;
    return {
      enabled: this.current.enabled,
      engine,
      emotion: this.current.emotion,
      speed: this.current.speed,
      voices: { ...this.current.voices },
      voice: this.spoken(engine),
    };
  }

  /** The voice an engine speaks now: its pick, else Heart when the pick's clip is missing, else the pick as it is. */
  spoken(engine: EngineId): string {
    const pick = this.current.voices[engine] ?? VOICE_ENGINES[engine].defaultVoice;
    if (this.speakable(engine, pick)) return pick;
    return this.speakable(engine, DEFAULT_NATURAL_VOICE) ? DEFAULT_NATURAL_VOICE : pick;
  }

  /** `{ enabled?, voice?, engine?, emotion?, speed? }`, at least one, nothing else; a voice is for the engine set with it. */
  apply(request: unknown): { ok: true } | { ok: false; reason: string } {
    if (typeof request !== "object" || request === null || Array.isArray(request)) {
      return { ok: false, reason: "That is not a voice setting." };
    }
    const record = request as Record<string, unknown>;
    const keys = Object.keys(record);
    const known = ["enabled", "voice", "engine", "emotion", "speed"];
    if (keys.length === 0 || keys.some((key) => !known.includes(key))) {
      return { ok: false, reason: "That is not a voice setting." };
    }
    if (record.enabled !== undefined && typeof record.enabled !== "boolean") {
      return { ok: false, reason: "Turn the natural voice on or off." };
    }
    if (record.engine !== undefined && !isEngineId(record.engine)) {
      return { ok: false, reason: "That is not a voice engine." };
    }
    const engine = (record.engine as EngineId | undefined) ?? this.current.engine;
    if (engine !== this.current.engine && !this.installed(engine)) {
      return { ok: false, reason: `Set up ${VOICE_ENGINES[engine].label} on the Mac first.` };
    }
    // An older phone may still name one of Ming's former voices.
    const voice = resolveVoiceRequest(engine, record.voice);
    if (voice !== undefined && !engineHasVoice(engine, voice)) {
      return {
        ok: false,
        reason: engine === "kokoro" ? "That is not a Kokoro voice name." : "That is not a voice this engine has.",
      };
    }
    if (record.emotion !== undefined && !EMOTION_LEVELS.includes(record.emotion as EmotionLevel)) {
      return { ok: false, reason: "Choose Off, Subtle or Strong." };
    }
    if (record.speed !== undefined && !isSpeechSpeed(record.speed)) {
      return { ok: false, reason: "Choose a speed from 0.8 to 1.3." };
    }
    const next = {
      enabled: (record.enabled as boolean | undefined) ?? this.current.enabled,
      speed: (record.speed as number | undefined) ?? this.current.speed,
      engine,
      emotion: (record.emotion as EmotionLevel | undefined) ?? this.current.emotion,
      voices: {
        ...this.current.voices,
        ...(voice !== undefined ? { [engine]: voice as string } : {}),
      },
    };
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(
        this.file,
        `${JSON.stringify({ ...next, voice: next.voices.kokoro ?? DEFAULT_NATURAL_VOICE }, null, 2)}\n`,
        { mode: 0o600 },
      );
    } catch {
      return { ok: false, reason: "This Mac could not save the voice setting." };
    }
    this.current = next;
    return { ok: true };
  }
}

export interface NaturalVoiceOptions {
  /** Where rendered sentences are kept (default `<engine folder>/cache`). */
  cacheDir?: string;
  cacheMaxBytes?: number;
  /** Wait before restarting a kept-warm worker that died (doubles per failure, five tries). */
  restartDelayMs?: number;
  /** The background worker is stopped this long after its last render. */
  backgroundIdleMs?: number;
  now?: () => number;
}

/** One sentence of a line, told the moment it is ready. */
export interface SentenceReady {
  index: number;
  total: number;
  /** 8 kHz mono PCM16 of just this sentence (no padding). */
  pcm: Int16Array;
  cached: boolean;
}

export interface LineOptions {
  voice?: string;
  priority?: RenderPriority;
  /** Called in order as each sentence is ready, so a line can start before the rest is made. */
  onSentence?: (sentence: SentenceReady) => void;
}

/** How a piece of speech is made: the engine, its mood (from the words, unless the person turned emotion off). */
interface Delivery {
  engine: EngineId;
  mood: Mood;
  level: EmotionLevel;
}

/** What one engine owns while it is in use: its workers and its slice of the sentence cache. */
interface EngineRuntime {
  id: EngineId;
  paths: NaturalPaths;
  urgent: WorkerProc;
  /** Kokoro's niced second worker; the single-worker engines have none (urgent and background share one). */
  background: WorkerProc | null;
  cache: SentenceCache;
}

/** What the engine renders at: always its own pace. The person's speed is applied after, by `timeStretch`. */
const SPEED = 1.0;
const WARM_TEXT = "Hello.";

/**
 * The natural voice: a sentence cache over the Python workers of the current engine. Kokoro runs two (urgent at
 * normal priority, background niced); the MLX engines run one, since a second copy would double the GPU memory and
 * nice does nothing for the GPU. Renders for one worker are serial, so the CPU is never hammered by two at once.
 * Switching engine stops the old engine's workers and starts the new one's.
 */

export class NaturalVoice {
  private readonly rtfs: RtfTracker;
  private readonly runtimes = new Map<EngineId, EngineRuntime>();
  private active: EngineId | null = null;
  private readonly tmp = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-natural-"));
  private readonly inflight = new Map<string, Promise<Int16Array | null>>();
  private keepWarm = false;
  private restartFailures = 0;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private backgroundTimer: ReturnType<typeof setTimeout> | null = null;
  private backgroundBusy = 0;
  private prewarmChain: Promise<unknown> = Promise.resolve();
  private readonly restartDelayMs: number;
  private readonly backgroundIdleMs: number;
  private readonly now: () => number;
  private readonly pathsFor: (engine: EngineId) => NaturalPaths;

  constructor(
    /** One engine's paths, or where to find each engine's (a plain set of paths serves whichever engine is asked). */
    paths: NaturalPaths | ((engine: EngineId) => NaturalPaths),
    private readonly settings: () => NaturalSettings,
    private readonly options: NaturalVoiceOptions = {},
  ) {
    this.restartDelayMs = options.restartDelayMs ?? 2_000;
    this.backgroundIdleMs = options.backgroundIdleMs ?? 30_000;
    this.now = options.now ?? Date.now;
    this.rtfs = new RtfTracker(this.now);
    this.pathsFor = typeof paths === "function" ? paths : () => paths;
  }

  /** The engine in use now. */
  get engine(): EngineId {
    return this.settings().engine ?? DEFAULT_ENGINE;
  }

  private get level(): EmotionLevel {
    return this.settings().emotion ?? DEFAULT_EMOTION;
  }

  /**
   * The current engine's real-time factor (render time / audio time as played): a running average over the sentences
   * it rendered, a conservative seed until one has been measured. Speed is in it, since a faster pace is shorter audio.
   */
  rtf(engine: EngineId = this.engine): number {
    return this.rtfs.rtf(engine);
  }

  /** What a streamed answer needs to know to start safely: the engine's real-time factor and the speed in force. */
  pace(): { rtf: number; speed: number } {
    return { rtf: this.rtf(), speed: this.speed };
  }

  /** The speaking speed in force (1 when the settings say nothing). */
  private get speed(): number {
    return this.settings().speed ?? DEFAULT_SPEED;
  }

  private runtime(id: EngineId): EngineRuntime {
    let runtime = this.runtimes.get(id);
    if (!runtime) {
      const paths = this.pathsFor(id);
      const single = VOICE_ENGINES[id].workers === 1;
      runtime = {
        id,
        paths,
        urgent: new WorkerProc(paths, this.tmp, `u${id}`, null, () => {
          if (this.active === id) this.urgentDied();
        }),
        background: single ? null : new WorkerProc(paths, this.tmp, `b${id}`, BACKGROUND_NICE),
        cache: new SentenceCache(
          this.options.cacheDir ?? path.join(paths.dir, "cache"),
          engineTag(paths, id),
          this.options.cacheMaxBytes,
        ),
      };
      this.runtimes.set(id, runtime);
    }
    return runtime;
  }

  /** The runtime of the engine in use; a change of engine since the last look stops the old engine's workers. */
  private current(): EngineRuntime {
    const id = this.engine;
    if (this.active !== null && this.active !== id) {
      this.stopRuntime(this.active);
      this.restartFailures = 0;
    }
    this.active = id;
    return this.runtime(id);
  }

  private stopRuntime(id: EngineId): void {
    const runtime = this.runtimes.get(id);
    if (!runtime) return;
    runtime.urgent.stop();
    runtime.background?.stop();
  }

  /** Installed and switched on. */
  get usable(): boolean {
    // A cloning engine with no reference clip yet cannot speak: calls use the add-on's voice until its clips are made.
    return (
      this.settings().enabled &&
      naturalInstalled(this.pathsFor(this.engine)) &&
      availableVoices(this.pathsFor(this.engine), this.engine).length > 0
    );
  }

  /** Cache hit rate since this daemon started (0..1; null before any look). */
  get cacheHitRate(): number | null {
    let hits = 0;
    let misses = 0;
    for (const runtime of this.runtimes.values()) {
      hits += runtime.cache.totalHits;
      misses += runtime.cache.totalMisses;
    }
    return hits + misses === 0 ? null : hits / (hits + misses);
  }

  /** How the current engine speaks `text`: the mood its words ask for at the person's level. */
  private delivery(text: string, engine = this.engine): Delivery {
    return VOICE_ENGINES[engine].emotion
      ? { engine, ...moodFor(text, this.level) }
      : { engine, mood: "neutral", level: "off" };
  }

  /** What the sentence cache keys a voice by: for the expressive engines, the mood and level are part of it. */
  private voiceKey(voice: string, delivery: Delivery): string {
    return delivery.engine === "kokoro" ? voice : `${voice}|${delivery.mood}|${delivery.level}`;
  }

  /**
   * Starts the worker now and renders a tiny sentence, so the first real call does not pay for loading the model;
   * and keeps it alive (a worker that dies is started again). Call after the daemon starts, after setup and after
   * the engine is changed.
   */
  async warm(): Promise<boolean> {
    if (!this.usable) return false;
    this.keepWarm = true;
    const runtime = this.current();
    const delivery = this.delivery(WARM_TEXT);
    const pcm = await runtime.urgent.render(WARM_TEXT, this.settings().voice, SPEED, delivery.mood, delivery.level);
    if (pcm) this.restartFailures = 0;
    return pcm !== null;
  }

  private urgentDied(): void {
    if (!this.keepWarm || !this.usable || this.restartTimer) return;
    if (this.restartFailures >= 5) return;
    const delay = this.restartDelayMs * 2 ** this.restartFailures;
    this.restartFailures += 1;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      void this.warm();
    }, delay);
    this.restartTimer.unref?.();
  }

  /**
   * 24 kHz mono PCM of `text` (one piece, no cache), or null if the worker could not make it. `engine` names one
   * other than the current (a preview before switching).
   */
  render(
    text: string,
    voice?: string,
    priority: RenderPriority = "urgent",
    engine?: EngineId,
    speed: number = this.speed,
  ): Promise<Int16Array | null> {
    const id = engine ?? this.engine;
    const known =
      voice !== undefined &&
      voice !== "" &&
      engineHasVoice(id, voice) &&
      (!usesReferenceClips(id) || fs.existsSync(referenceClip(this.pathsFor(id).dir, voice)));
    if (voice ? !known || !naturalInstalled(this.pathsFor(id)) : !this.usable) {
      return Promise.resolve(null);
    }
    const runtime = engine === undefined || engine === this.engine ? this.current() : this.runtime(id);
    const delivery = this.delivery(text, id);
    const proc = this.procFor(runtime, priority);
    return proc
      .render(text, voice ?? this.settings().voice, SPEED, delivery.mood, delivery.level, priority)
      .then((pcm) => (pcm ? timeStretch(pcm, speed) : pcm));
  }

  /** The background worker where an engine has one, else the only worker. */
  private procFor(runtime: EngineRuntime, priority: RenderPriority): WorkerProc {
    if (priority === "urgent" || !runtime.background) return runtime.urgent;
    this.backgroundBusy += 1;
    if (this.backgroundTimer) clearTimeout(this.backgroundTimer);
    this.backgroundTimer = null;
    return runtime.background;
  }

  private backgroundDone(runtime: EngineRuntime): void {
    if (!runtime.background) return;
    this.backgroundBusy = Math.max(0, this.backgroundBusy - 1);
    if (this.backgroundBusy > 0) return;
    if (this.backgroundTimer) clearTimeout(this.backgroundTimer);
    this.backgroundTimer = setTimeout(() => {
      this.backgroundTimer = null;
      if (this.backgroundBusy === 0) runtime.background?.stop();
    }, this.backgroundIdleMs);
    this.backgroundTimer.unref?.();
  }

  /** One sentence as 8 kHz PCM: from the cache, else rendered (and kept). */
  private async sentence(
    text: string,
    voice: string,
    priority: RenderPriority,
    delivery: Delivery,
  ): Promise<{ pcm: Int16Array; cached: boolean; ms: number } | null> {
    const runtime = this.current();
    const speed = this.speed;
    const key = runtime.cache.key(this.voiceKey(voice, delivery), speed, text);
    const hit = runtime.cache.get(key);
    if (hit) return { pcm: hit, cached: true, ms: 0 };
    const began = this.now();
    const flight = `${runtime.id}:${priority}:${key}`;
    let made = this.inflight.get(flight);
    if (!made) {
      made = (async () => {
        try {
          const proc = this.procFor(runtime, priority);
          const pcm = await proc.render(text, voice, SPEED, delivery.mood, delivery.level, priority);
          if (!pcm || pcm.length === 0) return null;
          const line = downsampleToLine(timeStretch(pcm, speed));
          this.rtfs.note(runtime.id, began, line.length);
          runtime.cache.put(key, line);
          return line;
        } finally {
          this.inflight.delete(flight);
          if (priority === "background") this.backgroundDone(runtime);
        }
      })();
      this.inflight.set(flight, made);
    }
    const pcm = await made;
    return pcm ? { pcm, cached: false, ms: this.now() - began } : null;
  }

  /**
   * The words as one padded 8 kHz line, made of cached sentences plus whatever is missing, which is rendered in
   * order (all queued at once on the worker) so the first sentence is ready first. Null if any sentence failed.
   * The whole line has one mood.
   */
  async line(text: string, options: LineOptions = {}): Promise<Int16Array | null> {
    const voice = options.voice ?? this.settings().voice;
    const priority = options.priority ?? "urgent";
    const parts = splitSentences(text);
    if (parts.length === 0) return null;
    const delivery = this.delivery(text);
    const began = this.now();
    const renders = parts.map((part) => this.sentence(part, voice, priority, delivery));
    const pieces: Int16Array[] = [];
    const stats: LineStats = { sentences: parts.length, hits: 0, renderMs: [] };
    let failed = false;
    for (let index = 0; index < renders.length; index += 1) {
      const made = await renders[index]!;
      if (!made) {
        failed = true;
        continue;
      }
      if (made.cached) stats.hits += 1;
      else stats.renderMs.push(made.ms);
      pieces.push(made.pcm);
      options.onSentence?.({ index, total: parts.length, pcm: made.pcm, cached: made.cached });
    }
    const info = {
      engine: delivery.engine,
      mood: delivery.mood,
      priority,
      sentences: stats.sentences,
      cacheHits: stats.hits,
      renderMs: stats.renderMs,
      totalMs: this.now() - began,
      hitRate: this.cacheHitRate === null ? null : Math.round(this.cacheHitRate * 100) / 100,
    };
    if (stats.renderMs.length > 0 || failed) logger.info("voice natural line", info);
    else logger.debug("voice natural line", info);
    if (failed) return null;
    return assembleLine(pieces, LEAD_SILENCE_MS, TAIL_SILENCE_MS);
  }

  /**
   * Renders (niced, in the background) whatever of these phrases is not cached yet, one at a time; resolves when
   * done. Cheap to call again: cached sentences cost a file look. Call it again after the engine changes.
   */
  prewarm(texts: readonly string[], voice?: string): Promise<{ rendered: number; cached: number }> {
    const run = async (): Promise<{ rendered: number; cached: number }> => {
      let rendered = 0;
      let cached = 0;
      if (!this.usable) return { rendered, cached };
      const engine = this.engine;
      const useVoice = voice ?? this.settings().voice;
      const seen = new Set<string>();
      for (const text of texts) {
        const delivery = this.delivery(text);
        for (const part of splitSentences(text)) {
          const key = this.current().cache.key(this.voiceKey(useVoice, delivery), this.speed, part);
          if (seen.has(key)) continue;
          seen.add(key);
          if (this.current().cache.has(key)) {
            cached += 1;
            continue;
          }
          // The engine changed under us: the next prewarm (started by the change) makes these for the new one.
          if (!this.usable || this.engine !== engine) return { rendered, cached };
          const made = await this.sentence(part, useVoice, "background", delivery);
          if (made && !made.cached) rendered += 1;
        }
      }
      logger.debug("voice natural prewarm", { rendered, cached });
      return { rendered, cached };
    };
    const result = this.prewarmChain.then(run, run);
    this.prewarmChain = result.catch(() => undefined);
    return result;
  }

  /**
   * A fixed sample through the same engine and telephone filter, without changing call settings. `engine` names one
   * other than the current, so the picker can audition before switching; its worker stops again afterwards.
   */
  async preview(voice: string, engine?: EngineId, speed?: number): Promise<Buffer | null> {
    const pcm = await this.render(
      VOICE_PREVIEW,
      resolveVoiceRequest(engine ?? this.engine, voice) as string,
      "urgent",
      engine,
      speed,
    );
    if (engine !== undefined && engine !== this.engine) this.stopRuntime(engine);
    return pcm?.length ? wavOfPcm(padLine(downsampleToLine(pcm))) : null;
  }

  /** The words as a telephone clip: 8 kHz G.711 mu-law. Null if they could not be made. */
  async clip(text: string, options: LineOptions = {}): Promise<Clip | null> {
    const line = await this.line(text, options);
    if (!line) return null;
    return { text, mulaw: encodeMulaw(line).toString("base64") };
  }

  /**
   * The words in the parts of `speechGroups` (the first sentence alone, later short ones merged to at least 80
   * characters), each as its own telephone clip, handed over in order the moment it is made, so the first can be sent
   * while the rest are still rendering. A part that could not be made is skipped (its index is missing). The clip text
   * is the part's own words (`speechParts`). Only the first clip carries lead silence and only the last tail silence:
   * the line adds a pad of its own between clips. Resolves when every sentence has been tried.
   */
  async sentenceClips(
    text: string,
    onClip: (part: { index: number; total: number; clip: Clip }) => void,
    options: Omit<LineOptions, "onSentence"> & { laterMin?: number } = {},
  ): Promise<void> {
    const { laterMin, ...lineOptions } = options;
    const groups = speechGroups(text, laterMin);
    const starts: number[] = [];
    const groupOf: number[] = [];
    let seen = 0;
    for (const [at, group] of groups.entries()) {
      starts.push(seen);
      for (let i = 0; i < group.length; i += 1) groupOf.push(at);
      seen += group.length;
    }
    const pieces = new Map<number, Int16Array>();
    await this.line(text, {
      ...lineOptions,
      onSentence: ({ index, pcm }) => {
        pieces.set(index, pcm);
        const at = groupOf[index] ?? -1;
        const group = groups[at];
        if (!group || starts[at]! + group.length - 1 !== index) return;
        const sentences = group.map((_, offset) => pieces.get(starts[at]! + offset));
        if (sentences.some((pcmOf) => !pcmOf)) return;
        const lead = at === 0 ? LEAD_SILENCE_MS : 0;
        const tail = at === groups.length - 1 ? TAIL_SILENCE_MS : 0;
        const line = assembleLine(sentences as Int16Array[], lead, tail);
        onClip({
          index: at,
          total: groups.length,
          clip: { text: group.join(" "), mulaw: encodeMulaw(line).toString("base64") },
        });
      },
    });
  }

  /**
   * Each of these texts as its own clip (a fixed head, the person's words, a fixed tail), handed over in order as it is
   * made. Every text is queued at once, so a fixed one in the sentence cache is ready the moment it is asked. Lead
   * silence only on the first, tail silence only on the last; a text that could not be made is skipped.
   */
  async partClips(
    parts: readonly string[],
    onClip: (part: { index: number; total: number; clip: Clip }) => void,
    options: Omit<LineOptions, "onSentence"> = {},
  ): Promise<void> {
    const made = parts.map(async (text) => {
      const pieces: Int16Array[] = [];
      const line = await this.line(text, { ...options, onSentence: ({ pcm }) => void pieces.push(pcm) });
      return line ? pieces : null;
    });
    for (const [index, text] of parts.entries()) {
      const pieces = await made[index]!;
      if (!pieces) continue;
      const lead = index === 0 ? LEAD_SILENCE_MS : 0;
      const tail = index === parts.length - 1 ? TAIL_SILENCE_MS : 0;
      const line = assembleLine(pieces, lead, tail);
      onClip({ index, total: parts.length, clip: { text, mulaw: encodeMulaw(line).toString("base64") } });
    }
  }

  /** The words as an 8 kHz WAV file, for a call this Mac places itself. Null if they could not be made. */
  async wav(text: string, options: LineOptions = {}): Promise<{ file: string; durationMs: number } | null> {
    const line = await this.line(text, options);
    if (!line) return null;
    const file = path.join(this.tmp, `s${this.fileCounter++}.wav`);
    fs.writeFileSync(file, wavOfPcm(line), { mode: 0o600 });
    return { file, durationMs: Math.round((line.length / LINE_RATE) * 1000) };
  }

  private fileCounter = 1;

  stop(): void {
    this.keepWarm = false;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    if (this.backgroundTimer) clearTimeout(this.backgroundTimer);
    this.restartTimer = null;
    this.backgroundTimer = null;
    for (const id of this.runtimes.keys()) this.stopRuntime(id);
    fs.rmSync(this.tmp, { recursive: true, force: true });
  }
}

/**
 * Every sentence the call flows say whatever the chat: the dialog's PIN lines, the call-in prompts and the greeting.
 * Pre-rendered at idle (`NaturalVoice.prewarm`) so they are instant when a call needs them.
 */
export function fixedPhrases(): string[] {
  return catalogFixedPhrases();
}

/** Plays the natural voice where it works, the plain one where it does not. */
export class NaturalSpeaker implements Speaker {
  constructor(
    private readonly natural: NaturalVoice,
    private readonly fallback: Speaker,
  ) {}

  async speak(text: string): Promise<{ file: string; durationMs: number }> {
    if (this.natural.usable) {
      const made = await this.natural.wav(text);
      if (made) return made;
    }
    return this.fallback.speak(text);
  }

  dispose(): void {
    this.natural.stop();
    this.fallback.dispose();
  }
}
