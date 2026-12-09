// Room v3 over HTTP: a keyed card decision is done once, `POST /native/requests/:id` stamps the card, and `GET .../room/away`
// answers from the read marker. Temp store and dirs, an ephemeral port on loopback, a stub host (never the live ones).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { composeForTest } from "../test-support/compose.js";
import type { NativeStore } from "./store.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads whatever shape the route sent
type Json = any;

const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const f of open.splice(0)) await f();
});

async function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "card-routes-"));
  const sent: string[] = [];
  const tokenPath = path.join(dir, "hook-token");
  const {
    store,
    host,
    room,
    tasks,
    server: srv,
  } = composeForTest({
    dir,
    tokenPath,
    heartbeatMs: 40,
    workspaces: { squeakRoot: path.join(dir, "ws") },
    room: { ownerName: () => "Sam" },
    tasks: {
      send: async (_id, text) => void sent.push(text),
      newThread: async (_p, _t, title) =>
        store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title }),
      settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
      call: async () => '{"task":false,"title":"","text":"","carries":[]}',
    },
  });
  tasks.attach(room as never);
  const port = await srv.start();
  open.push(async () => {
    await srv.stop();
    await host.stop();
  });
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { "x-squeak-token": token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Json };
  };
  const responded: string[] = [];
  (host as unknown as { respond: (id: string) => null }).respond = (id) => {
    responded.push(id);
    store.resolveRequest(id, { decision: "allow" });
    return null;
  };
  const chat = store.createSession({
    cwd: dir,
    agent: "claude",
    model: "m",
    permissionMode: "default",
    title: "Layout",
  });
  const t = tasks.fromMessage(project.id, room.personPost(project.id, "fix the layout builder spacing").id);
  await tasks.act(project.id, t.id, { action: "go" });
  return {
    store,
    host,
    room,
    tasks,
    project,
    call,
    responded,
    sent,
    chat,
    taskId: t.id,
    base: `/native/projects/${project.id}/room`,
  };
}

const question = (store: NativeStore, sessionId: string) =>
  store.createRequest(sessionId, "question", {
    input: {
      questions: [{ question: "Wait for #214?", options: [{ label: "Wait for #214" }, { label: "Ship now" }] }],
    },
  });

describe("a keyed card decision", () => {
  it("answer with one key is done once: the request is answered once and stamped once", async () => {
    const h = await rig();
    const task = h.tasks.get(h.taskId)!.task;
    const q = question(h.store, task.handedTo!.sessionId);
    const url = `${h.base}/tasks/${encodeURIComponent(h.taskId)}`;
    const body = { action: "answer", requestId: q.id, choice: "Ship now", key: "card-key-0001" };
    const first = await h.call("POST", url, body);
    const retry = await h.call("POST", url, body);
    expect(first.status).toBe(200);
    expect(retry.status).toBe(200);
    expect(h.responded).toEqual([q.id]);
    expect(h.tasks.get(h.taskId)!.task.decisions).toHaveLength(1);
    expect(first.body.task.decisions).toHaveLength(1);
  });

  it("a bad body is a 400 and a Task of another pond a 404", async () => {
    const h = await rig();
    const url = `${h.base}/tasks/${encodeURIComponent(h.taskId)}`;
    expect((await h.call("POST", url, { action: "answer", requestId: "r", choice: "x", bogus: 1 })).status).toBe(400);
    expect((await h.call("POST", url, { action: "changes" })).status).toBe(400);
    const other = h.store.createProject({
      name: "two",
      rootPath: fs.mkdtempSync(path.join(os.tmpdir(), "card-routes-two-")),
      defaultBranch: "main",
      kind: "folder",
    });
    const away = await h.call("POST", `/native/projects/${other.id}/room/tasks/${encodeURIComponent(h.taskId)}`, {
      action: "retry",
    });
    expect(away.status).toBe(404);
  });
});
