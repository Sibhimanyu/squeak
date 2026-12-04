import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { SessionHost } from "./host.js";
import { NOTEBOOK_MAX_CHARS, NOTEBOOK_MAX_ENTRIES, NotebookError, PondNotebook } from "./pond-notebook.js";
import { NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import { MIGRATIONS } from "./store-schema.js";
import { WorkspaceManager } from "./workspaces.js";
import { rawDbForTests } from "./store-test-support.js";

/** Memory entries (10.1): who wrote what, the pinned rule at the caps, per-entry writes, the migration and the routes. */

function rig() {
  const store = new NativeStore(":memory:");
  const project = store.createProject({ name: "app", rootPath: "/app", defaultBranch: "main", kind: "folder" });
  let t = 1000;
  const notebook = new PondNotebook(store, () => ++t);
  return { store, pid: project.id, notebook };
}

const owner = { role: "owner" } as const;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

describe("Memory entries", () => {
  it("a Duck's entry carries who and the Task; a person's is pinned", () => {
    const r = rig();
    r.notebook.add(r.pid, "Mind the cache.", "Upma", "Zoom setup");
    const mine = r.notebook.addEntry(r.pid, "I prefer tabs.", owner);
    const [duck] = r.notebook.memory(r.pid).entries;
    expect(duck).toMatchObject({ by: { kind: "duck", name: "Upma", taskTitle: "Zoom setup" }, pinned: false });
    expect(mine).toMatchObject({ by: { kind: "person", name: "" }, pinned: true });
    expect(mine.createdAt).toBe(mine.lastUsedAt);
  });

  it("overflow drops only Duck entries, least recently used first; a person's entry survives", () => {
    const r = rig();
    const mine = r.notebook.addEntry(r.pid, "mine, oldest of all", owner);
    for (let i = 0; i < NOTEBOOK_MAX_ENTRIES + 5; i++) r.notebook.add(r.pid, `lesson ${i}`, "Pip");
    const texts = r.notebook.memory(r.pid).entries.map((e) => e.text);
    expect(texts).toHaveLength(NOTEBOOK_MAX_ENTRIES);
    expect(texts).toContain(mine.text);
    expect(texts).not.toContain("lesson 0");
    expect(texts).toContain(`lesson ${NOTEBOOK_MAX_ENTRIES + 4}`);
  });

  it("keeps every person's entry past the character cap too, dropping Duck entries instead", () => {
    const r = rig();
    for (let i = 0; i < 10; i++) r.notebook.addEntry(r.pid, `${i} ${"p".repeat(280)}`, owner);
    for (let i = 0; i < 20; i++) r.notebook.add(r.pid, `${i} ${"d".repeat(280)}`, "Pip");
    const entries = r.notebook.memory(r.pid).entries;
    expect(entries.filter((e) => e.by.kind === "person")).toHaveLength(10);
    expect(entries.reduce((n, e) => n + e.text.length, 0)).toBeLessThanOrEqual(NOTEBOOK_MAX_CHARS);
  });

  it("refuses a person's add that the people's entries alone would push past the caps", () => {
    const r = rig();
    for (let i = 0; i < NOTEBOOK_MAX_ENTRIES; i++) r.notebook.addEntry(r.pid, `mine ${i}`, owner);
    expect(() => r.notebook.addEntry(r.pid, "one too many", owner)).toThrow(/at most/);
    expect(r.notebook.memory(r.pid).entries).toHaveLength(NOTEBOOK_MAX_ENTRIES);
  });

  it("edits in place: the edit makes it the person's, pinned, times kept; the same text twice is refused", () => {
    const r = rig();
    r.notebook.add(r.pid, "old text", "Pip", "Fix it");
    r.notebook.add(r.pid, "other", "Pip");
    const [first] = r.notebook.memory(r.pid).entries;
    const edited = r.notebook.editEntry(r.pid, first!.id, "  new\ntext ", owner);
    expect(edited).toMatchObject({
      id: first!.id,
      text: "new text",
      by: { kind: "person", name: "" },
      pinned: true,
      createdAt: first!.createdAt,
      lastUsedAt: first!.lastUsedAt,
    });
    expect(() => r.notebook.editEntry(r.pid, first!.id, "other", owner)).toThrow(/already/);
    expect(() => r.notebook.editEntry(r.pid, first!.id, "  ", owner)).toThrow(NotebookError);
    expect(() => r.notebook.editEntry(r.pid, "nb_nope", "x", owner)).toThrow(/no such entry/);
    // Saving the same text changes nothing, not even the author.
    const duck = r.notebook.memory(r.pid).entries[1]!;
    expect(r.notebook.editEntry(r.pid, duck.id, "other", owner).by.kind).toBe("duck");
  });

  it("deletes any entry, and only inside its own pond", () => {
    const r = rig();
    const other = r.store.createProject({ name: "b", rootPath: "/b", defaultBranch: "main", kind: "folder" });
    r.notebook.add(r.pid, "duck's", "Pip");
    const [e] = r.notebook.memory(r.pid).entries;
    expect(() => r.notebook.deleteEntry(other.id, e!.id, owner)).toThrow(/no such entry/);
    r.notebook.deleteEntry(r.pid, e!.id, owner);
    expect(r.notebook.memory(r.pid).entries).toEqual([]);
  });

  it("a Member or Viewer cannot add, edit or delete", () => {
    const r = rig();
    r.notebook.add(r.pid, "keep", "Pip");
    const [e] = r.notebook.memory(r.pid).entries;
    for (const role of ["member", "viewer"] as const) {
      const refused = expect.objectContaining({ status: 403, message: "Only the Owner can do that." });
      expect(() => r.notebook.addEntry(r.pid, "x", { role })).toThrow(refused);
      expect(() => r.notebook.editEntry(r.pid, e!.id, "x", { role })).toThrow(refused);
      expect(() => r.notebook.deleteEntry(r.pid, e!.id, { role })).toThrow(refused);
    }
    expect(r.notebook.memory(r.pid).entries.map((x) => x.text)).toEqual(["keep"]);
  });

  it("the old whole-text save round-trips: a Duck's stays a Duck's, a person's stays pinned, new lines are the person's", () => {
    const r = rig();
    r.notebook.add(r.pid, "duck lesson", "Pip", "Fix it");
    r.notebook.addEntry(r.pid, "my rule", owner);
    const before = r.notebook.memory(r.pid).entries;
    const texts = r.notebook.view(r.pid).entries.map((e) => e.text);
    r.notebook.replace(r.pid, [...texts, "typed in the box"]);
    const after = r.notebook.memory(r.pid).entries;
    expect(after.slice(0, 2)).toEqual(before);
    expect(after[0]).toMatchObject({ by: { kind: "duck", name: "Pip", taskTitle: "Fix it" }, pinned: false });
    expect(after[1]).toMatchObject({ by: { kind: "person" }, pinned: true });
    expect(after[2]).toMatchObject({ text: "typed in the box", by: { kind: "person" }, pinned: true });
    // The old view still says who as one string.
    expect(r.notebook.view(r.pid).entries.map((e) => e.by)).toEqual(["Pip", "owner", "owner"]);
  });
});

describe("migration to Memory entries", () => {
  it("turns old lessons into Duck entries of unknown author, keeps the Owner's as pinned, backs up first, runs once", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memory-mig-"));
    const file = path.join(dir, "native.db");
    const old = new NativeStore(file);
    const p = old.createProject({ name: "a", rootPath: "/a", defaultBranch: "main", kind: "folder" });
    rawDbForTests(old).exec(
      "ALTER TABLE pond_notebook DROP COLUMN by_kind; ALTER TABLE pond_notebook DROP COLUMN by_name; ALTER TABLE pond_notebook DROP COLUMN task_title; ALTER TABLE pond_notebook DROP COLUMN pinned;",
    );
    const ins = rawDbForTests(old).prepare(
      "INSERT INTO pond_notebook (id, project_id, text, by, created_at, last_used_at) VALUES (?,?,?,?,?,?)",
    );
    ins.run("nb_1", p.id, "from Pip", "Pip", 1, 5);
    ins.run("nb_2", p.id, "from the Owner", "owner", 2, 6);
    ins.run("nb_3", p.id, "migrated", "earlier ducks", 3, 7);
    ins.run("nb_4", p.id, "no author", null, 4, 8);
    rawDbForTests(old).exec("DELETE FROM host_migrations WHERE name='backup-before-memory-entries'");
    rawDbForTests(old).pragma(`user_version = ${MIGRATIONS.length - 6}`);
    old.close();
    for (let pass = 0; pass < 2; pass++) {
      const store = new NativeStore(file);
      expect(rawDbForTests(store).pragma("user_version", { simple: true })).toBe(MIGRATIONS.length);
      const rows = store.notebookEntries(p.id);
      expect(rows.map((e) => [e.text, e.by.kind, e.by.name, e.pinned])).toEqual([
        ["from Pip", "duck", "", false],
        ["from the Owner", "person", "", true],
        ["migrated", "duck", "", false],
        ["no author", "duck", "", false],
      ]);
      expect(rows.map((e) => [e.createdAt, e.lastUsedAt])).toEqual([
        [1, 5],
        [2, 6],
        [3, 7],
        [4, 8],
      ]);
      store.close();
    }
    expect(fs.existsSync(`${file}.backup-before-memory-entries`)).toBe(true);
  });

  it("a fresh database records both backups as not needed", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memory-mig-bk-"));
    const fresh = new NativeStore(path.join(dir, "native.db"));
    expect(fresh.migrationDone("backup-before-idempotency-keys")).toBe(true);
    expect(fresh.migrationDone("backup-before-memory-entries")).toBe(true);
    fresh.close();
  });
});

