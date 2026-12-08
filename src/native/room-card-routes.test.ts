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

describe("an answer given in the chat", () => {
  it("POST /native/requests/:id stamps the Task's card as the Owner", async () => {
    const h = await rig();
    const q = question(h.store, h.tasks.get(h.taskId)!.task.handedTo!.sessionId);
    const res = await h.call("POST", `/native/requests/${q.id}`, {
      decision: "allow",
      answers: { "Wait for #214?": "Wait for #214" },
    });
    expect(res.status).toBe(200);
    expect(h.tasks.get(h.taskId)!.task.decisions).toEqual([
      expect.objectContaining({ kind: "answer", choice: "Wait for #214", by: { id: "owner", name: "Sam" } }),
    ]);
    const page = await h.call("GET", h.base);
    const card = page.body.tasks.find((t: { id: string }) => t.id === h.taskId).card;
    expect(card.moment).toMatchObject({ kind: "question", answered: { choice: "Wait for #214" } });
  });
});

describe("GET .../room/away", () => {
  it("is empty with no read marker or nothing new, and lists what needs the person and what was said after the marker", async () => {
    const h = await rig();
    expect((await h.call("GET", `${h.base}/away`)).body.items).toEqual([]);
    const first = h.room.personPost(h.project.id, "morning");
    expect((await h.call("PUT", `${h.base}/read`, { readUpTo: first.seq })).status).toBe(200);
    expect((await h.call("GET", `${h.base}/away`)).body.items.map((i: { kind: string }) => i.kind)).toEqual([]);
    const sessionId = h.tasks.get(h.taskId)!.task.handedTo!.sessionId;
    const request = h.store.createRequest(sessionId, "tool", { toolName: "Bash", input: { command: "swift test" } });
    // The request reaches WorkState the way it does for real: as the host's event (WorkState is where a Need lives).
    h.host.emit("event", { type: "request", sessionId, request } as never);
    const bad = await h.call("GET", `${h.base}/away?since=soon`);
    expect(bad.status).toBe(400);
    const away = await h.call("GET", `${h.base}/away?since=0`);
    expect(away.status).toBe(200);
    expect(away.body.items[0]).toMatchObject({ kind: "needs-you", cardId: h.taskId });
    expect(away.body.items[0].text).toMatch(/needs your OK to .* · /);
  });
});

describe("GET .../room: settled cards of any age follow the posts' window", () => {
  it("a 3-day-old settled card is served with the page that holds its time, not with a newer page", async () => {
    const h = await rig();
    const day = 86_400_000;
    const now = Date.now();
    const live = h.tasks.get(h.taskId)!.task;
    const old = {
      ...live,
      id: "task:old",
      messageId: "ot:old",
      state: "done",
      createdAt: now - 3 * day,
      updatedAt: now - 3 * day,
    };
    h.store.saveRoomTask({
      id: old.id,
      projectId: h.project.id,
      messageId: old.messageId,
      data: JSON.stringify(old),
      updatedAt: old.updatedAt,
    });
    const add = (text: string, at: number) =>
      h.store.addRoomPost({
        projectId: h.project.id,
        authorKind: "person",
        authorId: "owner",
        authorName: "Sam",
        sessionId: null,
        kind: "message",
        level: "room",
        text,
        toSessionId: null,
        at,
      });
    add("four days ago", now - 4 * day);
    add("two days ago", now - 2 * day);
    const ids = (page: Json) => page.tasks.map((t: { id: string }) => t.id);
    expect(ids((await h.call("GET", h.base)).body)).toContain("task:old");
    // The newest page only (one post, older ones exist): the 3-day-old card waits for the older page.
    const newest = (await h.call("GET", `${h.base}?limit=1`)).body;
    expect(ids(newest)).toEqual([h.taskId]);
    // The page before it holds the card's time.
    const before = (await h.call("GET", `${h.base}?before=${newest.posts[0].seq}`)).body;
    expect(ids(before)).toContain("task:old");
  });
});
