/* eslint-disable @typescript-eslint/no-explicit-any -- host events and timeline rows are built loosely in tests */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { Room } from "./room.js";
import { RoomTrace } from "./room-trace.js";
import type { FinishInput, FinishWriterPort } from "./room-finish.js";
import { humanFile } from "./room-voice.js";
import { NativeStore } from "./store.js";
import { TimelineLog } from "./timeline-log.js";
import type { HostEvent } from "./host.js";
import { rawDbForTests } from "./store-test-support.js";

const isoAgo = (minAgo: number): string => new Date(Date.now() - minAgo * 60_000).toISOString();

function rig(
  members: number,
  opts: {
    isPrivate?: (sessionId: string, projectId: string) => boolean;
    writers?: (line: string) => FinishWriterPort[];
  } = {},
) {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trace-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sibhi", members: () => members });
  const chat = (name: string) => {
    const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: name });
    room.setDuck(s.id, { name });
    return s;
  };
  const log = new TimelineLog(rawDbForTests(store));
  const trace = new RoomTrace({
    store,
    room,
    ...(opts.isPrivate ? { isPrivate: opts.isPrivate } : {}),
    ...(opts.writers ? { writers: opts.writers } : {}),
  });
  const listeners: Array<(e: HostEvent) => void> = [];
  trace.attach({ on: (_n: string, l: any) => void listeners.push(l), off: () => undefined } as any);
  const turn = (sessionId: string, turnId: string, labels: string[], opts: { room?: boolean; ago?: number } = {}) => {
    const iso = (minAgo: number): string => isoAgo(minAgo + (opts.ago ?? 0));
    log.append(sessionId, {
      type: "turn.started",
      turnId,
      promptMessageId: "m",
      text: "go",
      at: iso(5),
      ...(opts.room ? { room: true } : {}),
    } as any);
    labels.forEach((label, i) =>
      log.append(sessionId, {
        type: "step.added",
        turnId,
        stepId: `s${i}`,
        kind: "tool",
        label,
        status: "done",
        at: iso(4),
      }),
    );
    log.append(sessionId, { type: "reply.done", turnId, messageId: `r-${turnId}`, text: "Done.", at: iso(1) });
    const event = { type: "turn.ended", turnId, outcome: "done", at: iso(0) } as any;
    log.append(sessionId, event);
    for (const l of listeners) l({ type: "timeline", sessionId, event } as any);
  };
  return { store, project, room, chat, turn, trace, lines: () => store.roomPosts(project.id, { limit: 50 }) };
}

describe("RoomTrace (16.2a)", () => {
  it("a direct turn with one Edit step leaves exactly one Room line", async () => {
    const r = rig(1);
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Read App.tsx", "Edit LoginPage.tsx"]);
    await r.trace.idle();
    const rows = r.lines();
    expect(rows.map((p) => p.text)).toEqual(["Upma changed the login page for Sibhi"]);
    expect(rows[0]).toMatchObject({ authorKind: "agent", sessionId: s.id });
  });

  it("is marked on behalf of the Duck and tied to its turn", async () => {
    const r = rig(1);
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"]);
    await r.trace.idle();
    expect(r.lines()[0]!.id).toMatch(/^fb:/);
  });

  it("a turn with only Read steps leaves none", async () => {
    const r = rig(1);
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Read LoginPage.tsx", "Run ls"]);
    await r.trace.idle();
    expect(r.lines()).toEqual([]);
  });

  it("a push counts as a change", async () => {
    const r = rig(1);
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Run git push origin work"]);
    await r.trace.idle();
    expect(r.lines().map((p) => p.text)).toEqual(["Upma pushed the changes for Sibhi"]);
  });

  it("a solo one-Duck Pond leaves none", async () => {
    const r = rig(0);
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"]);
    await r.trace.idle();
    expect(r.lines()).toEqual([]);
  });

  it("a Room turn never leaves a trace line", async () => {
    const r = rig(1);
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"], { room: true });
    await r.trace.idle();
    expect(r.lines()).toEqual([]);
  });

  it("two changing turns 10 minutes apart leave one line that names both changes", async () => {
    const r = rig(1);
    const s = r.chat("Upma");
    const updated: string[] = [];
    r.room.on("post-updated", (row: { text: string }) => updated.push(row.text));
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"], { ago: 10 });
    await r.trace.idle();
    r.turn(s.id, "t2", ["Run git push origin work"]);
    await r.trace.idle();
    const rows = r.lines();
    expect(rows.map((p) => p.text)).toEqual(["Upma changed the login page and pushed the changes for Sibhi"]);
    expect(rows[0]!.editedAt).toBeFalsy();
    expect(updated).toEqual(["Upma changed the login page and pushed the changes for Sibhi"]);
  });

  it("two file edits in a row say how many files", async () => {
    const r = rig(1);
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"], { ago: 10 });
    await r.trace.idle();
    r.turn(s.id, "t2", ["Edit SettingsPage.tsx"]);
    await r.trace.idle();
    expect(r.lines().map((p) => p.text)).toEqual(["Upma changed 2 files for Sibhi"]);
  });

  it("two changing turns 40 minutes apart leave two lines", async () => {
    const r = rig(1);
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"], { ago: 40 });
    await r.trace.idle();
    r.turn(s.id, "t2", ["Edit SettingsPage.tsx"]);
    await r.trace.idle();
    expect(r.lines().map((p) => p.text)).toEqual([
      "Upma changed the login page for Sibhi",
      "Upma changed the settings page for Sibhi",
    ]);
  });

  it("turns that end together still settle into one line", async () => {
    const r = rig(1);
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"], { ago: 10 });
    r.turn(s.id, "t2", ["Run git push origin work"]);
    await r.trace.idle();
    expect(r.lines()).toHaveLength(1);
  });

  it("a private Duck's turn leaves none", async () => {
    const r = rig(1, { isPrivate: () => true });
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"]);
    await r.trace.idle();
    expect(r.lines()).toEqual([]);
  });

  it("says files as people do", () => {
    expect(humanFile("LoginPage.tsx")).toBe("login page");
    expect(humanFile("room_voice.test.ts")).toBe("room voice test");
  });
});