describe("the Memory routes", () => {
  it("lists, adds, edits and deletes per entry; the old whole-text routes still round-trip", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memory-srv-"));
    const store = new NativeStore(":memory:");
    const host = new SessionHost({ store } as never);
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
    try {
      const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
      const base = `http://127.0.0.1:${port}/native/projects/${project.id}`;
      const token = fs.readFileSync(tokenPath, "utf8").trim();
      const headers = { "x-squeak-token": token, "content-type": "application/json" };
      const call = async (method: string, url: string, body?: unknown) => {
        const res = await fetch(url, { method, headers, body: body === undefined ? null : JSON.stringify(body) });
        return { status: res.status, body: (await res.json()) as Json };
      };
      expect((await fetch(`${base}/memory`)).status).toBe(401);
      expect((await call("GET", `${base}/memory`)).body).toMatchObject({
        entries: [],
        maxEntries: NOTEBOOK_MAX_ENTRIES,
      });
      const added = await call("POST", `${base}/memory`, { text: "run the tests first" });
      expect(added.status).toBe(201);
      expect(added.body.entry).toMatchObject({ by: { kind: "person" }, pinned: true });
      expect((await call("POST", `${base}/memory`, { text: "run the tests first" })).status).toBe(409);
      expect((await call("POST", `${base}/memory`, { text: "  " })).status).toBe(400);
      const id = added.body.entry.id as string;
      const patched = await call("PATCH", `${base}/memory/${id}`, { text: "run the full tests first" });
      expect(patched.body.entry.text).toBe("run the full tests first");
      expect((await call("PATCH", `${base}/memory/nb_nope`, { text: "x" })).status).toBe(404);
      // The old routes see the same entries; saving the same lines plus one keeps the entry.
      const old = await call("GET", `${base}/notebook`);
      expect(old.body.entries.map((e: { id: string; by: string }) => [e.id, e.by])).toEqual([[id, "owner"]]);
      const put = await call("PUT", `${base}/notebook`, { entries: ["run the full tests first", "typed"] });
      expect(put.status).toBe(200);
      const list = (await call("GET", `${base}/memory`)).body.entries as Array<{ id: string; text: string }>;
      expect(list.map((e) => e.text)).toEqual(["run the full tests first", "typed"]);
      expect(list[0]!.id).toBe(id);
      expect((await call("DELETE", `${base}/memory/${id}`)).body).toEqual({ ok: true });
      expect((await call("DELETE", `${base}/memory/${id}`)).status).toBe(404);
      expect((await call("GET", `${base.replace(project.id, "nope")}/memory`)).status).toBe(404);
    } finally {
      await srv.stop();
      await host.stop();
    }
  });
});
