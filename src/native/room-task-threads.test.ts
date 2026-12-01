/* eslint-disable @typescript-eslint/no-explicit-any -- tool replies are read loosely in tests */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { handleMcpMessage } from "./agent-tools.js";
import { SessionHost } from "./host.js";
import { NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import { TimelineLog } from "./timeline-log.js";
import type { SessionRow } from "./types.js";
import { WorkspaceManager } from "./workspaces.js";
import { readRoomTaskDoc, taskDocOf } from "../shared/room-documents.js";

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  delete process.env.SQUEAK_ROOM_POST_THREADS;
  while (open.length) await open.pop()!();
});

/** A pond with one Duck holding a Task made from a Room message. */
async function rig(flagOn: boolean) {
  if (flagOn) process.env.SQUEAK_ROOM_POST_THREADS = "on";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-threads-"));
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
  const job = srv.jobs.fromMessage(project.id, card.id);
  await srv.jobs.routed(job.id);
  const tool = async (name: string, args: Record<string, unknown>) => {
    const res = await handleMcpMessage((srv as any).tools, s.id, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
    return (res as any).result as { content: { text: string }[]; isError?: boolean };
  };
  const pickUp = () => srv.jobs.act(project.id, job.id, { action: "go" });
  const mainLines = () => srv.room.page(project.id, {}).posts.filter((p) => p.author.kind === "agent");
  return { store, srv, project, s, duck, card, job, tool, pickUp, mainLines };
}

const reactionsOf = (r: Awaited<ReturnType<typeof rig>>, id: string) => r.store.postReactions([id]).get(id) ?? {};

describe("Task threads (19.2, flag roomPostThreads)", () => {
  it("posts a Task update as a reply in the card's thread, off the main Room, and counts it on the card", async () => {
    const r = await rig(true);
    await r.pickUp();
    const res = await r.tool("post_to_room", { kind: "needs", text: "Should the gap be 8 or 12 pixels?" });
    expect(res.isError).toBeFalsy();
    const reply = r.store.threadReplyStats(r.card.id).last!;
    expect(reply).toMatchObject({ threadOf: r.card.id, replyTo: r.card.id, kind: "needs", authorKind: "agent" });
    expect(r.mainLines()).toEqual([]);
    expect(r.srv.jobs.item(r.srv.jobs.get(r.job.id)!.job)).toMatchObject({
      replyCount: 1,
      lastReply: { by: expect.any(String), text: "Should the gap be 8 or 12 pixels?" },
    });
    await r.tool("post_to_room", { kind: "needs", text: "And should the padding match it?" });
    expect(r.srv.jobs.item(r.srv.jobs.get(r.job.id)!.job).replyCount).toBe(2);
    // The Members' document carries the count too, and reads back equal.
    const doc = taskDocOf(r.srv.jobs.item(r.srv.jobs.get(r.job.id)!.job))!;
    expect(doc.replyCount).toBe(2);
    expect(readRoomTaskDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });

  it("a reply in the thread is checked by RoomVoice like any Duck post", async () => {
    const r = await rig(true);
    await r.pickUp();
    const bad = await r.tool("post_to_room", {
      kind: "needs",
      text: "main moved to 831a4d9 with source-of-truth merged in; 1,859 tests pass. In CoordinatorController the rewrite replaced resetPresenceBubbleToLayoutDefault with noteSetupMoment.",
    });
    expect(bad.isError).toBe(true);
    expect(r.store.threadReplyStats(r.card.id).count).toBe(0);
  });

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
    const log = new TimelineLog(r.store.db);
    const at = new Date().toISOString();
    log.append(r.s.id, { type: "turn.started", turnId: "t1", promptMessageId: "m", text: r.job.text, at } as any);
    log.append(r.s.id, { type: "reply.done", turnId: "t1", messageId: "r1", text: "Spacing fixed.", at } as any);
    log.append(r.s.id, { type: "turn.ended", turnId: "t1", outcome: "done", at } as any);
    expect(r.srv.jobs.reconcileJob(r.project.id, r.srv.jobs.get(r.job.id)!.job).state).toBe("done");
    expect(reactionsOf(r, r.card.id)).toEqual({ "👀": [r.duck.id], "✅": [r.duck.id] });
    expect(r.mainLines()).toEqual([]);
  });

  it("an @mention of a Duck adds a 👀 from it on the mentioning post", async () => {
    const r = await rig(true);
    const post = r.srv.room.personPost(r.project.id, "@Upma are you around?");
    expect(reactionsOf(r, post.id)).toEqual({ "👀": [r.duck.id] });
  });

  it("flag off: the Duck's posts are main-Room lines exactly as before, with no reactions or reply count", async () => {
    const r = await rig(false);
    await r.pickUp();
    expect(reactionsOf(r, r.card.id)).toEqual({});
    await r.tool("post_to_room", { kind: "working", text: "Took it, starting on the spacing." });
    await r.tool("post_to_room", { kind: "needs", text: "Should the gap be 8 or 12 pixels?" });
    const rows = r.store.roomPosts(r.project.id, { limit: 50 }).filter((p) => p.authorKind === "agent");
    // (A solo pond drops status lines such as "working", threads or not.)
    expect(rows.map((p) => [p.kind, p.threadOf, p.replyTo])).toEqual([["needs", null, null]]);
    expect(r.mainLines().map((p) => p.kind)).toEqual(["needs"]);
    const item = r.srv.jobs.item(r.srv.jobs.get(r.job.id)!.job);
    expect(item.replyCount).toBeUndefined();
    expect(item.lastReply).toBeUndefined();
  });
});