describe("RoomTrace lines as cards (17.3, flag roomCards)", () => {
  const before = process.env.SQUEAK_ROOM_CARDS;
  afterEach(() => {
    if (before === undefined) delete process.env.SQUEAK_ROOM_CARDS;
    else process.env.SQUEAK_ROOM_CARDS = before;
  });
  const CARD = { headline: "Upma changed the login page", status: "Done", points: ["The button now works"] };
  const model = (cards: string[]) => {
    const asks: FinishInput[] = [];
    const writers = (line: string): FinishWriterPort[] => [
      {
        write: async (i) => {
          asks.push(i);
          return i.card ? (cards[asks.filter((a) => a.card).length - 1] ?? "") : line;
        },
      },
    ];
    return { asks, writers };
  };

  it("a valid card posts under the fb:trace: id with text = the rendering", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const m = model([JSON.stringify(CARD)]);
    const r = rig(1, { writers: m.writers });
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"]);
    await r.trace.idle();
    const [row] = r.lines();
    expect(row!.id).toMatch(/^fb:trace:/);
    expect(row!.text).toBe("Upma changed the login page · Done\n• The button now works");
    expect(JSON.parse(row!.card!)).toMatchObject(CARD);
    expect(m.asks).toHaveLength(1);
  });

  it("invalid then valid on the retry posts the card after exactly two model calls", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const m = model(["{broken", JSON.stringify(CARD)]);
    const r = rig(1, { writers: m.writers });
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"]);
    await r.trace.idle();
    expect(m.asks).toHaveLength(2);
    expect(JSON.parse(r.lines()[0]!.card!)).toMatchObject(CARD);
  });

  it("invalid twice falls back to the prose line, posted once", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const m = model(["nope", "nope"]);
    const r = rig(1, { writers: m.writers });
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"]);
    await r.trace.idle();
    expect(r.lines().map((p) => [p.text, p.card])).toEqual([["Upma changed the login page for Sibhi", null]]);
  });

  it("a second changing turn grows the same card line in place", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const second = { ...CARD, points: ["The button now works", "The page is wider"] };
    const m = model([JSON.stringify(CARD), JSON.stringify(second)]);
    const r = rig(1, { writers: m.writers });
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"]);
    await r.trace.idle();
    r.turn(s.id, "t2", ["Edit LoginPage.css"]);
    await r.trace.idle();
    const rows = r.lines();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]!.card!).points).toHaveLength(2);
    expect(rows[0]!.text).toContain("The page is wider");
  });

  it("flag off asks the model for prose, exactly as before", async () => {
    process.env.SQUEAK_ROOM_CARDS = "off";
    const m = model([JSON.stringify(CARD)]);
    const r = rig(1, { writers: m.writers });
    const s = r.chat("Upma");
    r.turn(s.id, "t1", ["Edit LoginPage.tsx"]);
    await r.trace.idle();
    expect(m.asks).toHaveLength(1);
    expect(m.asks[0]!.card).toBeUndefined();
    expect(r.lines().map((p) => p.text)).toEqual(["Upma changed the login page for Sibhi"]);
  });
});
