import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { TaskFolders, type TaskFolderState } from "./room-task-folder.js";

/** The Task folder sweep (19.16b): folders of Tasks done or dropped over 30 days ago go; everything else stays. */

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 2);
const ENV = process.env.SQUEAK_TASK_FOLDER;
beforeEach(() => {
  process.env.SQUEAK_TASK_FOLDER = "on";
});
afterEach(() => {
  if (ENV === undefined) delete process.env.SQUEAK_TASK_FOLDER;
  else process.env.SQUEAK_TASK_FOLDER = ENV;
});

const id = (n: number) => `task:00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const name = (n: number) => id(n).replace(":", "_");

function rig() {
  const support = fs.mkdtempSync(path.join(os.tmpdir(), "task-sweep-"));
  const root = path.join(support, "task-folders");
  fs.mkdirSync(root);
  const folders = new TaskFolders(support);
  const make = (n: number, ageDays = 0) => {
    const dir = path.join(root, name(n));
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "notes.md"), "x");
    const t = new Date(NOW - ageDays * DAY);
    fs.utimesSync(dir, t, t);
    return dir;
  };
  return { support, root, folders, make };
}

const tasks = (m: Record<string, TaskFolderState>) => (taskId: string) => m[taskId] ?? null;

describe("TaskFolders.sweep", () => {
  it("removes the folder of a Task done 31 days ago and keeps one done 29 days ago", () => {
    const { folders, make } = rig();
    const old = make(1);
    const fresh = make(2);
    const removed = folders.sweep(
      tasks({
        [id(1)]: { state: "done", updatedAt: NOW - 31 * DAY },
        [id(2)]: { state: "done", updatedAt: NOW - 29 * DAY },
      }),
      NOW,
    );
    expect(removed).toEqual([name(1)]);
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
  });

  it("keeps the folder of a waiting, working or blocked Task whatever its age", () => {
    const { folders, make } = rig();
    const kept = (["waiting", "working", "blocked"] as const).map((state, i) => ({
      dir: make(10 + i, 400),
      taskId: id(10 + i),
      state,
    }));
    folders.sweep(
      tasks(Object.fromEntries(kept.map((k) => [k.taskId, { state: k.state, updatedAt: NOW - 400 * DAY }]))),
      NOW,
    );
    for (const k of kept) expect(fs.existsSync(k.dir)).toBe(true);
  });

  it("ignores a symlink and odd-named entries; their targets are untouched", () => {
    const { folders, root, make } = rig();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "task-sweep-out-"));
    fs.writeFileSync(path.join(outside, "keep.txt"), "keep");
    fs.symlinkSync(outside, path.join(root, name(30)));
    fs.mkdirSync(path.join(root, "random"));
    fs.writeFileSync(path.join(root, "loose-file"), "x");
    make(31, 90);
    const removed = folders.sweep(tasks({ [id(30)]: { state: "done", updatedAt: NOW - 90 * DAY } }), NOW);
    expect(removed).toEqual([name(31)]);
    expect(fs.readFileSync(path.join(outside, "keep.txt"), "utf8")).toBe("keep");
    expect(fs.lstatSync(path.join(root, name(30))).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(root, "random"))).toBe(true);
    expect(fs.existsSync(path.join(root, "loose-file"))).toBe(true);
  });

  it("is a no-op when there is no task-folders root", () => {
    const support = fs.mkdtempSync(path.join(os.tmpdir(), "task-sweep-"));
    expect(new TaskFolders(support).sweep(tasks({}), NOW)).toEqual([]);
  });
});
