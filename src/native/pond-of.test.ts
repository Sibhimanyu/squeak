import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { pondOf } from "./pond-of.js";
import { NativeStore } from "./store.js";

function setup() {
  const store = new NativeStore(":memory:");
  const main = store.createProject({ name: "Main", rootPath: "/tmp/pond-of/main", defaultBranch: "main" });
  const folder = store.createProject({
    name: "Plain",
    rootPath: "/tmp/pond-of/plain",
    defaultBranch: "main",
    kind: "folder",
  });
  const ws = store.createWorkspace({
    projectId: main.id,
    name: "duck-1",
    path: "/tmp/pond-of/ws/duck-1",
    branch: "duck-1",
  });
  const chat = (cwd: string, workspaceId: string | null = null) =>
    store.createSession({
      cwd,
      agent: "claude",
      model: "sonnet",
      permissionMode: "default",
      title: "Chat",
      workspaceId,
    });
  return { store, main, folder, ws, chat };
}

describe("pondOf", () => {
  it("asks the stream first, even when the chat's folder is another pond's", () => {
    const { store, main, folder, ws, chat } = setup();
    const s = chat(folder.rootPath, ws.id);
    expect(pondOf(store, s)?.id).toBe(main.id);
    expect(pondOf(store, s, { lenient: true })?.id).toBe(main.id);
  });

  it("falls back to the folder for a chat with no stream (Main)", () => {
    const { store, main, chat } = setup();
    expect(pondOf(store, chat(main.rootPath))?.id).toBe(main.id);
  });

  it("own: only a chat in a pond's own folder; a stream chat has none", () => {
    const { store, main, ws, chat } = setup();
    expect(pondOf(store, chat(main.rootPath), { own: true })?.id).toBe(main.id);
    expect(pondOf(store, chat(main.rootPath, ws.id), { own: true })).toBeNull();
  });

  it("returns null for a folder no pond owns", () => {
    const { store, chat } = setup();
    expect(pondOf(store, chat("/tmp/pond-of/elsewhere"))).toBeNull();
  });

  it("a stream whose project is gone: strict answers null, lenient falls back to the folder", () => {
    const { store, main, chat } = setup();
    const orphan = store.createProject({ name: "Gone", rootPath: "/tmp/pond-of/gone", defaultBranch: "main" });
    const ws = store.createWorkspace({ projectId: orphan.id, name: "d", path: "/tmp/pond-of/ws/d", branch: "d" });
    const s = chat(main.rootPath, ws.id);
    (store as unknown as { db: { prepare(sql: string): { run(...a: string[]): void } } }).db
      .prepare("DELETE FROM projects WHERE id=?")
      .run(orphan.id);
    expect(pondOf(store, s)).toBeNull();
    expect(pondOf(store, s, { lenient: true })?.id).toBe(main.id);
  });

  it("a workspace row that is missing falls back to the folder", () => {
    const { store, main, chat } = setup();
    const s = chat(main.rootPath, "no-such-workspace");
    expect(pondOf(store, s)?.id).toBe(main.id);
  });

  it("a trailing slash does not matter, strict or lenient", () => {
    const { store, main, chat } = setup();
    const s = chat(`${main.rootPath}/`);
    expect(pondOf(store, s, { lenient: true })?.id).toBe(main.id);
    expect(pondOf(store, s)?.id).toBe(main.id);
  });

  it("the strict, own and lenient callers agree on a plain Main chat", () => {
    const { store, main, chat } = setup();
    const s = chat(main.rootPath);
    const ids = [pondOf(store, s), pondOf(store, s, { own: true }), pondOf(store, s, { lenient: true })].map(
      (p) => p?.id,
    );
    expect(ids).toEqual([main.id, main.id, main.id]);
  });
});

describe("pondOf matches by realpath", () => {
  function linked() {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pond-of-")));
    const p = path.join(base, "p");
    fs.mkdirSync(p);
    const link = path.join(base, "link");
    fs.symlinkSync(p, link);
    const store = new NativeStore(":memory:");
    const project = store.createProject({ name: "P", rootPath: p, defaultBranch: "main", kind: "folder" });
    const s = store.createSession({
      cwd: `${link}/`,
      agent: "claude",
      model: "sonnet",
      permissionMode: "default",
      title: "Chat",
      workspaceId: null,
    });
    return { base, p, link, store, project, s };
  }

  it("a chat behind a symlink with a trailing slash joins the project's Pond, in every caller's mode", () => {
    const { base, store, project, s } = linked();
    try {
      expect(pondOf(store, s)?.id).toBe(project.id);
      expect(pondOf(store, s, { own: true })?.id).toBe(project.id);
      expect(pondOf(store, s, { lenient: true })?.id).toBe(project.id);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("a missing folder compares as the plain string", () => {
    const { store, chat, main } = setup();
    expect(pondOf(store, chat(`${main.rootPath}/`), { lenient: true })?.id).toBe(main.id);
    expect(pondOf(store, chat("/tmp/pond-of/nope"))).toBeNull();
  });

  it("duplicate rows resolve oldest first, never by name", () => {
    const { base, link, store, project, s } = linked();
    try {
      store.createProject({ name: "P", rootPath: link, defaultBranch: "main", kind: "folder" });
      expect(pondOf(store, s)?.id).toBe(project.id);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
