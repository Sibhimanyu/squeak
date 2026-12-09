import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Room, RoomError } from "./room.js";
import { NativeStore } from "./store.js";

// 19.4: edit and delete your own posts, behind `roomPostThreads`.

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-edit-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const delivered: Array<{ id: string; text: string }> = [];
  const room = new Room({
    store,
    ownerName: () => "Sam",
    members: () => 1,
    deliver: async (id, text) => void delivered.push({ id, text }),
  });
  const duck = (name: string) => {
    const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: name });
    const d = store.createDuck({ projectId: project.id, name });
    store.attachSessionToDuck(d.id, s.id);
    return { s, d: store.duckRow(d.id)! };
  };
  return { store, room, pid: project.id, duck, delivered };
}

describe("edit and delete your own posts", () => {
  beforeEach(() => {
    process.env.SQUEAK_ROOM_POST_THREADS = "on";
  });
  afterEach(() => {
    delete process.env.SQUEAK_ROOM_POST_THREADS;
  });

  it("the author edits: text changes, editedAt is set and served", () => {
    const r = rig();
    const p = r.room.personPost(r.pid, "hello");
    const e = r.room.editPost(p.id, { kind: "person", id: "owner" }, "hello there");
    expect(e.text).toBe("hello there");
    expect(e.editedAt).not.toBeNull();
    const served = r.room.toPosts(r.pid, [e])[0]!;
    expect(served.editedAt).toBe(e.editedAt);
    expect(served.text).toBe("hello there");
  });

  it("delete blanks the text, sets deletedAt, keeps the row and its replies' parent; no edit after", () => {
    const r = rig();
    const p = r.room.personPost(r.pid, "oops");
    const d = r.room.deletePost(p.id, { kind: "person", id: "owner" });
    expect(d.deletedAt).not.toBeNull();
    const served = r.room.toPosts(r.pid, [d])[0]!;
    expect(served.text).toBe("");
    expect(served.deletedAt).toBe(d.deletedAt);
    expect(r.store.roomPostById(p.id)).not.toBeNull();
    expect(() => r.room.editPost(p.id, { kind: "person", id: "owner" }, "back")).toThrow(RoomError);
  });

  it("the Owner may delete another person's or a Duck's post; a Member may not", () => {
    const r = rig();
    const pip = r.duck("Pip");
    const post = r.room.agentPost(pip.s, { kind: "message", text: "I looked at the signup page." })!;
    expect(() => r.room.deletePost(post.id, { kind: "person", id: "m-asha" })).toThrow(RoomError);
    expect(r.room.deletePost(post.id, { kind: "person", id: "owner" }).deletedAt).not.toBeNull();
  });

  it("an edit that @mentions Duck X wakes X once; an edit without a mention delivers nothing", () => {
    const r = rig();
    r.duck("Pip");
    const sage = r.duck("Sage");
    const p = r.room.personPost(r.pid, "thoughts on the build?");
    expect(r.delivered).toHaveLength(0);
    r.room.editPost(p.id, { kind: "person", id: "owner" }, "thoughts on the build, @Sage?");
    expect(r.delivered.map((d) => d.id)).toEqual([sage.s.id]);
    r.room.editPost(p.id, { kind: "person", id: "owner" }, "never mind the build");
    expect(r.delivered).toHaveLength(1);
  });
});
