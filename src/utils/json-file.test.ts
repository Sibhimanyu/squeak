import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { logger } from "./logger.js";
import { Quota } from "./quota.js";
import { readJson, writeJsonAtomic } from "./json-file.js";
import { SpawnQueue } from "./spawn-queue.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "json-file-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("writeJsonAtomic", () => {
  it("writes with the mode and leaves no temp file", () => {
    const f = path.join(dir, "a.json");
    writeJsonAtomic(f, { a: 1 }, { mode: 0o600 });
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(f, "utf8")).toBe('{"a":1}');
    expect(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("keeps the old file and removes the temp when the rename throws", () => {
    const f = path.join(dir, "a.json");
    fs.writeFileSync(f, '{"old":true}');
    vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw new Error("boom");
    });
    expect(() => writeJsonAtomic(f, { a: 1 }, { mode: 0o600 })).toThrow("boom");
    expect(fs.readFileSync(f, "utf8")).toBe('{"old":true}');
    expect(fs.readdirSync(dir)).toEqual(["a.json"]);
  });
});

describe("readJson", () => {
  const schema = z.object({ a: z.number() });
  it("is null for a missing file, a schema mismatch and bad JSON", () => {
    const f = path.join(dir, "a.json");
    expect(readJson(f, schema)).toBeNull();
    fs.writeFileSync(f, '{"a":"x"}');
    expect(readJson(f, schema)).toBeNull();
    fs.writeFileSync(f, "{nope");
    expect(readJson(f, schema)).toBeNull();
  });
});

const HOUR = 3_600_000;

describe("Quota", () => {
  it("allows the limit, refuses the next, and frees a slot after the window", () => {
    let now = 1_000_000;
    const q = new Quota(2, HOUR, () => now);
    expect([q.take("a"), q.take("a"), q.take("a")]).toEqual([true, true, false]);
    now += HOUR;
    expect(q.take("a")).toBe(true);
  });

  it("an explicit earlier `at` does not count later entries", () => {
    const q = new Quota(2, HOUR, () => 0);
    expect(q.take("a", 5000)).toBe(true);
    expect(q.take("a", 6000)).toBe(true);
    expect(q.take("a", 1000)).toBe(true); // 5000 and 6000 are later than 1000
    expect(q.take("a", 1500)).toBe(true);
    expect(q.take("a", 1600)).toBe(false);
  });
});

describe("logger", () => {
  it("redacts sensitive values from log metadata", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    logger.error("test", {
      token: "123456789:abcdefghijklmnopqrstuvwxyzABCDE",
      env: "TELEGRAM_BOT_TOKEN=123456789:abcdefghijklmnopqrstuvwxyzABCDE",
      path: "/Users/xudong/project/file.txt",
      cliq: "https://cliq.zoho.com/api/v2/bots/squeak/incoming?zapikey=1001.abc.def&x=1",
      zoho: "refresh 1000.0123456789abcdef0123.fedcba9876543210fedc failed",
    });

    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining("ERROR"),
      "test",
      expect.objectContaining({
        token: "[REDACTED_TELEGRAM_BOT_TOKEN]",
        env: "TELEGRAM_BOT_TOKEN=[REDACTED]",
        path: "/Users/[REDACTED]/project/file.txt",
        cliq: "https://cliq.zoho.com/api/v2/bots/squeak/incoming?zapikey=[REDACTED]&x=1",
        zoho: "refresh [REDACTED_ZOHO_TOKEN] failed",
      }),
    );

    spy.mockRestore();
  });
});

describe("SpawnQueue", () => {
  it("starts waiting tasks in order and frees the slot when a task fails", async () => {
    const queue = new SpawnQueue(1);
    const order: number[] = [];
    const results = await Promise.allSettled([
      queue.run(async () => {
        order.push(1);
        throw new Error("boom");
      }),
      queue.run(async () => order.push(2)),
      queue.run(async () => order.push(3)),
    ]);
    expect(order).toEqual([1, 2, 3]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled", "fulfilled"]);
    expect(queue.active).toBe(0);
  });
});
