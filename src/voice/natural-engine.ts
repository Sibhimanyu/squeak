import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

import { logger } from "../utils/logger.js";
import { pcmOfWav } from "./natural-cache.js";
import { WORKER_MARKER } from "./natural-worker-mlx.js";
import {
  DEFAULT_ENGINE,
  engineDir,
  referenceClip,
  usesReferenceClips,
  type EngineVoice,
  VOICE_ENGINES,
  type EngineId,
} from "./voice-engines.js";
import { LINE_RATE } from "./voice-constants.js";
import type { EmotionLevel, Mood } from "./voice-mood.js";

/**
 * The engine runtime of the natural voice: where an engine's files live, the Python worker process that renders, the
 * queue in front of it (urgent before background, one at a time) and the real-time factor measured from its renders.
 * It knows nothing of calls or sentences: `natural-voice.ts` composes it with the sentence cache (`natural-cache.ts`)
 * and the call audio (`call-audio.ts`).
 */

/** The worker makes about five seconds of speech a second here; a stuck one is killed after this. */
const RENDER_TIMEOUT_MS = 30_000;
/** An expressive engine loads gigabytes of weights before it answers: its first start is given longer. */
const MLX_START_TIMEOUT_MS = 120_000;
/** And a render is given longer too: they speak slower than Kokoro, and a long sentence is ten seconds of audio. */
const MLX_RENDER_TIMEOUT_MS = 60_000;

export interface NaturalPaths {
  dir: string;
  python: string;
  /** What the worker gets as its first argument: Kokoro's model file, an MLX engine's weights folder. */
  model: string;
  /** Its second: Kokoro's voice list, an MLX engine's own folder. */
  voices: string;
  worker: string;
  /** Which engine these are (absent: Kokoro). */
  engine?: EngineId;
  /** The files that prove the engine installed besides the Python and the worker (absent: `model` and `voices`). */
  required?: string[];
}

export function naturalPaths(supportDir: string, engine: EngineId = DEFAULT_ENGINE): NaturalPaths {
  const dir = engineDir(supportDir, engine);
  const python = path.join(dir, "venv", "bin", "python3");
  const worker = path.join(dir, "worker.py");
  if (engine === "kokoro") {
    return { dir, python, model: path.join(dir, "kokoro.onnx"), voices: path.join(dir, "voices.bin"), worker };
  }
  return {
    dir,
    python,
    model: path.join(dir, "model"),
    voices: dir,
    worker,
    engine,
    required: VOICE_ENGINES[engine].repos.flatMap((repo) => repo.proof.map((file) => path.join(dir, repo.dir, file))),
  };
}

/**
 * The voices an engine can speak right now: all of them, except that Ming and Chatterbox clone a reference clip made
 * with Kokoro (`ensureReferenceClips`), so a voice whose clip is not there yet is left out.
 */
export function availableVoices(paths: NaturalPaths, engine: EngineId): EngineVoice[] {
  const voices = VOICE_ENGINES[engine].voices;
  if (!usesReferenceClips(engine)) return [...voices];
  return voices.filter((voice) => fs.existsSync(referenceClip(paths.dir, voice.id)));
}

/**
 * Puts this version's worker script in an installed engine's folder before it starts, so a fix to the script reaches
 * MLX engines set up by an older Squeak without running setup again. A folder that cannot be written keeps its script.
 */
export function refreshWorker(paths: NaturalPaths): void {
  if (!paths.engine || paths.engine === "kokoro") return;
  const engine = VOICE_ENGINES[paths.engine];
  try {
    if (!fs.existsSync(paths.worker)) return;
    const current = fs.readFileSync(paths.worker, "utf8");
    // Only a script Squeak wrote: one put there by hand is left as it is, and so are the files beside it.
    if (!current.startsWith(WORKER_MARKER)) return;
    if (current !== engine.worker) fs.writeFileSync(paths.worker, engine.worker, { mode: 0o600 });
    writeEngineFiles(paths.dir, engine.files);
  } catch {
    // The script already there still speaks.
  }
}

