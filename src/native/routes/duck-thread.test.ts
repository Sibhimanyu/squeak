import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { composeForTest } from "../../test-support/compose.js";
import type { Runner, RunnerHooks, SessionRow } from "../types.js";

type Item = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (open.length) await open.pop()!();
});

/** The daemon's graph with a fake runner (it records what it is sent), listening on a free port, over a temp home. */
async function rig(mayMessageDuck?: (projectId: string) => true | string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "duck-thread-"));
  const tokenPath = path.join(dir, "hook-token");
  const sent: Array<{ text: string; steer?: boolean }> = [];
  const hooks = new Map<string, RunnerHooks>();
  const g = composeForTest({
    dir,
    tokenPath,
    workspaces: { workspacesRoot: path.join(dir, "ws") },
    host: {
      runnerFactory: (s: SessionRow, h: RunnerHooks): Runner => {
        hooks.set(s.id, h);
        return {
          canSteer: true,
          send: async (text: string) => {
            sent.push({ text });
            h.onStatus("working");
          },
          steer: async (text: string) => {
            sent.push({ text, steer: true });
            return true;
          },
          interrupt: async () => {},
          setPermissionMode: async () => {},
          close: async () => {},
        };
      },
    },
    ...(mayMessageDuck ? { mayMessageDuck } : {}),
  });
  const port = await g.server.start();
  open.push(async () => {
    await g.server.stop();
    await g.host.stop();
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duck-thread-pond-"));
  const project = g.store.createProject({ name: "Shop", rootPath: root, defaultBranch: "main", kind: "folder" });
  const other = g.store.createProject({
    name: "Other",
    rootPath: fs.mkdtempSync(path.join(os.tmpdir(), "duck-thread-other-")),
    defaultBranch: "main",
    kind: "folder",
  });
  const session = await g.host.create({
    cwd: root,
    agent: "claude",
    model: "m",
    permissionMode: "default",
    workspaceId: null,
    title: "Maple",
  });
  const duck = g.store.createDuck({ projectId: project.id, name: "Maple" });
  g.store.attachSessionToDuck(duck.id, session.id);
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: {
        "x-squeak-token": fs.readFileSync(tokenPath, "utf8").trim(),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json()) as Item };
  };
  const url = (id = project.id, sid = session.id) => `/native/projects/${id}/room/ducks/${sid}/thread`;
  return { ...g, port, project, other, session, duck, sent, hooks, call, url };
}

