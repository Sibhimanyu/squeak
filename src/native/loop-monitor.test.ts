import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { startLoopMonitor, type LoopWindow } from "./loop-monitor.js";

const here = path.dirname(fileURLToPath(import.meta.url));

describe("loop monitor", () => {
  it("says so when the loop is held, and stays quiet when it is not", async () => {
    const seen: Array<{ message: string; data: LoopWindow }> = [];
    const stop = startLoopMonitor({
      warn: (message, data) => seen.push({ message, data }),
      everyMs: 150,
      p99LimitMs: 10_000,
      maxLimitMs: 120,
    });
    try {
      await new Promise((r) => setTimeout(r, 200));
      expect(seen).toEqual([]);
      const until = Date.now() + 300;
      while (Date.now() < until) {
        /* hold the loop, as a synchronous child process does */
      }
      await new Promise((r) => setTimeout(r, 400));
      expect(seen.length).toBeGreaterThan(0);
      expect(seen[0]!.data.maxMs).toBeGreaterThanOrEqual(120);
      expect(seen[0]!.message).toMatch(/event loop stalled/);
    } finally {
      stop();
    }
  });
});

describe("host start-up never waits on child processes", () => {
  it("checks for gone streams after the host listens, through the async check", () => {
    const main = fs.readFileSync(path.join(here, "main.ts"), "utf8");
    expect(main).not.toMatch(/\.reconcileGone\(/); // the sync walk froze a 120-stream host for ~14 s on every start
    expect(main.indexOf("reconcileGoneAsync")).toBeGreaterThan(main.indexOf("await server.start()"));
  });
});
