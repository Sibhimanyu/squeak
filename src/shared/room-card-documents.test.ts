// The work card, the Shelf and the refusals on a Member's `rtasks` documents: what is kept, what is dropped, and that a read
// of what was written is the same bytes (the Owner's publish compares them).
import { describe, expect, it } from "vitest";

import {
  memberCardOf,
  readRefusals,
  readRoomTaskDoc,
  readShelfDoc,
  readWorkCardDoc,
  shelfDocOf,
  taskDocOf,
  type RoomTaskSource,
  type WorkCardDoc,
} from "./room-documents.js";

const wire = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

const card = (over: Partial<WorkCardDoc> = {}): WorkCardDoc => ({
  id: "task:1",
  postId: "p1",
  title: "Notarise 0.2.55",
  askedBy: { kind: "person", id: "u1", name: "Asha" },
  duck: { duckId: "d1", name: "Pip", sessionId: "chat-secret" },
  status: "done",
  stepCount: 7,
  files: [
    { path: "a.ts", edited: true, added: 4, removed: 1 },
    { path: "b.ts", edited: false },
  ],
  startedAt: 1000,
  endedAt: 9000,
  decisions: [{ kind: "ship", choice: "Ship", by: { id: "u2", name: "Dev" }, at: 8000 }],
  outcome: "PR #214 merged",
  outcomeText: "Notarised and shipped.",
  durationMs: 8000,
  version: 12,
  settled: true,
  ...over,
});

const task = (over: Partial<RoomTaskSource> = {}): RoomTaskSource => ({
  id: "task:1",
  messageId: "p1",
  text: "Notarise",
  title: "Notarise",
  state: "done",
  createdAt: 1,
  updatedAt: 2,
  ...over,
});

describe("memberCardOf", () => {
  it("blanks the chat ids, drops openPath, and keeps a thumb only when it is a data: or https: picture", () => {
    const c = card({
      children: [
        {
          taskId: "t2",
          title: "Sub",
          duck: { duckId: "d2", name: "Cleo", sessionId: "chat-2" },
          status: "working",
          stepCount: 1,
        },
      ],
      moment: {
        kind: "result",
        summary: "Done",
        artifacts: [
          { id: "a", kind: "canvas", title: "A", thumb: "data:image/png;base64,AAAA", openPath: "/Users/x/a.canvas" },
          { id: "b", kind: "screenshot", title: "B", thumb: "/Users/x/b.png", openPath: "/Users/x/b.png" },
          { id: "c", kind: "design", title: "C", thumb: "https://cdn.example/c.png", openPath: "/Users/x/c.psd" },
          { id: "d", kind: "canvas", title: "D", thumb: "file:///Users/x/d.png" },
        ],
      },
    });
    const m = memberCardOf(c);
    expect(m.duck.sessionId).toBe("");
    expect(m.children![0]!.duck!.sessionId).toBe("");
    const arts = (m.moment as unknown as { artifacts: Array<Record<string, unknown>> }).artifacts;
    expect(arts.map((a) => a.openPath)).toEqual([undefined, undefined, undefined, undefined]);
    expect(arts.map((a) => a.thumb)).toEqual([
      "data:image/png;base64,AAAA",
      undefined,
      "https://cdn.example/c.png",
      undefined,
    ]);
    // the Owner's own card is not changed
    expect(c.duck.sessionId).toBe("chat-secret");
  });
});

describe("a Task document with a card", () => {
  it("round-trips the card with everything a settled card draws, and never carries the chat id", () => {
    const doc = taskDocOf(task({ card: card() }))!;
    expect(doc.card).toMatchObject({
      status: "done",
      settled: true,
      outcome: "PR #214 merged",
      outcomeText: "Notarised and shipped.",
      durationMs: 8000,
      stepCount: 7,
      version: 12,
      duck: { name: "Pip", sessionId: "" },
      files: [
        { path: "a.ts", edited: true, added: 4, removed: 1 },
        { path: "b.ts", edited: false },
      ],
      decisions: [{ kind: "ship", by: { id: "u2", name: "Dev" } }],
    });
    expect(JSON.stringify(doc)).not.toContain("chat-secret");
    const read = readRoomTaskDoc(wire(doc));
    expect(read).toEqual(doc);
    expect(JSON.stringify(read)).toBe(JSON.stringify(doc));
  });

  it("round-trips an open question and an approval moment", () => {
    for (const moment of [
      {
        kind: "question" as const,
        taskId: "t9",
        requestId: "r1",
        text: "Which port?",
        options: ["3000", "4000"],
        freeText: true,
      },
      { kind: "approval" as const, requestId: "r2", text: "Run swift test", command: "swift test" },
    ]) {
      const doc = taskDocOf(task({ state: "working", card: card({ status: "asking", settled: false, moment }) }))!;
      expect(readRoomTaskDoc(wire(doc))).toEqual(doc);
      expect(doc.card!.moment).toEqual(moment);
    }
  });

  it("a bad card is dropped and the Task still reads; a document with no card has none", () => {
    const doc = wire(taskDocOf(task({ card: card() }))) as Record<string, unknown>;
    expect(readRoomTaskDoc({ ...doc, card: { id: "x" } })?.card).toBeUndefined();
    expect(readRoomTaskDoc({ ...doc, card: "nope" })?.title).toBe("Notarise");
    expect(readWorkCardDoc({ ...(doc.card as object), status: "stuck" })).toBeNull();
    expect(taskDocOf(task())!.card).toBeUndefined();
  });
});

