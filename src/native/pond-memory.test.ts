import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { composeForTest } from "../test-support/compose.js";
import { NOTEBOOK_MAX_ENTRIES, NotebookError, PondNotebook } from "./pond-notebook.js";
import { NativeStore } from "./store.js";
import {} from "./store-schema.js";
import {} from "./store-test-support.js";
import { MemorySeen } from "./memory-seen.js";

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
});

describe("the Memory routes", () => {
  it("lists, adds, edits and deletes per entry; the old whole-text routes still round-trip", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memory-srv-"));
    const tokenPath = path.join(dir, "hook-token");
    const {
      store,
      host,
      server: srv,
    } = composeForTest({
      dir,
      tokenPath,
      heartbeatMs: 40,
      workspaces: { squeakRoot: path.join(dir, "ws") },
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

/** The topic and isNew a Memory entry carries (Memory redesign): filed on write, moved by the Owner, new since last seen. */

function topicRig() {
  const store = new NativeStore(":memory:");
  const project = store.createProject({ name: "app", rootPath: "/app", defaultBranch: "main", kind: "folder" });
  let t = 1000;
  const now = () => ++t;
  const notebook = new PondNotebook(store, now);
  return { store, pid: project.id, notebook, now };
}

const topicOwner = { role: "owner" } as const;

describe("Memory topics", () => {
  it("files a Duck's and the Owner's entry when written, and answers the topics in order with their labels", () => {
    const r = topicRig();
    r.notebook.add(r.pid, "Never commit from a sparse clone of the Pages repo.", "Kiwi");
    r.notebook.addEntry(r.pid, "Prefers short neutral words in the UI.", topicOwner);
    const view = r.notebook.memory(r.pid);
    expect(view.entries.map((e) => e.topic)).toEqual(["watch", "preferences"]);
    expect(view.topics).toEqual([
      { id: "run", label: "How to run it" },
      { id: "preferences", label: "Your preferences" },
      { id: "watch", label: "Watch out for" },
      { id: "people", label: "People and access" },
      { id: "other", label: "Other" },
    ]);
  });

  it("refuses a Member moving an entry", () => {
    const r = topicRig();
    r.notebook.add(r.pid, "Mind the cache.", "Pip");
    const [e] = r.notebook.memory(r.pid).entries;
    expect(() => r.notebook.editEntry(r.pid, e!.id, undefined, { role: "member" }, "run")).toThrow(/Owner/);
  });
});

describe("Memory isNew", () => {
  it("marks Duck entries newer than the seen marker, never the Owner's own, and is absent when not tracked", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memory-isnew-"));
    const r = topicRig();
    let clock = 5000;
    const seen = new MemorySeen(dir, r.store, () => clock);
    r.notebook.add(r.pid, "Old duck lesson, always kept.", "Pip");
    expect(r.notebook.memory(r.pid, seen.seenAt(r.pid)).entries[0]!.isNew).toBe(true);
    seen.markSeen(r.pid);
    clock = 9000;
    r.store.addNotebookEntry(r.pid, "Fresh duck lesson.", { kind: "duck", name: "Kiwi" }, 9500);
    r.notebook.addEntry(r.pid, "Mine.", topicOwner);
    const view = r.notebook.memory(r.pid, seen.seenAt(r.pid));
    expect(view.entries.map((e) => [e.text, e.isNew])).toEqual([
      ["Old duck lesson, always kept.", false],
      ["Fresh duck lesson.", true],
      ["Mine.", false],
    ]);
    expect(r.notebook.memory(r.pid).entries[0]).not.toHaveProperty("isNew");
  });
});

/** `memory.unseen` (10.3): Duck entries since the person last opened Memory; their own entries never count. */

function seenRig() {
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
    const r = seenRig();
    expect(r.seen.unseen(r.pid)).toBe(0);
    r.notebook.add(r.pid, "Mind the cache.", "Upma");
    r.notebook.add(r.pid, "Run lint first.", "Pip");
    expect(r.seen.unseen(r.pid)).toBe(2);
    r.seen.markSeen(r.pid);
    expect(r.seen.unseen(r.pid)).toBe(0);
    r.notebook.add(r.pid, "A third lesson.", "Upma");
    expect(r.seen.unseen(r.pid)).toBe(1);
  });

  it("is per person and per Pond, and survives a restart", () => {
    const r = seenRig();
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
});
