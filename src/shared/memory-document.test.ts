import { describe, expect, it } from "vitest";

import {
  memoryDocOf,
  MEMORY_DOC_ID,
  MEMORY_DOC_MAX_CHARS,
  MEMORY_DOC_MAX_ENTRIES,
  readMemoryDoc,
} from "./memory-document.js";

const wire = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
const entry = (n: number, over: Record<string, unknown> = {}) => ({
  id: `nb_${n}`,
  text: `lesson ${n}`,
  by: { kind: "duck", name: "Maple", taskTitle: "Footer" },
  createdAt: 1000 + n,
  lastUsedAt: 2000 + n,
  pinned: false,
  ...over,
});

describe("the Memory document (`memory`/memory)", () => {
  it("is one document per Pond", () => {
    expect(MEMORY_DOC_ID).toBe("memory");
  });

  it("round-trips the daemon's Memory view as the 10.1 entry shape", () => {
    const view = {
      entries: [entry(1), entry(2, { by: { kind: "person", name: "" }, pinned: true })],
      maxEntries: 40,
      maxChars: 6000,
    } as Parameters<typeof memoryDocOf>[0];
    const doc = memoryDocOf(view);
    expect(doc).toEqual({ v: 1, ...view });
    expect(readMemoryDoc(wire(doc))).toEqual(doc);
  });

  it("drops a malformed entry and keeps the rest", () => {
    const bad = [
      null,
      "text",
      entry(3, { id: "" }),
      entry(4, { text: "" }),
      entry(5, { text: 7 }),
      entry(6, { by: { kind: "robot", name: "x" } }),
      entry(7, { by: { kind: "duck", name: 1 } }),
      entry(8, { createdAt: "now" }),
      entry(9, { lastUsedAt: Infinity }),
      entry(10, { pinned: "yes" }),
      entry(11, { text: "x".repeat(301) }),
    ];
    const doc = readMemoryDoc({ v: 1, entries: [entry(1), ...bad, entry(2)], maxEntries: 40, maxChars: 6000 });
    expect(doc?.entries.map((e) => e.id)).toEqual(["nb_1", "nb_2"]);
  });

  it("caps the entries and the characters, and drops a wrong optional taskTitle by itself", () => {
    const many = Array.from({ length: MEMORY_DOC_MAX_ENTRIES + 10 }, (_, i) => entry(i));
    expect(readMemoryDoc({ v: 1, entries: many, maxEntries: 40, maxChars: 6000 })?.entries).toHaveLength(
      MEMORY_DOC_MAX_ENTRIES,
    );
    const wide = Array.from({ length: 30 }, (_, i) => entry(i, { text: "y".repeat(300) }));
    const read = readMemoryDoc({ v: 1, entries: wide, maxEntries: 40, maxChars: 6000 })!;
    expect(read.entries.reduce((n, e) => n + e.text.length, 0)).toBeLessThanOrEqual(MEMORY_DOC_MAX_CHARS);
    const titled = readMemoryDoc({
      v: 1,
      entries: [entry(1, { by: { kind: "duck", name: "M", taskTitle: "t".repeat(101) } })],
      maxEntries: 40,
      maxChars: 6000,
    })!;
    expect(titled.entries[0]!.by).toEqual({ kind: "duck", name: "M" });
  });

  it("reads nothing from a document that is not ours, and tolerates a missing or odd caps field", () => {
    expect(readMemoryDoc(null)).toBeNull();
    expect(readMemoryDoc({ v: 2, entries: [] })).toBeNull();
    expect(readMemoryDoc({ v: 1, entries: "no" })).toBeNull();
    const doc = readMemoryDoc({ v: 1, entries: [entry(1)], extra: true, maxEntries: "x" })!;
    expect(doc.maxEntries).toBe(MEMORY_DOC_MAX_ENTRIES);
    expect(doc.maxChars).toBe(MEMORY_DOC_MAX_CHARS);
    expect(doc).not.toHaveProperty("extra");
  });
});