describe("refusals", () => {
  const r = (key: string, at: number) => ({
    key,
    by: { id: "u2", name: "Dev" },
    action: "answer",
    reason: "Already answered by Sibhi",
    at,
  });

  it("travel on the Task document, one per key, the last 20, and round-trip", () => {
    const many = Array.from({ length: 25 }, (_, i) => r(`k${i}`, i + 1));
    const doc = taskDocOf(task({ refusals: [...many, r("k3", 99)] }))!;
    expect(doc.refusals).toHaveLength(20);
    expect(doc.refusals!.at(-1)!.key).toBe("k24");
    expect(readRoomTaskDoc(wire(doc))).toEqual(doc);
    expect(readRefusals([r("a", 1), r("a", 2), { key: "", by: {}, at: 1 }, "x"])).toEqual([r("a", 1)]);
  });

  it("a Task with none carries none", () => {
    expect(taskDocOf(task())!.refusals).toBeUndefined();
  });
});

describe("the Shelf document", () => {
  it("keeps url only when https and thumb only when data: or https:, caps at 40, and skips wrong items", () => {
    const items = Array.from({ length: 45 }, (_, i) => ({
      id: `i${i}`,
      kind: "canvas" as const,
      title: `T${i}`,
      cardId: "task:1",
      at: i + 1,
    }));
    const doc = shelfDocOf([
      { ...items[0]!, kind: "pr", url: "https://github.com/a/b/pull/1", thumb: "data:image/png;base64,AA" },
      { ...items[1]!, kind: "release", url: "http://insecure.example/x", thumb: "/Users/x/t.png" },
      ...items.slice(2),
    ]);
    expect(doc.items).toHaveLength(40);
    expect(doc.items[0]).toMatchObject({ url: "https://github.com/a/b/pull/1", thumb: "data:image/png;base64,AA" });
    expect(doc.items[1]).not.toHaveProperty("url");
    expect(doc.items[1]).not.toHaveProperty("thumb");
    expect(readShelfDoc(wire(doc))).toEqual(doc.items);
    expect(
      readShelfDoc({ v: 1, items: [{ id: "x", kind: "zip", title: "t", cardId: "c", at: 1 }, items[2]] }),
    ).toHaveLength(1);
    expect(readShelfDoc({ v: 2, items: [] })).toBeNull();
    // it is not a Task: the Task reader refuses it
    expect(readRoomTaskDoc(wire(doc))).toBeNull();
  });
});

describe("chip and thumbnail fields", () => {
  const big = (n: number): string => "data:image/png;base64," + "A".repeat(n);
  it("round-trips file counts (both or neither), the result diffstat and artifact thumbs", () => {
    const c = card({
      files: [
        { path: "a.ts", edited: true, added: 4, removed: 1 },
        { path: "half.ts", edited: true, added: 3 },
        { path: "b.ts", edited: false },
      ],
      moment: {
        kind: "result",
        diffstat: { files: 2, added: 9, removed: 3 },
        artifacts: [
          { id: "a", kind: "canvas", title: "A", thumb: "data:image/png;base64,AAAA", openPath: "/Users/x/a" },
          { id: "b", kind: "design", title: "B", thumb: "/Users/x/b.png" },
        ],
      },
    });
    const read = readWorkCardDoc(wire(memberCardOf(c)))!;
    expect(read.files).toEqual([
      { path: "a.ts", edited: true, added: 4, removed: 1 },
      { path: "half.ts", edited: true },
      { path: "b.ts", edited: false },
    ]);
    expect(read.moment).toMatchObject({ kind: "result", diffstat: { files: 2, added: 9, removed: 3 } });
    const arts = (read.moment as { artifacts: { thumb?: string; openPath?: string }[] }).artifacts;
    expect(arts[0]).toEqual({ id: "a", kind: "canvas", title: "A", thumb: "data:image/png;base64,AAAA" });
    expect(arts[1]).not.toHaveProperty("thumb");
    expect(readWorkCardDoc(wire(read))).toEqual(read);
  });

  it("keeps the thumbs of one card under the document cap, dropping the later ones", () => {
    const arts = Array.from({ length: 6 }, (_, i) => ({
      id: `a${i}`,
      kind: "canvas" as const,
      title: `A${i}`,
      thumb: big(50_000),
    }));
    const read = readWorkCardDoc(wire(card({ moment: { kind: "result", artifacts: arts } })))!;
    const out = (read.moment as { artifacts: { thumb?: string }[] }).artifacts;
    expect(out).toHaveLength(6);
    const total = out.reduce((n, a) => n + (a.thumb?.length ?? 0), 0);
    expect(total).toBeLessThanOrEqual(200_000);
    expect(out[0]!.thumb).toBeDefined();
    expect(out[5]!.thumb).toBeUndefined();
    expect(readWorkCardDoc(wire(read))).toEqual(read);
  });

  it("caps the Shelf's thumbs too", () => {
    const items = Array.from({ length: 10 }, (_, i) => ({
      id: `s${i}`,
      kind: "canvas" as const,
      title: `S${i}`,
      thumb: big(50_000),
      cardId: "c",
      at: i + 1,
    }));
    const doc = shelfDocOf(items);
    expect(doc.items).toHaveLength(10);
    expect(doc.items.reduce((n, a) => n + (a.thumb?.length ?? 0), 0)).toBeLessThanOrEqual(200_000);
    expect(JSON.stringify(doc).length).toBeLessThan(900_000);
  });
});
