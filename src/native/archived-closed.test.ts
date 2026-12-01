/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are read loosely in tests */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { SessionHost } from "./host.js";
import { NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!();
});

/** A store with one pond; the host is started by the test so the migration runs on its own start. */
function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "archived-closed-"));
  const root = path.join(dir, "root");
  fs.mkdirSync(root);
  const store = new NativeStore(":memory:");
  const host = new SessionHost({ store });
  const project = store.createProject({ name: "app", rootPath: root, defaultBranch: "main", kind: "folder" });
  const tokenPath = path.join(dir, "hook-token");
  const server = new NativeServer({
    host,
    store,
    workspaces: new WorkspaceManager({ store, workspacesRoot: path.join(dir, "ws") }),
    tokenPath,
    port: 0,
    routines: false,
  });
  let port = 0;
  open.push(async () => {
    await server.stop();
    await host.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const call = async (method: string, url: string, body?: unknown) => {
    port ||= await server.start();
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { "x-squeak-token": token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json()) as any };
  };
  const chat = (title: string) =>
    store.createSession({ cwd: root, agent: "claude", model: "m", permissionMode: "default", title });
  return { store, host, project, call, chat };
}

// The one-shot that turned archived chats into Closed Ducks at host start (archived-to-off-duty) shipped in 2.34.5 and
// was deleted in 06.9a (#492); its two tests went with it.
describe("archived chats and Closed Ducks", () => {
  it("a Duck's older chat stays in its history; a chat Delete Duck archived stays gone", async () => {
    const h = rig();
    const older = h.chat("older");
    const current = h.chat("current");
    const duck = h.store.duckForSession(older.id, h.project.id)!;
    h.store.attachSessionToDuck(duck.id, current.id);
    h.store.setArchivedAt(older.id, new Date().toISOString());

    const gone = h.chat("deleted");
    const goneDuck = h.store.duckForSession(gone.id, h.project.id)!;
    expect((await h.call("DELETE", `/native/ducks/${goneDuck.id}`)).status).toBe(200);

    h.host.start();
    expect(h.store.getSession(older.id)?.archivedAt).toBeTruthy();
    expect(h.store.getSession(gone.id)?.archivedAt).toBeTruthy();
    expect(h.store.duckBySession(gone.id)).toBeNull();
  });
});

describe("the archive routes are Closed", () => {
  it("POST archive closes the Duck without archiving; unarchive reopens it", async () => {
    const h = rig();
    const s = h.chat("Chat");
    const off = await h.call("POST", `/native/sessions/${s.id}/archive`, {});
    expect(off.json).toMatchObject({ ok: true, archived: false, open: false });
    expect(h.store.getSession(s.id)?.archivedAt).toBeNull();
    expect(h.store.duckOf(s.id).state).toBe("closed");
    const on = await h.call("POST", `/native/sessions/${s.id}/unarchive`, {});
    expect(on.json).toMatchObject({ open: true });
  });
});

describe("closing a tab leaves a question open (08.2)", () => {
  it("POST archive on a Duck waiting on a question keeps the question; only Stop stands it down", async () => {
    const h = rig();
    const s = h.chat("Asker");
    const q = h.store.createRequest(s.id, "question", {
      input: { questions: [{ question: "Which one?", options: [] }] },
    });
    h.store.setStatus(s.id, "awaiting_answer");
    const off = await h.call("POST", `/native/sessions/${s.id}/archive`, {});
    expect(off.json).toMatchObject({ ok: true, open: false });
    expect(h.store.duckOf(s.id).state).toBe("closed");
    expect(h.store.openRequests(s.id).map((r) => r.id)).toEqual([q.id]);
    expect(h.store.getSession(s.id)?.status).toBe("awaiting_answer");
  });
});
