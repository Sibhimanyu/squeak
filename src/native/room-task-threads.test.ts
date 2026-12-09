/* eslint-disable @typescript-eslint/no-explicit-any -- tool replies are read loosely in tests */
import { reconcile } from "./work-test-support.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { handleMcpMessage } from "./agent-tools.js";
import type { SessionRow } from "./types.js";
import { composeForTest } from "../test-support/compose.js";

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  delete process.env.SQUEAK_ROOM_POST_THREADS;
  while (open.length) await open.pop()!();
});

/** A pond with one Duck holding a Task made from a Room message. */
async function rig(flagOn: boolean) {
  process.env.SQUEAK_ROOM_POST_THREADS = flagOn ? "on" : "off";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-threads-"));
  const srv = composeForTest({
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
    workspaces: { squeakRoot: path.join(dir, "ws") },
  });
  const { store, host } = srv;
  await srv.server.start();
  open.push(async () => {
    await srv.server.stop();
    await host.stop();
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-threads-pond-"));
  const project = store.createProject({ name: "app", rootPath: root, defaultBranch: "main", kind: "folder" });
  store.saveProjectSettings({ ...store.getProjectSettings(project.id), askBeforeStarting: true });
  const s: SessionRow = store.createSession({
    cwd: root,
    agent: "claude",
    model: "m",
    permissionMode: "default",
    title: "Layout builder",
  });
  const duck = store.duckForSession(s.id, project.id)!;
  store.updateDuck(duck.id, { name: "Upma" });
  const card = srv.room.personPost(project.id, "fix the layout builder spacing");
  const task = srv.tasks.fromMessage(project.id, card.id);
  await srv.tasks.routed(task.id);
  const tool = async (name: string, args: Record<string, unknown>) => {
    const res = await handleMcpMessage(srv.tools, s.id, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
    return (res as any).result as { content: { text: string }[]; isError?: boolean };
  };
  const pickUp = () => srv.tasks.act(project.id, task.id, { action: "go" });
  const mainLines = () => srv.room.page(project.id, {}).posts.filter((p) => p.author.kind === "agent");
  return { store, srv, project, s, duck, card, task, tool, pickUp, mainLines };
}

const reactionsOf = (r: Awaited<ReturnType<typeof rig>>, id: string) => r.store.postReactions([id]).get(id) ?? {};

describe("Task threads (19.2, flag roomPostThreads)", () => {
  it("picking up a Task adds a 👀 from the Duck and posts no took-it line; ✅ lands when it is done", async () => {
    const r = await rig(true);
    await r.pickUp();
    expect(reactionsOf(r, r.card.id)).toEqual({ "👀": [r.duck.id] });
    const res = await r.tool("post_to_room", { kind: "working", text: "Took it, starting on the spacing." });
    expect(res.isError).toBeFalsy();
    expect(r.store.threadReplyStats(r.card.id).count).toBe(0);
    expect(r.store.roomPosts(r.project.id, { limit: 50 }).filter((p) => p.kind === "working")).toEqual([]);
    expect(r.mainLines()).toEqual([]);
  });

  it("✅ lands on the card when the Task is done, with no finished line", async () => {
    const r = await rig(true);
    await r.pickUp();
    const log = r.store.timelineLog();
    const at = new Date().toISOString();
    log.append(r.s.id, { type: "turn.started", turnId: "t1", promptMessageId: "m", text: r.task.text, at } as any);
    log.append(r.s.id, { type: "reply.done", turnId: "t1", messageId: "r1", text: "Spacing fixed.", at } as any);
    log.append(r.s.id, { type: "turn.ended", turnId: "t1", outcome: "done", at } as any);
    expect(reconcile(r.srv.tasks, r.srv.store, r.srv.tasks.get(r.task.id)!.task).state).toBe("done");
    expect(reactionsOf(r, r.card.id)).toEqual({ "👀": [r.duck.id], "✅": [r.duck.id] });
    expect(r.mainLines()).toEqual([]);
  });
});
