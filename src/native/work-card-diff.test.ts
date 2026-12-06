import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  countFor,
  TaskDiffCounts,
  WORKING_REFRESH_MS,
  type TaskChangesPort,
  type TaskCounts,
} from "./work-card-diff.js";

type Read = Awaited<ReturnType<TaskChangesPort>>;
const set = (files: Array<[string, number, number]>, binary: string[] = []): Read => ({
  files: [
    ...files.map(([p, added, removed]) => ({ path: p, added, removed })),
    ...binary.map((p) => ({ path: p, added: 0, removed: 0, binary: true })),
  ],
  totals: {
    files: files.length + binary.length,
    added: files.reduce((n, f) => n + f[1], 0),
    removed: files.reduce((n, f) => n + f[2], 0),
  },
});
const flush = () => new Promise((r) => setTimeout(r, 0));

function rig(persistPath?: string) {
  const clock = { at: 1_000 };
  const answer: { value: Read | "throw" } = { value: set([["src/A.swift", 3, 1]]) };
  const ready: string[] = [];
  let reads = 0;
  const counts = new TaskDiffCounts({
    read: async () => {
      reads += 1;
      if (answer.value === "throw") throw new Error("git gone");
      return answer.value;
    },
    now: () => clock.at,
    ...(persistPath ? { persistPath } : {}),
    onReady: (id) => ready.push(id),
  });
  return { counts, clock, answer, ready, reads: () => reads };
}

describe("TaskDiffCounts", () => {
  it("answers at once with nothing, reads behind it, then holds the counts and says so", async () => {
    const r = rig();
    expect(r.counts.get("t1", "s1", false)).toBeUndefined();
    await flush();
    expect(r.ready).toEqual(["t1"]);
    expect(r.counts.get("t1", "s1", false)?.files["src/A.swift"]).toEqual({ added: 3, removed: 1 });
  });

  it("a working Task is read again only after the refresh interval", async () => {
    const r = rig();
    r.counts.get("t1", "s1", false);
    await flush();
    r.counts.get("t1", "s1", false);
    await flush();
    expect(r.reads()).toBe(1);
    r.clock.at += WORKING_REFRESH_MS;
    r.answer.value = set([["src/A.swift", 9, 1]]);
    r.counts.get("t1", "s1", false);
    await flush();
    expect(r.reads()).toBe(2);
    expect(r.counts.get("t1", "s1", false)?.totals.added).toBe(9);
  });

  it("a settled Task keeps what it captured: a later empty or failed read never replaces it", async () => {
    const r = rig();
    r.counts.get("t1", "s1", true);
    await flush();
    expect(r.counts.get("t1", "s1", true)?.totals).toEqual({ files: 1, added: 3, removed: 1 });
    // The branch merged and its folder is gone: git says nothing.
    r.answer.value = set([]);
    r.counts.get("t1", "s1", true);
    r.answer.value = "throw";
    r.counts.get("t1", "s1", true);
    await flush();
    expect(r.reads()).toBe(1); // a settled Task is read once
    expect(r.counts.get("t1", "s1", true)?.totals.added).toBe(3);
  });

  it("a read that finds nothing, or fails, leaves the counts absent (never 0)", async () => {
    const r = rig();
    r.answer.value = set([]);
    expect(r.counts.get("t1", "s1", true)).toBeUndefined();
    await flush();
    expect(r.counts.get("t1", "s1", true)).toBeUndefined();
    const f = rig();
    f.answer.value = "throw";
    f.counts.get("t2", "s1", false);
    await flush();
    expect(f.counts.get("t2", "s1", false)).toBeUndefined();
    expect(f.ready).toEqual([]);
  });

  it("mayRead false only serves what is held", async () => {
    const r = rig();
    expect(r.counts.get("t1", "s1", false, false)).toBeUndefined();
    await flush();
    expect(r.reads()).toBe(0);
  });

  it("binary files carry no count", async () => {
    const r = rig();
    r.answer.value = set([["a.ts", 1, 0]], ["logo.png"]);
    r.counts.get("t1", "s1", true);
    await flush();
    expect(Object.keys(r.counts.get("t1", "s1", true)!.files)).toEqual(["a.ts"]);
  });

  it("settled counts survive a restart and are not read again", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "work-card-diff-"));
    const file = path.join(dir, "counts.json");
    const first = rig(file);
    first.counts.get("t1", "s1", true);
    await flush();
    const second = rig(file);
    expect(second.counts.get("t1", "s1", true)?.totals.added).toBe(3);
    await flush();
    expect(second.reads()).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("countFor", () => {
  const counts: TaskCounts = {
    files: {
      "src/A.swift": { added: 1, removed: 2 },
      "ui/B.swift": { added: 3, removed: 0 },
      "x/B.swift": { added: 9, removed: 9 },
    },
    totals: { files: 3, added: 13, removed: 11 },
  };
  it("matches a path exactly, by its tail, or by a basename only one file has", () => {
    expect(countFor("src/A.swift", counts)).toEqual({ added: 1, removed: 2 });
    expect(countFor("A.swift", counts)).toEqual({ added: 1, removed: 2 });
    expect(countFor("/Users/sam/app/src/A.swift", counts)).toEqual({ added: 1, removed: 2 });
  });
  it("an ambiguous or unknown name has no count", () => {
    expect(countFor("B.swift", counts)).toBeUndefined();
    expect(countFor("C.swift", counts)).toBeUndefined();
  });
});
