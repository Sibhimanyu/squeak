import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { pondOf } from "./pond-of.js";
import { NativeStore } from "./store.js";

function fixture() {
  const store = new NativeStore(":memory:");
  const main = store.createProject({ name: "demo", rootPath: "/tmp/pond-of/demo", defaultBranch: "main", kind: "git" });
  const ws = store.createWorkspace({
    projectId: main.id,
    name: "a",
    path: "/tmp/pond-of/demo-streams/a",
    branch: "a",
  });
  return { store, main, ws };
}

/** Point a stream at a project id that no longer exists (the project row is gone, the stream row stays). */
function orphan(store: NativeStore, workspaceId: string): void {
  const db = (store as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): void } } }).db;
  db.prepare("PRAGMA foreign_keys=OFF").run();
  db.prepare("UPDATE workspaces SET project_id='gone' WHERE id=?").run(workspaceId);
}

describe("pondOf", () => {
  it("resolves a chat in a stream by the stream's project, before the folder", () => {
    const { store, main, ws } = fixture();
    const other = store.createProject({ name: "o", rootPath: "/tmp/pond-of/o", defaultBranch: "main", kind: "folder" });
    expect(pondOf(store, { workspaceId: ws.id, cwd: other.rootPath })?.id).toBe(main.id);
  });

  it("falls back to the exact folder for a chat with no stream", () => {
    const { store, main } = fixture();
    expect(pondOf(store, { workspaceId: null, cwd: main.rootPath })?.id).toBe(main.id);
    expect(pondOf(store, { workspaceId: null, cwd: "/tmp/pond-of/nowhere" })).toBeNull();
    expect(pondOf(store, { workspaceId: null, cwd: "/tmp/pond-of/demo/" })).toBeNull();
  });

  it("answers null for a stream whose project is gone, unless lenient", () => {
    const { store, main, ws } = fixture();
    orphan(store, ws.id);
    expect(pondOf(store, { workspaceId: ws.id, cwd: main.rootPath })).toBeNull();
    expect(pondOf(store, { workspaceId: ws.id, cwd: main.rootPath }, { lenient: true })?.id).toBe(main.id);
  });

  it("own: a chat in a stream has no own pond; a chat in the folder does", () => {
    const { store, main, ws } = fixture();
    expect(pondOf(store, { workspaceId: ws.id, cwd: main.rootPath }, { own: true })).toBeNull();
    expect(pondOf(store, { workspaceId: null, cwd: main.rootPath }, { own: true })?.id).toBe(main.id);
  });
});

describe("pondOf by realpath", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  function linked() {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pond-of-")));
    made.push(base);
    const real = path.join(base, "p");
    fs.mkdirSync(real);
    const link = path.join(base, "link");
    fs.symlinkSync(real, link);
    const store = new NativeStore(":memory:");
    const project = store.createProject({ name: "p", rootPath: real, defaultBranch: "main", kind: "folder" });
    return { base, real, link, store, project };
  }

  it("a chat behind a symlink with a trailing slash is in the project's Pond, whichever caller asks", () => {
    const { link, store, project } = linked();
    const s = { workspaceId: null, cwd: `${link}/` };
    expect(pondOf(store, s)?.id).toBe(project.id);
    expect(pondOf(store, s, { own: true })?.id).toBe(project.id);
    expect(pondOf(store, s, { lenient: true })?.id).toBe(project.id);
  });

  it("never matches by name", () => {
    const { base, store } = linked();
    const other = path.join(base, "p-copy");
    fs.mkdirSync(other);
    expect(pondOf(store, { workspaceId: null, cwd: other })).toBeNull();
    expect(pondOf(store, { workspaceId: null, cwd: other }, { lenient: true })).toBeNull();
  });
});
