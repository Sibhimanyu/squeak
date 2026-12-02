/* eslint-disable @typescript-eslint/no-explicit-any -- the host is stubbed in tests */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { SessionHost } from "./host.js";
import { NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";
import { readRoomTaskDoc, taskDocOf } from "../shared/room-documents.js";

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  delete process.env.SQUEAK_ROOM_POST_THREADS;
  while (open.length) await open.pop()!();
});

async function rig(flagOn: boolean) {
  process.env.SQUEAK_ROOM_POST_THREADS = flagOn ? "on" : "off";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-docs-"));
  const store = new NativeStore(":memory:");
  const host = new SessionHost({ store } as any);
  const srv = new NativeServer({
    host,
    store,
    workspaces: new WorkspaceManager({ store, workspacesRoot: path.join(dir, "ws") }),
    tokenPath: path.join(dir, "hook-token"),
    port: 0,
    heartbeatMs: 40,
  });
  await srv.start();
  open.push(async () => {
    await srv.stop();
    await host.stop();
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-docs-pond-"));
  const project = store.createProject({ name: "app", rootPath: root, defaultBranch: "main", kind: "folder" });
  store.saveProjectSettings({ ...store.getProjectSettings(project.id), askBeforeStarting: true });
  const s = store.createSession({
    cwd: root,
    agent: "claude",
    model: "m",
    permissionMode: "default",
    title: "Builder",
  });
  store.duckForSession(s.id, project.id);
  const card = srv.room.personPost(project.id, "fix the layout builder spacing");
  const task = srv.tasks.fromMessage(project.id, card.id);
  await srv.tasks.routed(task.id);
  await srv.tasks.act(project.id, task.id, { action: "go" });
  const item = () => srv.tasks.item(srv.tasks.get(task.id)!.task);
  const post = (kind: "plan" | "done", text: string, at: number, canvases?: unknown) =>
    store.addRoomPost({
      projectId: project.id,
      authorKind: "agent",
      authorId: s.id,
      authorName: "Upma",
      sessionId: s.id,
      kind,
      level: "room",
      text,
      toSessionId: null,
      at: Date.now() + at,
      ...(canvases ? { canvases: JSON.stringify(canvases) } : {}),
    });
  return { item, post };
}

describe("Task documents (19.12, flag roomPostThreads)", () => {
  it("lists the plan card and a Pad, newest first, and the Members' doc round-trips the list", async () => {
    const r = await rig(true);
    r.post("plan", "Spec: tighten the gap\nMore detail", 1000);
    r.post("done", "Done", 2000, [
      { id: "wire1", path: "/p/a.canvas", slug: "a", title: "Layout Pad", kind: "blank", artboards: 1 },
    ]);
    const item = r.item();
    expect(item.documents?.map((d) => [d.kind, d.id === "wire1" ? "wire1" : "plan", d.title])).toEqual([
      ["pad", "wire1", "Layout Pad"],
      ["plan", "plan", "Spec: tighten the gap"],
    ]);
    const doc = taskDocOf(item)!;
    expect(doc.documents).toEqual(item.documents);
    expect(readRoomTaskDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });

  it("a Pad touched twice is listed once, and a wrong entry in a Members' doc drops only itself", async () => {
    const r = await rig(true);
    const pad = { id: "w", path: "/p", slug: "a", title: "A", kind: "blank", artboards: 1 };
    r.post("done", "one", 1000, [pad]);
    r.post("done", "two", 2000, [pad]);
    expect(r.item().documents).toHaveLength(1);
    const doc = taskDocOf(r.item())!;
    const read = readRoomTaskDoc({
      ...doc,
      documents: [...doc.documents!, { kind: "bogus", id: "x", title: "t", updatedAt: 1 }],
    });
    expect(read?.documents).toEqual(doc.documents);
  });

  it("no documents: the key is absent; flag off: absent even with a plan", async () => {
    const on = await rig(true);
    expect("documents" in on.item()).toBe(false);
    expect("documents" in taskDocOf(on.item())!).toBe(false);
    process.env.SQUEAK_ROOM_POST_THREADS = "off";
    const off = await rig(false);
    off.post("plan", "Spec", 1000);
    expect("documents" in off.item()).toBe(false);
  });
});
