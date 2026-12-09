import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ensureReferenceClips, type NaturalSetupDeps } from "./natural-setup.js";
import { availableVoices, naturalInstalled, naturalPaths, NaturalSettingsStore } from "./natural-voice.js";
import { NATURAL_VOICES, referenceClip, VOICE_ENGINES } from "./voice-engines.js";

const ids = (engine: keyof typeof VOICE_ENGINES) => VOICE_ENGINES[engine].voices.map((voice) => voice.id);
const shared = NATURAL_VOICES.map((voice) => voice.id);

describe("the shared voice list", () => {
  it("is all seven names on Kokoro, and only shared names on Ming and Chatterbox, in the shared order", () => {
    expect(ids("kokoro")).toEqual(shared);
    expect(shared).toEqual(["af_heart", "af_bella", "af_nicole", "bf_emma", "am_michael", "am_adam", "bm_george"]);
    for (const engine of ["ming", "chatterbox"] as const) {
      expect(ids(engine).length).toBeGreaterThan(0);
      expect(shared.filter((id) => ids(engine).includes(id))).toEqual(ids(engine));
      expect(VOICE_ENGINES[engine].voices).toEqual(NATURAL_VOICES.filter((v) => ids(engine).includes(v.id)));
      expect(ids(engine)).toContain(VOICE_ENGINES[engine].defaultVoice);
    }
  });
});

describe("clone engines on disk", () => {
  const withEngine = async (run: (dir: string, ming: ReturnType<typeof naturalPaths>) => void | Promise<void>) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-engines-"));
    try {
      const ming = naturalPaths(dir, "ming");
      for (const file of [ming.python, ming.worker, ...(ming.required ?? [])]) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, "x");
      }
      await run(dir, ming);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const clip = (ming: { dir: string }, voice: string) => {
    fs.mkdirSync(path.join(ming.dir, "refs"), { recursive: true });
    fs.writeFileSync(referenceClip(ming.dir, voice), "x");
  };

  it("counts as installed without reference clips, but lists only the voices whose clip exists", async () => {
    await withEngine((_dir, ming) => {
      expect(naturalInstalled(ming)).toBe(true);
      expect(availableVoices(ming, "ming")).toEqual([]);
      clip(ming, "am_michael");
      clip(ming, "af_nicole"); // not a Ming voice at all
      expect(availableVoices(ming, "ming").map((voice) => voice.id)).toEqual(["am_michael"]);
      expect(availableVoices(ming, "qwen3").length).toBe(VOICE_ENGINES.qwen3.voices.length);
      expect(availableVoices(ming, "kokoro").length).toBe(7);
    });
  });

  it("falls back to Heart for a voice with no clip, without touching the saved pick", async () => {
    await withEngine((_dir, ming) => {
      const file = path.join(path.dirname(ming.dir), "natural.json");
      const store = new NaturalSettingsStore(
        file,
        () => true,
        (engine, voice) => availableVoices(ming, engine).some((entry) => entry.id === voice),
      );
      expect(store.apply({ engine: "ming", voice: "bm_george" })).toEqual({ ok: true });
      clip(ming, "af_heart");
      expect(store.settings).toMatchObject({ voice: "af_heart", voices: { ming: "bm_george" } });
      expect(store.spoken("ming")).toBe("af_heart");
      expect(JSON.parse(fs.readFileSync(file, "utf8")).voices.ming).toBe("bm_george");
      clip(ming, "bm_george");
      expect(store.settings.voice).toBe("bm_george");
    });
  });
});

describe("ensureReferenceClips", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-refs-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const touch = (file: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "x");
  };
  const install = (engine: "kokoro" | "ming" | "chatterbox") => {
    const paths = naturalPaths(dir, engine);
    for (const file of [paths.python, paths.worker, ...(paths.required ?? [paths.model, paths.voices])]) touch(file);
    return paths;
  };
  const deps = (made: Array<[string, string[]]>, extra: Partial<NaturalSetupDeps> = {}): NaturalSetupDeps => ({
    findPython: async () => "/fake/python3",
    makeVenv: async (_python, to) => touch(path.join(to, "venv", "bin", "python3")),
    pipInstall: async () => undefined,
    download: async (_url, file) => touch(file),
    listRepo: async () => [],
    findCached: () => null,
    makeReferenceClips: async (_kokoro, folder, voices) => {
      made.push([path.basename(folder), [...voices]]);
      for (const voice of voices) touch(referenceClip(folder, voice));
    },
    freeBytes: () => 50_000_000_000,
    ...extra,
  });

  it("logs and gives up, never throwing, when Kokoro cannot be installed or a clip fails", async () => {
    install("ming");
    const logged: string[] = [];
    const none = await ensureReferenceClips(dir, {
      deps: deps([], { findPython: async () => null }),
      log: (detail) => logged.push(detail),
    });
    expect(none).toEqual([]);
    expect(logged[0]).toContain("Kokoro could not be installed");
    install("kokoro");
    const failed = await ensureReferenceClips(dir, {
      deps: deps([], {
        makeReferenceClips: async () => {
          throw new Error("kokoro crashed");
        },
      }),
      log: (detail) => logged.push(detail),
    });
    expect(failed).toEqual([]);
    expect(logged.at(-1)).toContain("kokoro crashed");
  });
});