/** An engine's small data files (the designed voices), rewritten only when they differ. */
export function writeEngineFiles(dir: string, files: Readonly<Record<string, string>> | undefined): void {
  for (const [name, contents] of Object.entries(files ?? {})) {
    const file = path.join(dir, name);
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === contents) continue;
    fs.writeFileSync(file, contents, { mode: 0o600 });
  }
}

/** Whether everything the worker needs is on disk. */
export function naturalInstalled(paths: NaturalPaths): boolean {
  return [paths.python, paths.worker, ...(paths.required ?? [paths.model, paths.voices])].every((file) =>
    fs.existsSync(file),
  );
}

interface Pending {
  resolve: (ok: boolean) => void;
  out: string;
}

/** `urgent`: a ringing call waits for it (normal CPU priority). `background`: made ahead at idle (niced). */
export type RenderPriority = "background" | "urgent";
/** Nice value of the background worker: it gives way to builds, agents and the urgent worker. */
export const BACKGROUND_NICE = 10;

/** One Python worker process, started on first use and kept for the next render; replaced if it dies or hangs. */
export class WorkerProc {
  private child: ChildProcess | null = null;
  private ready: Promise<void> | null = null;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  /** Renders waiting for their turn: an urgent one always starts before any background one; FIFO within each. */
  private readonly queue: Record<RenderPriority, Array<() => Promise<void>>> = { urgent: [], background: [] };
  private busy = false;
  /** Whether a start was ever requested (a death before that is not an unexpected one). */
  starts = 0;

  constructor(
    private readonly paths: NaturalPaths,
    private readonly tmp: string,
    private readonly tag: string,
    private readonly nice: number | null,
    /** Called when the process dies by itself (not by `stop`). */
    private readonly onDied?: () => void,
  ) {}

  get running(): boolean {
    return this.child !== null;
  }

