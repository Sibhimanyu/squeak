import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  installNatural,
  NATURAL_SETUP_SENTENCES,
  NaturalInstaller,
  NaturalSetupError,
  type NaturalSetupDeps,
  type NaturalSetupProgress,
} from "./natural-setup.js";
import { naturalInstalled, naturalPaths } from "./natural-voice.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "natural-setup-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Fakes every effect: nothing here makes a venv, runs pip or downloads the model. */
function fakeDeps(overrides: Partial<NaturalSetupDeps> = {}): NaturalSetupDeps {
  const paths = naturalPaths(dir);
  return {
    findPython: async () => "/fake/python3",
    makeVenv: async () => {
      fs.mkdirSync(path.dirname(paths.python), { recursive: true });
      fs.writeFileSync(paths.python, "");
    },
    pipInstall: async () => undefined,
    download: async (_url, file, _min, onBytes) => {
      onBytes(100_000_000);
      onBytes(200_000_000);
      fs.writeFileSync(file, "x");
    },
    listRepo: async () => [],
    findCached: () => null,
    makeReferenceClips: async () => undefined,
    freeBytes: () => 50_000_000_000,
    ...overrides,
  };
}

describe("installNatural", () => {
  it("installs step by step and reports rising progress", async () => {
    const seen: NaturalSetupProgress[] = [];
    const result = await installNatural(dir, (p) => seen.push(p), { deps: fakeDeps() });
    expect(result).toEqual({ ok: true });
    expect(naturalInstalled(naturalPaths(dir))).toBe(true);
    expect(seen.map((p) => p.step)).toContain("model");
    expect(seen.map((p) => p.step)).toContain("voices");
    const percents = seen.map((p) => p.percent ?? 0);
    expect([...percents].sort((a, b) => a - b)).toEqual(percents);
    expect(Math.max(...percents)).toBeLessThanOrEqual(99);
    const model = seen.find((p) => p.step === "model" && p.bytes === 100_000_000);
    expect(model?.text).toBe("Downloading the voice model: 100 of 326 MB");
    expect(model?.totalBytes).toBeGreaterThan(300_000_000);
  });

  it("says plainly when no Python 3.10+ is found", async () => {
    const result = await installNatural(dir, () => undefined, { deps: fakeDeps({ findPython: async () => null }) });
    expect(result).toEqual({ ok: false, code: "no-python" });
    expect(NATURAL_SETUP_SENTENCES["no-python"]).toContain("brew install python");
  });

  it("maps a network failure and a full disk to their own codes", async () => {
    const net = await installNatural(dir, () => undefined, {
      deps: fakeDeps({
        download: async () => {
          throw new NaturalSetupError("no-network", "curl exited 6");
        },
      }),
    });
    expect(net).toEqual({ ok: false, code: "no-network" });
    const disk = await installNatural(dir, () => undefined, { deps: fakeDeps({ freeBytes: () => 100_000_000 }) });
    expect(disk).toEqual({ ok: false, code: "no-space" });
  });
});

describe("NaturalInstaller", () => {
  it("runs one install at a time, ends ready, and refuses once installed", async () => {
    let release: () => void = () => undefined;
    let downloads = 0;
    const installer = new NaturalInstaller(dir, {
      deps: fakeDeps({
        download: async (_u, file) => {
          downloads += 1;
          await new Promise<void>((resolve) => (release = resolve));
          fs.writeFileSync(file, "x");
        },
      }),
    });
    expect(installer.status()).toEqual({ state: "idle", engine: "kokoro" });
    expect(installer.start()).toEqual({ ok: true });
    expect(installer.start()).toEqual({ ok: true });
    expect(installer.status().state).toBe("running");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(downloads).toBe(1);
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(installer.status()).toEqual({ state: "ready", engine: "kokoro" });
    expect(installer.start()).toEqual({ ok: false, reason: "The realistic voice is already installed." });
  });
});

describe("MLX engines", () => {
  const QWEN_FILES = [
    { path: ".gitattributes", size: 5 },
    { path: "README.md", size: 5 },
    { path: "config.json", size: 10 },
    { path: "model.safetensors", size: 400 },
    { path: "speech_tokenizer/model.safetensors", size: 200 },
  ];

  /** Fakes the engine's effects: the listing, a download that writes the right number of bytes, the venv. */
  function mlxDeps(overrides: Partial<NaturalSetupDeps> = {}, engine: "qwen3" | "chatterbox" | "ming" = "qwen3") {
    const paths = naturalPaths(dir, engine);
    const downloaded: string[] = [];
    const deps = fakeDeps({
      findPython: async (mlx) => (mlx ? "/fake/python3.12" : "/fake/python3"),
      makeVenv: async (_python, to) => {
        fs.mkdirSync(path.join(to, "venv", "bin"), { recursive: true });
        fs.writeFileSync(path.join(to, "venv", "bin", "python3"), "");
      },
      listRepo: async (repo) =>
        repo.endsWith("S3TokenizerV2")
          ? [
              { path: "config.json", size: 4 },
              { path: "model.safetensors", size: 50 },
            ]
          : QWEN_FILES,
      download: async (url, file, min, onBytes) => {
        downloaded.push(url.replace("https://huggingface.co/", ""));
        onBytes(min / 2);
        fs.writeFileSync(file, Buffer.alloc(min));
        onBytes(min);
      },
      ...overrides,
    });
    return { deps, downloaded, paths };
  }

  it("resumes: a file already whole is not fetched again, and a half file is never taken as installed", async () => {
    const { deps, downloaded, paths } = mlxDeps();
    fs.mkdirSync(paths.model, { recursive: true });
    fs.writeFileSync(path.join(paths.model, "config.json"), Buffer.alloc(10));
    fs.writeFileSync(path.join(paths.model, "model.safetensors.part"), Buffer.alloc(100));
    expect(naturalInstalled(paths)).toBe(false);
    await installNatural(dir, () => undefined, { engine: "qwen3", deps });
    expect(downloaded.some((url) => url.endsWith("/config.json"))).toBe(false);
    expect(downloaded).toHaveLength(2);
  });
});

describe("one install at a time, and removing an engine", () => {
  const installFake = (engine: "kokoro" | "qwen3") => {
    const paths = naturalPaths(dir, engine);
    fs.mkdirSync(paths.dir, { recursive: true });
    for (const file of [paths.python, paths.worker, ...(paths.required ?? [paths.model, paths.voices])]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "x");
    }
    return paths;
  };

  it("removes an engine's folder, but never the one in use or the only Kokoro", () => {
    const installer = new NaturalInstaller(dir, { deps: fakeDeps() });
    installFake("kokoro");
    const qwen = installFake("qwen3");
    expect(installer.installedEngines()).toEqual(["kokoro", "qwen3"]);
    expect(installer.remove("qwen3", "qwen3")).toMatchObject({ ok: false });
    expect(fs.existsSync(qwen.dir)).toBe(true);
    expect(installer.remove("qwen3", "kokoro")).toEqual({ ok: true });
    expect(fs.existsSync(qwen.dir)).toBe(false);
    expect(installer.remove("kokoro", "qwen3")).toEqual({
      ok: false,
      reason: "Kokoro is the only voice engine installed.",
    });
    expect(naturalInstalled(naturalPaths(dir))).toBe(true);
  });
});
