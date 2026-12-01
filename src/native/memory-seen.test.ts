import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { SessionHost } from "./host.js";
import { NativeServer } from "./server.js";
import { WorkspaceManager } from "./workspaces.js";
import { MemorySeen } from "./memory-seen.js";
import { PondNotebook } from "./pond-notebook.js";
import { NativeStore } from "./store.js";

/** `memory.unseen` (10.3): Duck entries since the person last opened Memory; their own entries never count. */

function rig() {
  const store = new NativeStore(":memory:");
  const project = store.createProject({ name: "app", rootPath: "/app", defaultBranch: "main", kind: "folder" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memory-seen-"));
  let t = 1000;
  const now = () => ++t;
  const notebook = new PondNotebook(store, now);
  const seen = new MemorySeen(dir, store, now);
  return { store, pid: project.id, notebook, seen, dir, now };
}

describe("memory.unseen", () => {
  it("rises on a Duck entry and clears on open", () => {
    const r = rig();
    expect(r.seen.unseen(r.pid)).toBe(0);
    r.notebook.add(r.pid, "Mind the cache.", "Upma");
    r.notebook.add(r.pid, "Run lint first.", "Pip");
    expect(r.seen.unseen(r.pid)).toBe(2);
    r.seen.markSeen(r.pid);
    expect(r.seen.unseen(r.pid)).toBe(0);
    r.notebook.add(r.pid, "A third lesson.", "Upma");
    expect(r.seen.unseen(r.pid)).toBe(1);
  });

  it("a person's own entry does not raise it", () => {
    const r = rig();
    r.notebook.addEntry(r.pid, "I prefer tabs.", { role: "owner" });
    expect(r.seen.unseen(r.pid)).toBe(0);
  });

  it("is per person and per Pond, and survives a restart", () => {
    const r = rig();
    const other = r.store.createProject({ name: "b", rootPath: "/b", defaultBranch: "main", kind: "folder" });
    r.notebook.add(r.pid, "One.", "Pip");
    r.notebook.add(other.id, "Two.", "Pip");
    r.seen.markSeen(r.pid, "alice");
    expect(r.seen.unseen(r.pid, "alice")).toBe(0);
    expect(r.seen.unseen(r.pid, "bob")).toBe(1);
    expect(r.seen.unseen(other.id, "alice")).toBe(1);
    expect(new MemorySeen(r.dir, r.store, r.now).unseen(r.pid, "alice")).toBe(0);
    expect(r.seen.all("bob")).toEqual({ [r.pid]: 1, [other.id]: 1 });
  });

  it("reads a damaged file as never opened", () => {
    const r = rig();
    fs.writeFileSync(path.join(r.dir, "memory-seen.json"), "{nope");
    r.notebook.add(r.pid, "One.", "Pip");
    expect(r.seen.unseen(r.pid)).toBe(1);
  });
});

describe("the unseen routes", () => {
  it("count Duck entries per Pond and clear when Memory is opened", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memory-seen-srv-"));
    const store = new NativeStore(":memory:");
    const host = new SessionHost({ store } as never);
    const tokenPath = path.join(dir, "hook-token");
    const notebook = new PondNotebook(store);
    const srv = new NativeServer({
      host,
      store,
      notebook,
      workspaces: new WorkspaceManager({ store, workspacesRoot: path.join(dir, "ws") }),
      tokenPath,
      supportDir: dir,
      port: 0,
      heartbeatMs: 40,
    });
    const port = await srv.start();
    try {
      const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
      const token = fs.readFileSync(tokenPath, "utf8").trim();
      const headers = { "x-squeak-token": token, "content-type": "application/json" };
      const root = `http://127.0.0.1:${port}/native`;
      const call = async (method: string, url: string) => {
        const res = await fetch(url, { method, headers, body: method === "POST" ? "{}" : null });
        return { status: res.status, body: (await res.json()) as { memoryUnseen?: Record<string, number> } };
      };
      expect((await fetch(`${root}/memory-unseen`)).status).toBe(401);
      expect((await call("GET", `${root}/memory-unseen`)).body.memoryUnseen).toEqual({ [project.id]: 0 });
      notebook.add(project.id, "Mind the cache.", "Upma");
      expect((await call("GET", `${root}/memory-unseen`)).body.memoryUnseen).toEqual({ [project.id]: 1 });
      // Reading the list is not opening it; the Mac says so with the seen call.
      await call("GET", `${root}/projects/${project.id}/memory`);
      expect((await call("GET", `${root}/memory-unseen`)).body.memoryUnseen).toEqual({ [project.id]: 1 });
      expect((await call("POST", `${root}/projects/${project.id}/memory/seen`)).status).toBe(200);
      expect((await call("GET", `${root}/memory-unseen`)).body.memoryUnseen).toEqual({ [project.id]: 0 });
      expect((await call("POST", `${root}/projects/nope/memory/seen`)).status).toBe(404);
    } finally {
      await srv.stop();
      await host.stop();
    }
  });
});