  start(): Promise<void> {
    if (this.ready) return this.ready;
    this.starts += 1;
    refreshWorker(this.paths);
    const child = spawn(this.paths.python, [this.paths.worker, this.paths.model, this.paths.voices], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    if (this.nice !== null && child.pid) {
      try {
        os.setPriority(child.pid, this.nice);
      } catch {
        // Normal priority is only slower for others.
      }
    }
    this.child = child;
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-500)));
    const ready = new Promise<void>((resolve, reject) => {
      const lines = readline.createInterface({ input: child.stdout! });
      lines.on("line", (line) => {
        let message: { ready?: boolean; id?: number; ok?: boolean; error?: string } | null;
        try {
          message = JSON.parse(line);
        } catch {
          return;
        }
        if (!message) return;
        if (message.ready) return resolve();
        const waiting = message.id === undefined ? undefined : this.pending.get(message.id);
        if (!waiting) return;
        this.pending.delete(message.id!);
        if (!message.ok) logger.warn("voice natural speech failed", { error: message.error });
        waiting.resolve(message.ok === true);
      });
      child.on("error", reject);
      child.on("exit", (code) => {
        reject(new Error(`the voice worker exited ${code}: ${stderr.trim()}`));
        const mine = this.child === child;
        this.drop(child);
        if (mine && !this.stopping) this.onDied?.();
      });
    });
    this.ready = ready;
    ready.catch(() => this.drop(child));
    return ready;
  }

  private stopping = false;

  private drop(child: ChildProcess): void {
    if (this.child !== child) return;
    this.child = null;
    this.ready = null;
    for (const waiting of this.pending.values()) waiting.resolve(false);
    this.pending.clear();
  }

  /** 24 kHz mono PCM of `text`, or null if the worker could not make it. One at a time per worker. */
  render(
    text: string,
    voice: string,
    speed: number,
    mood: Mood = "neutral",
    level: EmotionLevel = "off",
    priority: RenderPriority = "urgent",
  ): Promise<Int16Array | null> {
    const run = async (): Promise<Int16Array | null> => {
      this.stopping = false;
      let startupTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          this.start(),
          new Promise<never>((_, reject) => {
            startupTimer = setTimeout(
              () => {
                this.child?.kill("SIGKILL");
                reject(new Error("the voice worker took too long to start"));
              },
              this.paths.engine ? MLX_START_TIMEOUT_MS : RENDER_TIMEOUT_MS,
            );
          }),
        ]);
      } catch (error) {
        logger.warn("voice natural speech could not start", {
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      } finally {
        clearTimeout(startupTimer);
      }
      const child = this.child;
      if (!child?.stdin) return null;
      const id = this.nextId++;
      const out = path.join(this.tmp, `${this.tag}${id}.wav`);
      const done = new Promise<boolean>((resolve) => this.pending.set(id, { resolve, out }));
      const timer = setTimeout(
        () => {
          logger.warn("voice natural speech timed out; restarting the worker");
          child.kill("SIGKILL");
        },
        this.paths.engine ? MLX_RENDER_TIMEOUT_MS : RENDER_TIMEOUT_MS,
      );
      child.stdin.write(`${JSON.stringify({ id, text, voice, speed, out, mood, level })}\n`);
      const ok = await done;
      clearTimeout(timer);
      try {
        return ok ? readPcm24k(fs.readFileSync(out)) : null;
      } catch {
        return null;
      } finally {
        fs.rmSync(out, { force: true });
      }
    };
    return new Promise<Int16Array | null>((resolve, reject) => {
      this.queue[priority].push(() => run().then(resolve, reject));
      this.pump();
    });
  }

  /** Starts the next waiting render if none runs: one at a time per worker, urgent first. */
  private pump(): void {
    if (this.busy) return;
    const next = this.queue.urgent.shift() ?? this.queue.background.shift();
    if (!next) return;
    this.busy = true;
    void next().finally(() => {
      this.busy = false;
      this.pump();
    });
  }

  stop(signal: NodeJS.Signals = "SIGTERM"): void {
    this.stopping = true;
    this.child?.kill(signal);
    this.child = null;
    this.ready = null;
    // Renders waiting on the stopped process fail now. Left waiting, the exit no longer counts as this worker's, so they
    // never settled, and every render queued behind them (and the one sample the app may ask for) hung for good.
    for (const waiting of this.pending.values()) waiting.resolve(false);
    this.pending.clear();
  }
}

/** Real-time factors assumed until an engine has rendered something here (a high guess waits rather than starves). */
const SEED_RTF: Record<EngineId, number> = { kokoro: 0.15, ming: 0.5, qwen3: 0.8, chatterbox: 1 };
const RTF_WEIGHT = 0.3;

/** Each engine's real-time factor (render time / audio time as played), a running average of what it did here. */
export class RtfTracker {
  private readonly rtfs = new Map<EngineId, number>();
  private readonly renderedAt = new Map<EngineId, number>();

  constructor(private readonly now: () => number) {}

  /** A running average over the sentences the engine rendered, a conservative seed until one has been measured. */
  rtf(engine: EngineId): number {
    return this.rtfs.get(engine) ?? SEED_RTF[engine];
  }

  /**
   * Folds one render into the engine's real-time factor. Renders queue on a serial worker, so the time counts from the
   * later of this render's start and the previous one's end, never from when it was queued.
   */
  note(engine: EngineId, queuedAt: number, samples: number): void {
    const end = this.now();
    const start = Math.max(queuedAt, this.renderedAt.get(engine) ?? 0);
    this.renderedAt.set(engine, end);
    const audioMs = (samples / LINE_RATE) * 1000;
    if (audioMs < 300 || end <= start) return;
    const sample = (end - start) / audioMs;
    const before = this.rtfs.get(engine);
    this.rtfs.set(engine, before === undefined ? sample : before + RTF_WEIGHT * (sample - before));
  }
}

/** The samples of a 16-bit mono WAV written by the worker. */
export function readPcm24k(wav: Buffer): Int16Array {
  return pcmOfWav(wav);
}
