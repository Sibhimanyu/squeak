import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Room } from "./room.js";
import { shouldNotify, type MentionNoticePort } from "./room-notified.js";
import { NativeStore } from "./store.js";

// 19.11: a mention notifies once across devices, the person's `notifiedUpTo` marker deciding (behind `roomPostThreads`).

const had = process.env.SQUEAK_ROOM_POST_THREADS;
beforeEach(() => void (process.env.SQUEAK_ROOM_POST_THREADS = "on"));
afterEach(() => {
  if (had === undefined) delete process.env.SQUEAK_ROOM_POST_THREADS;
  else process.env.SQUEAK_ROOM_POST_THREADS = had;
});

function rig(start: number | null, withPort = true) {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-notified-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const state = { marker: start, notified: [] as number[] };
  const port: MentionNoticePort = {
    notifiedUpTo: () => state.marker,
    advance: (_p, seq) => void (state.marker = Math.max(state.marker ?? 0, seq)),
    notify: (row) => void state.notified.push(row.seq),
  };
  const room = new Room({
    store,
    ownerName: () => "Sam",
    members: () => 2,
    ...(withPort ? { mentionNotice: port } : {}),
  });
  const say = (text: string) =>
    room.post({ projectId: project.id, author: { kind: "person", id: "u-asha", name: "Asha" }, kind: "message", text });
  return { room, state, say };
}
const settle = () => new Promise((r) => setTimeout(r, 5));

describe("shouldNotify", () => {
  it("notifies only past the marker", () => {
    expect(shouldNotify(1, null)).toBe(true);
    expect(shouldNotify(5, 5)).toBe(false);
    expect(shouldNotify(4, 5)).toBe(false);
    expect(shouldNotify(6, 5)).toBe(true);
  });
});

describe("the Room's mention notice", () => {
  it("skips a mention at or before the marker, notifies a later one and advances it", async () => {
    const { say, state } = rig(null);
    const first = say("hi @Sam look");
    await settle();
    expect(state.notified).toEqual([first.seq]);
    expect(state.marker).toBe(first.seq);
    state.marker = first.seq + 10;
    say("again @Sam");
    await settle();
    expect(state.notified).toEqual([first.seq]);
    const later = (() => {
      state.marker = 0;
      return say("third @Sam");
    })();
    await settle();
    expect(state.notified).toEqual([first.seq, later.seq]);
    expect(state.marker).toBe(later.seq);
  });

  it("ignores posts that do not mention the owner and the owner's own posts", async () => {
    const { say, state, room } = rig(null);
    say("hello team");
    room.post({
      projectId: say("x").projectId,
      author: { kind: "person", id: "owner", name: "Sam" },
      kind: "message",
      text: "@Sam me",
    });
    await settle();
    expect(state.notified).toEqual([]);
  });

  it("makes no notice without a port", async () => {
    const { say, state } = rig(null, false);
    say("hi @Sam");
    await settle();
    expect(state.notified).toEqual([]);
  });
});
