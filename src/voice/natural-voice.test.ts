import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { encodeMulaw, mulawToLinear } from "./clips.js";
import { NaturalSettingsStore, NaturalVoice, type NaturalSettings, renderCallClips } from "./natural-voice.js";
import { speechParts } from "./natural-cache.js";
import { NATURAL_VOICES, type EngineId } from "./voice-engines.js";
import { openBody, readRequest, sealRequest } from "./relay-protocol.js";
import { randomBytes } from "node:crypto";

const script = {
  greeting: "Squeak. Blume needs an answer.",
  question: "Which way? Press 1 for A.",
  options: [{ letter: "A", title: "Merge" }],
};

describe("mu-law clips", () => {
  it("round-trips a tone within G.711 error", () => {
    const pcm = Int16Array.from({ length: 800 }, (_, i) => Math.round(Math.sin(i / 5) * 12000));
    const back = encodeMulaw(pcm);
    for (let i = 0; i < pcm.length; i += 1) {
      expect(Math.abs(mulawToLinear(back[i]!) - pcm[i]!)).toBeLessThan(Math.abs(pcm[i]!) * 0.07 + 40);
    }
  });
});

describe("audio in a sealed request", () => {
  it("travels sealed and is read back; bad audio is dropped, not fatal", () => {
    const key = randomBytes(32).toString("base64");
    const at = Date.now();
    const base = { v: 1 as const, id: "abc", at, expiresAt: at + 60_000, answerable: true, script };
    const clip = { text: script.greeting, mulaw: Buffer.alloc(80, 0xff).toString("base64") };
    const read = readRequest(key, "abc", sealRequest(key, { ...base, audio: [clip] }), at);
    expect(read.ok && read.request.audio).toEqual([clip]);
    const plain = readRequest(key, "abc", sealRequest(key, base), at);
    expect(plain.ok && plain.request.audio).toBeUndefined();
    expect(openBody(key, "req", "abc", sealRequest(key, base))).toBeTruthy();
  });
});

describe("renderCallClips", () => {
  it("skips prompts that fail and returns undefined when none work or the voice is off", async () => {
    const clip = async (text: string) => (text.includes("PIN is not right") ? null : { text, mulaw: "AAAA" });
    const got = await renderCallClips({ usable: true, clip }, script, "ask");
    expect(got?.length).toBeGreaterThan(0);
    expect(got?.every((c) => !c.text.includes("not right"))).toBe(true);
    expect(await renderCallClips({ usable: false, clip }, script, "ask")).toBeUndefined();
    expect(await renderCallClips({ usable: true, clip: async () => null }, script, "ask")).toBeUndefined();
  });

  it("stops at the time budget", async () => {
    let t = 0;
    const got = await renderCallClips(
      { usable: true, clip: async (text) => ((t += 20_000), { text, mulaw: "AAAA" }) },
      script,
      "ask",
      25_000,
      () => t,
    );
    expect(got).toHaveLength(2);
  });
});

describe("NaturalSettingsStore", () => {
  const fileIn = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "nat-")), "n.json");

  it("refuses an unknown engine or emotion, and a switch to an engine that is not installed", () => {
    const store = new NaturalSettingsStore(fileIn(), (engine) => engine === "kokoro");
    expect(store.apply({ engine: "elevenlabs" }).ok).toBe(false);
    expect(store.apply({ emotion: "loud" }).ok).toBe(false);
    expect(store.apply({ emotion: "off" })).toEqual({ ok: true });
    expect(store.apply({ engine: "qwen3" })).toEqual({
      ok: false,
      reason: "Set up Qwen3-TTS (expressive) on the Mac first.",
    });
    expect(store.settings.engine).toBe("kokoro");
  });
});

