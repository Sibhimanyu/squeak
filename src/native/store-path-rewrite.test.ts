import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { SetUpCopies } from "./set-up-copies.js";
import { NativeStore } from "./store.js";
import { PATH_COLUMNS } from "./store-path-rewrite.js";
import { rawDbForTests } from "./store-test-support.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("stored paths", () => {
  it("every column of native.db that is named like a path is either rewritten on a folder move or known not to hold one", () => {
    const db = rawDbForTests(new NativeStore(":memory:"));
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
      .map((t) => t.name)
      .filter((t) => !t.startsWith("search_fts") && t !== "sqlite_sequence");
    const looksLikeAPath = /(^|_)(path|cwd|root|dir|folder|workspace_key|canvases)(_|$)/;
    // Columns with a path-ish name that hold something else (a repository-relative path, a key, a count).
    const notAbsolute = new Set([
      "turn_files.files", // FileChange paths are relative to the repository
      "pond_board.data", // Board scopes are repository-relative
    ]);
    const unaccounted: string[] = [];
    for (const table of tables) {
      for (const col of db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]) {
        const key = `${table}.${col.name}`;
        const covered = PATH_COLUMNS.some((c) => c.table === table && c.column === col.name);
        if (looksLikeAPath.test(col.name) && !covered && !notAbsolute.has(key)) unaccounted.push(key);
      }
    }
    // A new column that stores a folder path goes into PATH_COLUMNS (store-path-rewrite.ts), or here with a reason.
    expect(unaccounted).toEqual([]);
  });

  it("a folder move rewrites the folder and what is under it, never a longer name that merely starts with it", () => {
    const store = new NativeStore(":memory:");
    const a = store.createProject({ name: "a", rootPath: "/h/squeak/repos/a", defaultBranch: "main" });
    const b = store.createProject({ name: "b", rootPath: "/h/squeak/repos/a-two", defaultBranch: "main" });
    store.createSession({ cwd: "/h/squeak/repos/a/src", agent: "claude", model: "m", permissionMode: "default" });
    store.createSession({ cwd: "/h/squeak/repos/a-two", agent: "claude", model: "m", permissionMode: "default" });
    const counts = store.countPathRows({ from: "/h/squeak/repos/a", to: "/h/squeak/a/main" });
    expect(counts.filter((c) => c.rows > 0).map((c) => `${c.table}.${c.column}:${c.rows}`)).toEqual([
      "projects.root_path:1",
      "sessions.cwd:1",
    ]);
    store.rewritePaths([{ from: "/h/squeak/repos/a", to: "/h/squeak/a/main" }]);
    expect(store.getProject(a.id)!.rootPath).toBe("/h/squeak/a/main");
    expect(store.getProject(b.id)!.rootPath).toBe("/h/squeak/repos/a-two");
    expect(
      store
        .listSessions()
        .map((s) => s.cwd)
        .sort(),
    ).toEqual(["/h/squeak/a/main/src", "/h/squeak/repos/a-two"]);
  });

  it("counts characters, not UTF-16 units, so a path with an emoji still moves", () => {
    const store = new NativeStore(":memory:");
    const p = store.createProject({ name: "e", rootPath: "/h/squeak/repos/\u{1F986}", defaultBranch: "main" });
    store.rewritePaths([{ from: "/h/squeak/repos/\u{1F986}", to: "/h/squeak/duck/main" }]);
    expect(store.getProject(p.id)!.rootPath).toBe("/h/squeak/duck/main");
  });

  it("rewrites a whole Pond in one transaction: a clash rolls every row back", () => {
    const store = new NativeStore(":memory:");
    const a = store.createProject({ name: "a", rootPath: "/h/a", defaultBranch: "main" });
    store.createProject({ name: "b", rootPath: "/h/new", defaultBranch: "main" }); // root_path is UNIQUE
    store.createSession({ cwd: "/h/a/src", agent: "claude", model: "m", permissionMode: "default" });
    expect(() =>
      store.rewritePaths([
        { from: "/h/a/src", to: "/h/z/src" }, // would succeed alone
        { from: "/h/a", to: "/h/new" }, // clashes
      ]),
    ).toThrow(/UNIQUE/);
    expect(store.getProject(a.id)!.rootPath).toBe("/h/a");
    expect(store.listSessions()[0]!.cwd).toBe("/h/a/src");
  });
});

describe("set-up-copies.json follows a moved folder", () => {
  it("rewrites the folder and what is under it, keeps the rest, and says how many", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "set-up-copies-"));
    dirs.push(dir);
    const copies = new SetUpCopies(dir);
    copies.add("/h/squeak/workspaces/Alpha/wren");
    copies.add("/h/squeak/workspaces/Alpha/wren-2");
    copies.add("/h/elsewhere");
    expect(copies.rewritePrefix("/h/squeak/workspaces/Alpha/wren", "/h/squeak/alpha/streams/wren")).toBe(1);
    expect(copies.has("/h/squeak/alpha/streams/wren")).toBe(true);
    expect(copies.has("/h/squeak/workspaces/Alpha/wren")).toBe(false);
    expect(copies.has("/h/squeak/workspaces/Alpha/wren-2")).toBe(true);
    expect(copies.has("/h/elsewhere")).toBe(true);
    expect(copies.rewritePrefix("/h/nothing", "/h/else")).toBe(0);
  });
});
