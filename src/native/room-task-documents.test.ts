import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { composeForTest } from "../test-support/compose.js";
import { readRoomTaskDoc, taskDocOf } from "../shared/room-documents.js";

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  delete process.env.SQUEAK_ROOM_POST_THREADS;
  while (open.length) await open.pop()!();
});

async function rig(flagOn: boolean) {
  process.env.SQUEAK_ROOM_POST_THREADS = flagOn ? "on" : "off";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-docs-"));
  const {
    store,
    host,
    room,
    tasks,
    server: srv,
  } = composeForTest({
    dir,
    heartbeatMs: 40,
    host: {
      // A pickup sends to the host: a quiet runner, so no real agent starts.
      runnerFactory: () =>
        ({
          canSteer: false,
          send: async () => {},
          steer: async () => false,
          interrupt: async () => {},
          setPermissionMode: async () => {},
          close: async () => {},
        }) as never,
    },
    workspaces: { workspacesRoot: path.join(dir, "ws") },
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
    title: "Layout builder",
  });
  store.duckForSession(s.id, project.id);
  const card = room.personPost(project.id, "fix the layout builder spacing");
  const task = tasks.fromMessage(project.id, card.id);
  await tasks.routed(task.id);
  await tasks.act(project.id, task.id, { action: "go" });
  const item = () => tasks.item(tasks.get(task.id)!.task);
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
