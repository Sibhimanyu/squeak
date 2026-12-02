// 21.7a: a client `key` on the owner's Room post, a Task action and an Ask answer makes a retry a no-op.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseActionKey } from "./action-key.js";
import { HostError, SessionHost } from "./host.js";
import { NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads whatever shape the route sent
type Json = any;

const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const f of open.splice(0)) await f();
});

async function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "action-key-"));
  const store = new NativeStore(":memory:");
  const host = new SessionHost({ store } as unknown as ConstructorParameters<typeof SessionHost>[0]);
  const tokenPath = path.join(dir, "hook-token");
  const srv = new NativeServer({
    host,
    store,
    workspaces: new WorkspaceManager({ store, workspacesRoot: path.join(dir, "ws") }),
    tokenPath,
    port: 0,
    heartbeatMs: 40,
  });
  const port = await srv.start();
  open.push(async () => {
    await srv.stop();
    await host.stop();
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "action-key-pond-"));
  const project = store.createProject({ name: "app", rootPath: root, defaultBranch: "main", kind: "folder" });
  const other = store.createProject({
    name: "two",
    rootPath: fs.mkdtempSync(path.join(os.tmpdir(), "action-key-two-")),
    defaultBranch: "main",
    kind: "folder",
  });
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { "x-squeak-token": token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Json };
  };
  return { store, host, srv, project, other, call, base: `/native/projects/${project.id}/room` };
}

describe("parseActionKey", () => {
  it("takes none, or 8 to 64 plain characters", () => {
    expect(parseActionKey(undefined)).toBeUndefined();
    expect(parseActionKey("abcd1234")).toBe("abcd1234");
    for (const bad of ["short", "x".repeat(65), "has space1", "a/b/c/d/e/f", 12345678, null, ""]) {
      expect(() => parseActionKey(bad)).toThrow(/key must be/);
    }
  });
});

describe("a keyed Room post", () => {
  it("stored twice is one post, and the retry answers with the first", async () => {
    const h = await rig();
    const first = await h.call("POST", h.base, { text: "hello there", key: "post-key-0001" });
    const retry = await h.call("POST", h.base, { text: "hello there", key: "post-key-0001" });
    expect(first.status).toBe(201);
    expect(first.body.post.id).toBe("c-post-key-0001");
    expect(retry).toEqual(first);
    expect(h.store.roomPostById("c-post-key-0001")).toBeTruthy();
    const page = await h.call("GET", h.base);
    expect(page.body.posts.filter((p: { text: string }) => p.text === "hello there")).toHaveLength(1);
  });

  it("a key already used in another pond is refused, and a bad key is a 400", async () => {
    const h = await rig();
    await h.call("POST", h.base, { text: "one", key: "post-key-0002" });
    const clash = await h.call("POST", `/native/projects/${h.other.id}/room`, { text: "two", key: "post-key-0002" });
    expect(clash.status).toBe(400);
    expect((await h.call("POST", h.base, { text: "x", key: "no" })).status).toBe(400);
  });

  it("with no key it is today's behaviour: two posts", async () => {
    const h = await rig();
    const a = await h.call("POST", h.base, { text: "same" });
    const b = await h.call("POST", h.base, { text: "same" });
    expect(a.body.post.id).not.toBe(b.body.post.id);
  });
});

describe("a keyed Ask answer", () => {
  it("repeated is a 200 no-op with the same shape, not a 409; without a key it still is one", async () => {
    const h = await rig();
    let answered = 0;
    (h.host as unknown as { respond: () => null }).respond = () => {
      if (answered++) throw new HostError("no longer waiting", 409);
      return null;
    };
    const body = { decision: "allow", key: "ask-key-0001" };
    const first = await h.call("POST", "/native/requests/r1", body);
    const retry = await h.call("POST", "/native/requests/r1", body);
    expect(first).toEqual({ status: 200, body: { ok: true } });
    expect(retry).toEqual(first);
    expect(answered).toBe(1);
    expect((await h.call("POST", "/native/requests/r1", { decision: "allow" })).status).toBe(409);
    // The same key on another Ask is not that Ask's answer.
    expect((await h.call("POST", "/native/requests/r2", body)).status).toBe(409);
  });
});

describe("a keyed Task action", () => {
  it("drop twice with one key is a no-op; the same action with no key is still a 409", async () => {
    const h = await rig();
    const post = h.srv.room.personPost(h.project.id, "fix the layout builder spacing");
    const made = await h.call("POST", `${h.base}/tasks`, { messageId: post.id });
    const url = `${h.base}/tasks/${encodeURIComponent(made.body.task.id)}`;
    const first = await h.call("POST", url, { action: "drop", key: "task-key-0001" });
    const retry = await h.call("POST", url, { action: "drop", key: "task-key-0001" });
    expect(first.status).toBe(200);
    expect(first.body.task.state).toBe("dropped");
    expect(retry).toEqual(first);
    expect((await h.call("POST", url, { action: "drop" })).status).toBe(409);
    expect((await h.call("POST", url, { action: "drop", key: "bad" })).status).toBe(400);
  });
});
