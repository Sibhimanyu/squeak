import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Room, RoomError } from "./room.js";
import { NativeStore } from "./store.js";

// 19.5: what the Mac needs from the daemon to draw replies and reactions: `threadOf` and `reactions` on the wire, a reply
// in any message's thread, and a reaction toggle. All behind `roomPostThreads`.

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-threads-wire-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sam", members: () => 1, deliver: async () => undefined });
  return { store, room, pid: project.id };
}

describe("threads and reactions on the wire (19.5)", () => {
  beforeEach(() => {
    process.env.SQUEAK_ROOM_POST_THREADS = "on";
  });
  afterEach(() => {
    delete process.env.SQUEAK_ROOM_POST_THREADS;
  });

  it("a reply carries threadOf (a reply to a reply stays in the root's thread)", () => {
    const r = rig();
    const parent = r.room.personPost(r.pid, "parent");
    const one = r.room.personPost(r.pid, "one", "room", undefined, undefined, undefined, parent.id);
    const two = r.room.personPost(r.pid, "two", "room", undefined, undefined, undefined, one.id);
    const wire = r.room.toPosts(r.pid, [parent, one, two]);
    expect(wire[0]!.threadOf).toBeUndefined();
    expect(wire[1]!.threadOf).toBe(parent.id);
    expect(wire[2]!.threadOf).toBe(parent.id);
  });

  it("a reply to a message that is not in this pond is refused", () => {
    const r = rig();
    expect(() => r.room.personPost(r.pid, "x", "room", undefined, undefined, undefined, "nope")).toThrow(RoomError);
  });

  it("a reaction toggles: on, then off; the wire carries it only while it is on", () => {
    const r = rig();
    const p = r.room.personPost(r.pid, "hello");
    const on = r.room.toggleReaction(p.id, "owner", "👍");
    expect(r.room.toPosts(r.pid, [on])[0]!.reactions).toEqual({ "👍": ["owner"] });
    const off = r.room.toggleReaction(p.id, "owner", "👍");
    expect(r.room.toPosts(r.pid, [off])[0]!.reactions).toBeUndefined();
  });

  it("refuses a word where an emoji belongs, and a deleted post", () => {
    const r = rig();
    const p = r.room.personPost(r.pid, "hello");
    expect(() => r.room.toggleReaction(p.id, "owner", "yes")).toThrow(RoomError);
    r.room.deletePost(p.id, { kind: "person", id: "owner" });
    expect(() => r.room.toggleReaction(p.id, "owner", "👍")).toThrow(RoomError);
  });

  it("a thread's posts are its first post and every reply, oldest first, and nothing else", () => {
    const r = rig();
    const parent = r.room.personPost(r.pid, "parent");
    r.room.personPost(r.pid, "elsewhere");
    const one = r.room.personPost(r.pid, "one", "room", undefined, undefined, undefined, parent.id);
    const two = r.room.personPost(r.pid, "two", "room", undefined, undefined, undefined, one.id);
    expect(r.store.roomThreadPosts(r.pid, parent.id).map((p) => p.id)).toEqual([parent.id, one.id, two.id]);
    expect(r.store.roomThreadPosts("other-pond", parent.id)).toEqual([]);
  });

  it("flag off: no threadOf, no reactions, no toggle, no thread reply", () => {
    const r = rig();
    const p = r.room.personPost(r.pid, "hello");
    r.store.setPostReaction(p.id, "owner", "👍", true, 1);
    process.env.SQUEAK_ROOM_POST_THREADS = "off";
    expect(r.room.toPosts(r.pid, [p])[0]!.reactions).toBeUndefined();
    expect(() => r.room.toggleReaction(p.id, "owner", "👍")).toThrow(RoomError);
    expect(() => r.room.personPost(r.pid, "x", "room", undefined, undefined, undefined, p.id)).toThrow(RoomError);
  });
});
