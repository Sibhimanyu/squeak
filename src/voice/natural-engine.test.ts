import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { NaturalVoice, type NaturalPaths } from "./natural-voice.js";

/** A worker that answers each request with half a second of silence at 24 kHz. */
function fakeWorker() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-engine-test-"));
  const worker = path.join(dir, "worker.cjs");
  fs.writeFileSync(
    worker,
    `
    const fs = require("node:fs");
    const readline = require("node:readline");
    console.log(JSON.stringify({ready:true}));
    readline.createInterface({input:process.stdin}).on("line", line => {
      const request = JSON.parse(line);
      const wav = Buffer.alloc(44 + 24000);
      wav.write("data", 36);
      wav.writeUInt32LE(24000, 40);
      fs.writeFileSync(request.out, wav);
      console.log(JSON.stringify({id:request.id,ok:true}));
    });
  `,
  );
  const weights = path.join(dir, "weights.bin");
  fs.writeFileSync(weights, "x");
  const paths: NaturalPaths = { dir, python: process.execPath, worker, model: weights, voices: weights };
  return { dir, paths };
}

describe("real-time factor", () => {
  it("starts from the engine's seed and follows what a render took, from the later of its queueing and the last end", async () => {
    const { dir, paths } = fakeWorker();
    let t = 1_000;
    const voice = new NaturalVoice(paths, () => ({ enabled: true, voice: "af_heart", engine: "kokoro" }), {
      cacheDir: path.join(dir, "cache"),
      now: () => t,
    });
    try {
      expect(voice.rtf()).toBe(0.15);
      expect(voice.rtf("qwen3")).toBe(0.8);
      expect(voice.pace()).toEqual({ rtf: 0.15, speed: 1 });
      // The clock only moves when asked: advance it while the worker renders, so the render "took" 250 ms for 0.5 s of audio.
      const made = voice.line("Hello there, this is a test sentence.");
      t += 250;
      expect(await made).not.toBeNull();
      // 250 ms of work for 500 ms of audio: the first sample is taken as it is.
      expect(voice.rtf()).toBeCloseTo(0.5, 2);
      expect(voice.cacheHitRate).toBe(0);
      // A second ask is a cache hit: no render, so the factor stays.
      const before = voice.rtf();
      await voice.line("Hello there, this is a test sentence.");
      expect(voice.rtf()).toBe(before);
      expect(voice.cacheHitRate).toBe(0.5);
    } finally {
      voice.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
