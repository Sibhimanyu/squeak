import { describe, expect, it } from "vitest";

import { Room } from "./room.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";

// The Streams row under a Duck's tab is "the Streams the Duck is in now": open_stream joins stay until left, merged or
// archived; a join that only came from the chat's place ends when the chat moves on; the chat's own Stream is first,
// then the most recently joined.

function rig() {
  const store = new NativeStore(":memory:");
  const project = store.createProject({ name: "app", rootPath: "/p", defaultBranch: "main" });
  const stream = (name: string) =>
    store.createWorkspace({ projectId: project.id, name, path: `/w/${name}`, branch: `sibhimanyu/${name}` });
  const chat = (workspaceId: string | null = null) => {
    const w = workspaceId ? store.getWorkspace(workspaceId) : null;
    return store.createSession({
      cwd: w?.path ?? "/p",
      agent: "claude",
      model: "m",
      permissionMode: "default",
      workspaceId,
      ...(w ? { branch: w.branch } : {}),
    });
  };
  const room = new Room({ store });
  const names = (duckId: string) => room.streamsOf(duckId).map((s) => s.branch.replace("sibhimanyu/", ""));
  // joined_at is a millisecond clock; tests set it so order does not depend on speed.
  const joinedAt = (duckId: string, ws: string, at: string) =>
    rawDbForTests(store)
      .prepare("UPDATE duck_streams SET joined_at=? WHERE duck_id=? AND workspace_id=?")
      .run(at, duckId, ws);
  return { store, project, stream, chat, room, names, joinedAt };
}

describe("a Duck's Streams are the ones it is in now", () => {
  it("Roti's shape: four open_stream Streams, chat in Main, all four listed, newest join first", () => {
    const r = rig();
    const chat = r.chat();
    const roti = r.store.createDuck({ projectId: r.project.id, name: "Roti", currentSessionId: chat.id });
    const list = ["teacher-access-server", "ui-building-blocks", "money-modules", "cleanup-permissions-whatsapp-docs"];
    list.forEach((n, i) => {
      const ws = r.stream(n);
      r.store.joinDuckStream(roti.id, ws.id); // open_stream
      r.joinedAt(roti.id, ws.id, `2026-12-03T08:27:0${i}.000Z`);
    });
    expect(r.names(roti.id)).toEqual([...list].reverse());
  });

  it("the Stream the Duck's chat is in comes first, then the most recent join", () => {
    const r = rig();
    const [a, b, c] = ["a", "b", "c"].map(r.stream);
    const chat = r.chat(a!.id);
    const d = r.store.createDuck({ projectId: r.project.id, name: "Pip", currentSessionId: chat.id });
    r.store.joinDuckStream(d.id, b!.id);
    r.store.joinDuckStream(d.id, c!.id);
    r.joinedAt(d.id, a!.id, "2026-12-03T08:00:00.000Z");
    r.joinedAt(d.id, b!.id, "2026-12-03T08:01:00.000Z");
    r.joinedAt(d.id, c!.id, "2026-12-03T08:02:00.000Z");
    expect(r.names(d.id)).toEqual(["a", "c", "b"]);
  });

  it("archiving a Stream removes it from every Duck in it", () => {
    const r = rig();
    const [a, b] = ["a", "b"].map(r.stream);
    const d = r.store.createDuck({ projectId: r.project.id, name: "Pip" });
    r.store.joinDuckStream(d.id, a!.id);
    r.store.joinDuckStream(d.id, b!.id);
    r.store.setWorkspaceState(a!.id, "archived");
    expect(r.names(d.id)).toEqual(["b"]);
    expect(r.store.ducksInStream(a!.id)).toEqual([]); // the row is gone, not just hidden
    r.store.setWorkspaceState(a!.id, "ready");
    expect(r.names(d.id)).toEqual(["b"]); // and it does not come back with the folder
  });

  it("a Stream joined only because the chat moved there ends when the chat's place moves on", () => {
    const r = rig();
    const [a, b] = ["a", "b"].map(r.stream);
    const chat = r.chat();
    const d = r.store.createDuck({ projectId: r.project.id, name: "Pip", currentSessionId: chat.id });
    r.store.moveSessionPlace(chat.id, { cwd: a!.path, workspaceId: a!.id, branch: a!.branch });
    expect(r.names(d.id)).toEqual(["a"]);
    r.store.moveSessionPlace(chat.id, { cwd: b!.path, workspaceId: b!.id, branch: b!.branch });
    expect(r.names(d.id)).toEqual(["b"]);
    r.store.moveSessionPlace(chat.id, { cwd: "/p", workspaceId: null, branch: null });
    expect(r.names(d.id)).toEqual([]); // back in Main: the Pond chip
  });

  it("a Stream the Duck opened (open_stream) stays when its chat moves, and a later open makes a place join its own", () => {
    const r = rig();
    const [a, b, c] = ["a", "b", "c"].map(r.stream);
    const chat = r.chat();
    const d = r.store.createDuck({ projectId: r.project.id, name: "Pip", currentSessionId: chat.id });
    r.store.joinDuckStream(d.id, a!.id); // open_stream
    r.store.moveSessionPlace(chat.id, { cwd: b!.path, workspaceId: b!.id, branch: b!.branch });
    r.store.joinDuckStream(d.id, c!.id);
    r.store.moveSessionPlace(chat.id, { cwd: c!.path, workspaceId: c!.id, branch: c!.branch });
    expect(new Set(r.names(d.id))).toEqual(new Set(["a", "c"])); // b was place-only and went when the chat moved on
    r.store.joinDuckStream(d.id, b!.id); // a later open_stream of a Stream makes it the Duck's own
    r.store.moveSessionPlace(chat.id, { cwd: "/p", workspaceId: null, branch: null });
    expect(new Set(r.names(d.id))).toEqual(new Set(["a", "b", "c"])); // all three were opened by the Duck
  });

  it("leaving a place-joined Stream does not touch another Duck's open_stream row for it", () => {
    const r = rig();
    const a = r.stream("a");
    const chat = r.chat();
    const one = r.store.createDuck({ projectId: r.project.id, name: "One", currentSessionId: chat.id });
    const two = r.store.createDuck({ projectId: r.project.id, name: "Two" });
    r.store.joinDuckStream(two.id, a.id);
    r.store.moveSessionPlace(chat.id, { cwd: a.path, workspaceId: a.id, branch: a.branch });
    r.store.moveSessionPlace(chat.id, { cwd: "/p", workspaceId: null, branch: null });
    expect(r.names(one.id)).toEqual([]);
    expect(r.names(two.id)).toEqual(["a"]);
  });

  it("rows from before the column read as the Duck's own (never dropped on a guess)", () => {
    const r = rig();
    const a = r.stream("a");
    const chat = r.chat();
    const d = r.store.createDuck({ projectId: r.project.id, name: "Pip", currentSessionId: chat.id });
    rawDbForTests(r.store)
      .prepare("INSERT INTO duck_streams (duck_id, workspace_id, joined_at) VALUES (?,?,?)")
      .run(d.id, a.id, "2026-12-03T08:00:00.000Z");
    r.store.moveSessionPlace(chat.id, { cwd: "/p", workspaceId: null, branch: null });
    expect(r.names(d.id)).toEqual(["a"]);
  });
});