describe("engines in one NaturalVoice", () => {
  /** A worker that records each request and writes a tone, one file per engine so the tests can tell which ran. */
  function fakeEngines() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-engines-test-"));
    const record = path.join(dir, "requests.jsonl");
    const worker = path.join(dir, "worker.cjs");
    fs.writeFileSync(
      worker,
      `
      const fs = require("node:fs");
      const readline = require("node:readline");
      console.log(JSON.stringify({ready:true}));
      readline.createInterface({input:process.stdin}).on("line", line => {
        const request = JSON.parse(line);
        if (request.text.includes("never answers")) return;
        fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({ ...request, pid: process.pid, worker: process.argv[1], model: process.argv[2] }) + "\\n");
        const wav = Buffer.alloc(44 + 9600);
        wav.write("data", 36);
        wav.writeUInt32LE(9600, 40);
        fs.writeFileSync(request.out, wav);
        console.log(JSON.stringify({id:request.id,ok:true}));
      });
    `,
    );
    const weights = path.join(dir, "weights.bin");
    fs.writeFileSync(weights, "x");
    for (const engine of ["ming", "chatterbox"]) {
      fs.mkdirSync(path.join(dir, engine, "refs"), { recursive: true });
      for (const voice of NATURAL_VOICES) fs.writeFileSync(path.join(dir, engine, "refs", `${voice.id}.wav`), "x");
    }
    const pathsFor = (engine: EngineId) => ({
      dir: path.join(dir, engine),
      python: process.execPath,
      worker,
      model: weights,
      voices: weights,
      engine,
    });
    const requests = () =>
      fs.existsSync(record)
        ? fs
            .readFileSync(record, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as Record<string, unknown>)
        : [];
    return { dir, pathsFor, requests };
  }

  it("makes a streamed answer's clips in the merged parts, and a read-back's parts one by one", async () => {
    const { dir, pathsFor } = fakeEngines();
    const settings: NaturalSettings = { enabled: true, voice: "ryan", engine: "qwen3", emotion: "off" };
    const natural = new NaturalVoice(pathsFor, () => settings, { cacheDir: path.join(dir, "cache") });
    try {
      const text =
        "Right now: it runs. Short one. And this later sentence is long enough to stand on its own for a while. Last bit here.";
      const got: Array<{ index: number; total: number; text: string }> = [];
      await natural.sentenceClips(text, ({ index, total, clip }) => got.push({ index, total, text: clip.text }));
      expect(got.map((part) => part.text)).toEqual(speechParts(text));
      expect(got.map((part) => part.index)).toEqual([0, 1]);
      expect(got.every((part) => part.total === 2)).toBe(true);

      const fixed = ["I heard:", "Something the person said, quite long.", "Press 1 to send it."];
      const clips: string[] = [];
      await natural.partClips(fixed, ({ index, clip }) => (clips[index] = clip.text));
      expect(clips).toEqual(fixed);
    } finally {
      natural.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("starts a waiting urgent render before any waiting background one on a shared worker, FIFO within each", async () => {
    const { dir, pathsFor, requests } = fakeEngines();
    const settings: NaturalSettings = { enabled: true, voice: "ryan", engine: "qwen3", emotion: "off" };
    const natural = new NaturalVoice(pathsFor, () => settings, { cacheDir: path.join(dir, "cache") });
    try {
      const all = [
        natural.render("bg one", undefined, "background"),
        natural.render("bg two", undefined, "background"),
        natural.render("bg three", undefined, "background"),
        natural.render("bg four", undefined, "background"),
        natural.render("urgent one", undefined, "urgent"),
        natural.render("urgent two", undefined, "urgent"),
      ];
      expect((await Promise.all(all)).every((pcm) => pcm !== null)).toBe(true);
      // The first was already running; then both urgent ones, then the background ones in the order asked.
      expect(requests().map((r) => r.text)).toEqual([
        "bg one",
        "urgent one",
        "urgent two",
        "bg two",
        "bg three",
        "bg four",
      ]);
    } finally {
      natural.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keys the cache by engine, voice, mood and level, so switching never plays the wrong clip", async () => {
    const { dir, pathsFor, requests } = fakeEngines();
    const settings: NaturalSettings = { enabled: true, voice: "ryan", engine: "qwen3", emotion: "subtle" };
    const natural = new NaturalVoice(pathsFor, () => settings, { cacheDir: path.join(dir, "cache") });
    try {
      const say = "Squeak needs an answer.";
      await natural.line(say);
      await natural.line(say);
      expect(requests()).toHaveLength(1); // the second was cached
      settings.emotion = "strong";
      await natural.line(say);
      settings.voice = "aiden";
      await natural.line(say);
      settings.engine = "ming";
      settings.voice = "af_heart";
      await natural.line(say);
      expect(requests()).toHaveLength(4);
      settings.engine = "qwen3";
      settings.voice = "ryan";
      settings.emotion = "subtle";
      await natural.line(say);
      expect(requests()).toHaveLength(4); // back to the first: still cached
    } finally {
      natural.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  // starts real worker processes: slow when the whole suite runs at once

  it("falls back (null) when the engine's worker cannot start", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-engines-test-"));
    const broken = path.join(dir, "worker.cjs");
    fs.writeFileSync(broken, "process.exit(1)");
    const file = path.join(dir, "w");
    fs.writeFileSync(file, "x");
    const natural = new NaturalVoice(
      (engine) => ({ dir, python: process.execPath, worker: broken, model: file, voices: file, engine }),
      () => ({ enabled: true, voice: "ryan", engine: "qwen3" }),
      { cacheDir: path.join(dir, "cache") },
    );
    try {
      expect(await natural.line("This line will not be made.")).toBeNull();
      expect(await natural.wav("Nor will this one, either.")).toBeNull();
    } finally {
      natural.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("RelayLine with clips", () => {
  it("writes the audio with a long timeout, and sends the call without it if that write fails", async () => {
    const { RelayLine } = await import("./relay-line.js");
    const key = randomBytes(32).toString("base64");
    const writes: Array<{ audio: boolean; timeoutMs?: number }> = [];
    const store = {
      set: async (_path: string, doc: { box: string }, options: { timeoutMs?: number } = {}) => {
        const body = openBody(key, "req", _path.split("/").pop()!, doc as never) as { audio?: unknown };
        writes.push({ audio: Boolean(body.audio), ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) });
        if (body.audio) throw new Error("timed out");
      },
      get: async () => null,
      delete: async () => undefined,
      watch: (_path: string, onChange: () => void) => {
        setTimeout(onChange, 0);
        return () => undefined;
      },
    };
    let t = 0;
    const line = new RelayLine({
      store: store as never,
      channel: "c".repeat(22),
      key,
      clips: async () => [{ text: "hi", mulaw: "AAAA" }],
      now: () => (t += 400_000),
    });
    await line.call(script, true);
    expect(writes).toEqual([{ audio: true, timeoutMs: 90_000 }, { audio: false }]);
  });
});
