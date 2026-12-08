import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { composeForTest } from "../test-support/compose.js";
import { checkPostContext, postContextLine, readPostContext } from "./post-context.js";
import { PondBoard } from "./pond-board.js";
import { Room, RoomError, toRoomPost } from "./room.js";
import { briefingOf } from "./room-task-briefing.js";
import { RoomTasks, type RoomTask } from "./room-tasks.js";
import { NativeStore } from "./store.js";

const FILES = ["macos/Room/Badge.swift", "macos/Room/RoomView.swift"];

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "post-context-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sam" });
  const files = { list: async () => FILES, cached: () => FILES };
  const board = new PondBoard({ store, room, workingTaskId: () => null, files });
  const tasks = new RoomTasks({
    store,
    room,
    send: async () => undefined,
    newThread: async (_p, _t, title) =>
      store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title }),
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
    board,
    files,
  });
  const cleo = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: "Cleo" });
  const duck = store.createDuck({ projectId: project.id, name: "Cleo" });
  store.attachSessionToDuck(duck.id, cleo.id);
  store.setStatus(cleo.id, "working");
  board.setScope(cleo, "Badge work", ["macos/Room/Badge.swift"]);
  const settled = async (t: RoomTask): Promise<RoomTask> => {
    await tasks.routed(t.id);
    return tasks.get(t.id)!.task;
  };
  return { store, room, tasks, pid: project.id, duck, settled, board };
}

const OPEN = { kind: "artifact", path: "macos/Room/Badge.swift", title: "Badge" } as const;

describe("a Room post's context (what the person had open in the Stage)", () => {
  it("checks the shape: a kind, a path, an optional title, nothing else", () => {
    expect(checkPostContext(undefined)).toBeNull();
    expect(checkPostContext({ kind: "file", path: " /a/b.ts ", title: " B \n file " })).toEqual({
      kind: "file",
      path: "/a/b.ts",
      title: "B file",
    });
    for (const bad of [
      "x",
      [],
      { kind: "memory", path: "/a" },
      { kind: "artifact" },
      { kind: "artifact", path: "  " },
      { kind: "artifact", path: "/a", extra: 1 },
      { kind: "diff", path: "/a", title: 3 },
    ]) {
      expect(() => checkPostContext(bad)).toThrow();
    }
    expect(readPostContext("not json")).toBeNull();
    expect(postContextLine(null)).toBeNull();
  });

  it("rides on a person's post and comes back on the wire; a post without one has none", () => {
    const r = rig();
    const withContext = toRoomPost(
      r.room.personPost(r.pid, "make the title bigger", "room", undefined, undefined, undefined, undefined, OPEN),
    );
    expect(withContext.context).toEqual(OPEN);
    expect(toRoomPost(r.room.personPost(r.pid, "plain")).context).toBeUndefined();
  });

  it("is refused when malformed, and a Duck's post takes none", () => {
    const r = rig();
    expect(() =>
      r.room.personPost(r.pid, "hi", "room", undefined, undefined, undefined, undefined, {
        kind: "memory",
        path: "/a",
      }),
    ).toThrow(RoomError);
    expect(() =>
      r.room.post({
        projectId: r.pid,
        author: { kind: "agent", name: "Cleo" },
        kind: "message",
        text: "hi",
        context: OPEN,
      }),
    ).toThrow(/Only a person/);
  });

  it("reaches the router and the Duck that takes the Task", async () => {
    const withOpen = rig();
    const post = withOpen.room.personPost(
      withOpen.pid,
      "the title is too small",
      "room",
      undefined,
      undefined,
      undefined,
      undefined,
      OPEN,
    );
    const t = await withOpen.settled(withOpen.tasks.fromMessage(withOpen.pid, post.id));
    // The open artifact's path names the area, so the Duck working there takes it.
    expect(t.routing).toMatchObject({ kind: "duck", name: "Cleo" });
    const deps = { store: withOpen.store, now: () => Date.now() };
    const row = withOpen.store.duckRow(withOpen.duck.id)!;
    expect(briefingOf(deps, withOpen.pid, t, row)).toContain(
      "The person had this artifact open when they wrote this: Badge (macos/Room/Badge.swift)",
    );

    // The same words with nothing open route nowhere in particular and carry no such line.
    const bare = rig();
    const plain = bare.room.personPost(bare.pid, "the title is too small");
    const none = await bare.settled(bare.tasks.fromMessage(bare.pid, plain.id));
    expect(none.routing).toMatchObject({ kind: "hatch" });
    expect(
      briefingOf({ store: bare.store, now: () => Date.now() }, bare.pid, none, bare.store.duckRow(bare.duck.id)!),
    ).not.toContain("had this");
  });
});

describe("POST /native/projects/:id/room with a context", () => {
  const open: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (open.length) await open.pop()!();
  });

  it("stores it, serves it on the page, and refuses a malformed one", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "post-context-srv-"));
    const tokenPath = path.join(dir, "hook-token");
    const { store, host, server } = composeForTest({
      dir,
      tokenPath,
      heartbeatMs: 40,
      workspaces: { squeakRoot: path.join(dir, "ws") },
    });
    const port = await server.start();
    open.push(async () => {
      await server.stop();
      await host.stop();
    });
    const pid = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" }).id;
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const call = (method: string, url: string, body?: unknown) =>
      fetch(`http://127.0.0.1:${port}${url}`, {
        method,
        headers: { "x-squeak-token": token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const url = `/native/projects/${pid}/room`;
    const res = await call("POST", url, { text: "bigger title", context: OPEN });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { post: { context: unknown } }).post.context).toEqual(OPEN);
    const page = (await (await call("GET", url)).json()) as { posts: Array<{ context?: unknown }> };
    expect(page.posts[0]!.context).toEqual(OPEN);
    expect((await call("POST", url, { text: "x", context: { kind: "memory", path: "/a" } })).status).toBe(400);
    expect((await call("POST", url, { text: "x", context: { kind: "file", path: "/a", more: 1 } })).status).toBe(400);
  });
});