describe("GET and POST /native/projects/:id/room/ducks/:sessionId/thread", () => {
  it("is token-gated like its neighbours", async () => {
    const r = await rig();
    const res = await fetch(`http://127.0.0.1:${r.port}${r.url()}`);
    expect(res.status).toBeGreaterThanOrEqual(401);
    expect(res.status).toBeLessThanOrEqual(403);
  });

  it("answers 404 for a chat that is not in that Pond, and for no such Pond or chat", async () => {
    const r = await rig();
    expect((await r.call("GET", r.url(r.other.id))).status).toBe(404);
    expect((await r.call("POST", r.url(r.other.id), { text: "hi" })).status).toBe(404);
    expect((await r.call("GET", r.url("nope"))).status).toBe(404);
    expect((await r.call("GET", r.url(r.project.id, "nope"))).status).toBe(404);
    expect(r.sent).toEqual([]);
  });

  it("reads the Duck's thread: a send, its tools and reply, a Room mention once, and an approval open then answered", async () => {
    const r = await rig();
    const sent = await r.call("POST", r.url(), { text: "fix the login" });
    expect(sent.status).toBe(200);
    expect(sent.json).toMatchObject({ queued: false });
    const h = r.hooks.get(r.session.id)!;
    h.onMessage("agent", "item/agentMessage", { text: "On it." });
    // a Room mention reaches the Duck as a turn from the post
    const mention = r.room.personPost(r.project.id, "@Maple how is it going?");
    await new Promise((res) => setTimeout(res, 30));
    // an approval the Duck waits on
    void r.host.requestApproval(r.session.id, "tool", { toolName: "Bash", input: { command: "npm test" } });
    const request = r.store.openRequests(r.session.id)[0]!;

    const first = await r.call("GET", r.url());
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ sessionId: r.session.id, duckName: "Maple" });
    expect(first.json.chatStatus).toHaveProperty("activity");
    expect(first.json.latestSeq).toBeGreaterThan(0);
    const items = first.json.items as Array<Item>;
    const kinds = items.map((i) => i.kind);
    expect(kinds).toContain("person");
    expect(kinds).toContain("ask");
    expect(items.find((i) => i.kind === "person")).toMatchObject({ text: "fix the login", author: { kind: "person" } });
    // the mention is one `room` item with the post's own words, and no second person message for the same words
    const rooms = items.filter((i) => i.kind === "room");
    expect(rooms).toHaveLength(1);
    expect(rooms[0]).toMatchObject({ id: `room-${mention.id}`, text: "@Maple how is it going?" });
    expect(items.filter((i) => i.text?.includes("how is it going"))).toHaveLength(1);
    const ask = items.find((i) => i.kind === "ask")!;
    expect(ask.ask).toMatchObject({ requestId: request.id, kind: "approval", open: true });

    // answering through the existing path closes it in place; earlier ids are unchanged
    expect((await r.call("POST", `/native/requests/${request.id}`, { decision: "allow" })).status).toBe(200);
    const second = await r.call("GET", r.url());
    const again = second.json.items as Array<Item>;
    expect(again.map((i) => i.id).slice(0, items.length)).toEqual(items.map((i) => i.id));
    expect(again.find((i) => i.kind === "ask")!.ask).toMatchObject({ open: false, answer: "Allowed" });
  });

  it("POST sends the text to that Duck's chat and steers a working one, like the normal composer", async () => {
    const r = await rig();
    expect((await r.call("POST", r.url(), { text: "first" })).json).toEqual({ queued: false });
    expect((await r.call("POST", r.url(), { text: "second" })).json).toEqual({ queued: false });
    expect(r.sent).toEqual([
      { text: expect.stringContaining("first") },
      { text: expect.stringContaining("second"), steer: true },
    ]);
    expect((await r.call("POST", r.url(), { text: "  " })).status).toBe(400);
    expect((await r.call("POST", r.url(), { text: "x", extra: 1 })).status).toBe(400);
  });

  it("POST stamps the turn as a thread reply from that Duck, never a Task or outside send", async () => {
    const r = await rig();
    await r.call("POST", r.url(), { text: "Hi" });
    const turn = r.host
      .timelinePage(r.session.id, { turns: 10 })
      .events.find((e) => e.type === "turn.started") as unknown as Record<string, unknown>;
    expect(turn.origin).toEqual({ kind: "thread", duckId: r.duck.id });
  });

  it("formats a quote itself: a Markdown excerpt with its author, and the thread shows quote and own words apart", async () => {
    const r = await rig();
    const post = r.room.personPost(r.project.id, "Tests are red\non CI");
    const res = await r.call("POST", r.url(), { text: "why is that?", quotePostId: post.id, clientNonce: "n-1" });
    expect(res.status).toBe(200);
    expect(r.sent[0]!.text).toContain("> Tests are red on CI\n> — ");
    expect(r.sent[0]!.text.endsWith("\n\nwhy is that?")).toBe(true);
    const items = (await r.call("GET", r.url())).json.items as Array<Item>;
    const person = items.find((i) => i.kind === "person")!;
    expect(person.text).toBe("why is that?");
    expect(person.quote).toMatchObject({ postId: post.id, text: "Tests are red on CI" });
    expect((await r.call("POST", r.url(), { text: "x", quotePostId: "nope" })).status).toBe(404);
  });

  it("refuses what the Pond policy refuses, with its sentence, and sends nothing", async () => {
    const r = await rig(() => "Ducks answer in the Room here: say it there and the right one picks it up.");
    const res = await r.call("POST", r.url(), { text: "hello" });
    expect(res.status).toBe(403);
    expect(res.json.error ?? JSON.stringify(res.json)).toContain("Ducks answer in the Room here");
    expect(r.sent).toEqual([]);
  });
});
