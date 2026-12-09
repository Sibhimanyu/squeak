import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { postStreamRef } from "./post-stream-ref.js";
import { Room, toRoomPost } from "./room.js";
import { NativeStore } from "./store.js";
import type { SessionRow } from "./types.js";

function rig(kind: "git" | "folder" = "git") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-done-stream-"));
  const store = new NativeStore(":memory:");
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind });
  const ws = store.createWorkspace({
    projectId: project.id,
    name: "feat",
    path: path.join(dir, "ws", "feat"),
    branch: "sq/feat",
  });
  const chat = (workspaceId: string | null): SessionRow =>
    store.createSession({
      cwd: workspaceId ? ws.path : dir,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "Pip",
      workspaceId,
    });
  return { dir, store, project, ws, chat };
}

describe("postStreamRef", () => {
  it("is the chat's Stream with its branch and the pull request already known", () => {
    const r = rig();
    const s = r.chat(r.ws.id);
    expect(postStreamRef(r.store, s, () => null)).toEqual({ streamId: r.ws.id, branch: "sq/feat" });
    expect(postStreamRef(r.store, s, (folder) => (folder === r.ws.path ? { number: 42 } : null))).toEqual({
      streamId: r.ws.id,
      branch: "sq/feat",
      pr: 42,
    });
  });
});

describe("a Duck's Room-level done post records its Stream", () => {
  it("stores streamId, branch and pr on the post and serves them on the wire", () => {
    const r = rig();
    const s = r.chat(r.ws.id);
    const room = new Room({
      store: r.store,
      streamOf: (session) => postStreamRef(r.store, session, () => ({ number: 7 })),
    });
    const row = room.agentPost(s, { kind: "done", text: "Shipped" })!;
    const wire = toRoomPost(row);
    expect(wire).toMatchObject({ kind: "done", streamId: r.ws.id, branch: "sq/feat", pr: 7 });
    // It is stored: read back from the database, not from the returned row.
    const stored = r.store.roomPostById(row.id)!;
    expect(toRoomPost(stored)).toMatchObject({ streamId: r.ws.id, branch: "sq/feat", pr: 7 });
  });

  it("leaves pr off when the branch has none, and records Main for a chat in Main", () => {
    const r = rig();
    const room = new Room({ store: r.store, streamOf: (session) => postStreamRef(r.store, session, () => null) });
    const inStream = toRoomPost(room.agentPost(r.chat(r.ws.id), { kind: "done", text: "a" })!);
    expect(inStream.streamId).toBe(r.ws.id);
    expect(inStream).not.toHaveProperty("pr");
    const main = toRoomPost(room.agentPost(r.chat(null), { kind: "done", text: "b" })!);
    expect([main.streamId, main.branch]).toEqual(["main", "main"]);
  });
});
