import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AgentTools, ToolError } from "./agent-tools.js";
import { TASK_FOLDER_CAPS, TaskFolders } from "./room-task-folder.js";
import { Room } from "./room.js";
import { RoomTasks } from "./room-tasks.js";
import { NativeStore } from "./store.js";

/** The Task folder (19.16): small text files a Duck on a Task reads and adds to. Everything lives in a temp support dir. */

const ENV = process.env.SQUEAK_TASK_FOLDER;
beforeEach(() => {
  process.env.SQUEAK_TASK_FOLDER = "on";
});
afterEach(() => {
  if (ENV === undefined) delete process.env.SQUEAK_TASK_FOLDER;
  else process.env.SQUEAK_TASK_FOLDER = ENV;
});

const dirOf = (support: string, taskId: string) => path.join(support, "task-folders", taskId.replace(/[^\w-]/g, "_"));

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-folder-"));
  const support = path.join(dir, "support");
  fs.mkdirSync(support);
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sam", members: () => 1, deliver: async () => undefined });
  const chat = (title: string) =>
    store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
  const folders = new TaskFolders(support);
  const tasks = new RoomTasks({
    store,
    room,
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    send: async () => undefined,
    newThread: async (_p, _t, title) => chat(title),
    folders,
  });
  const tools = new AgentTools({
    store,
    room,
    tasks,
    send: async () => ({ queued: false }),
    create: async () => {
      throw new Error("unused");
    },
    post: () => {},
  } as never);
  const pid = project.id;
  const working = async (name: string, text = "please redo the settings page") => {
    const s = chat(name);
    const d = store.createDuck({ projectId: pid, name });
    store.attachSessionToDuck(d.id, s.id);
    const ask = room.personPost(pid, text);
    const task = tasks.fromMessage(pid, ask.id);
    await tasks.act(pid, task.id, { action: "go", duckId: d.id });
    return { s, d, task };
  };
  return { store, support, dir, pid, tasks, tools, folders, working, chat };
}

/** Plain words of an exact byte length (a long unbroken run would read as a secret). */
const filler = (n: number): string => "word ".repeat(Math.ceil(n / 5)).slice(0, n);

const add = (r: ReturnType<typeof rig>, sid: string, name: string, text: string) =>
  r.tools.call(sid, "task_file_add", { name, text });

describe("the Task folder tools", () => {
  it("a Duck on a Task adds a note and reads it back, wrapped as data", async () => {
    const r = rig();
    const { s, task } = await r.working("Pip");
    expect(await add(r, s.id, "plan.md", "Step one: check the colours.")).toMatch(/plan\.md/);
    expect(await r.tools.call(s.id, "task_files", {})).toMatch(/plan\.md/);
    const read = await r.tools.call(s.id, "task_file_read", { name: "plan.md" });
    expect(read).toContain("Step one: check the colours.");
    expect(read).toContain('<task-file name="plan.md" by="Pip">');
    expect(read).toMatch(/what a person asks you in the moment wins/);
    const file = path.join(dirOf(r.support, task.id), "plan.md");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
  });

  it("the same Duck replaces its own file; another Duck gets a counter instead of overwriting", async () => {
    const r = rig();
    const a = await r.working("Pip");
    expect(await add(r, a.s.id, "notes.md", "first")).toMatch(/notes\.md/);
    expect(await add(r, a.s.id, "notes.md", "first again")).toMatch(/replaced/i);
    const wrote = r.folders.add(a.task.id, "notes.md", "second", { key: "other-duck", name: "Sage" });
    expect(wrote.name).toBe("notes-2.md");
    expect(
      r.folders
        .list(a.task.id)
        .map((f) => f.name)
        .sort(),
    ).toEqual(["notes-2.md", "notes.md"]);
    expect(r.folders.read(a.task.id, "notes.md")?.text).toBe("first again");
    // Case-insensitive file systems: the same name in another case is a collision too.
    expect(r.folders.add(a.task.id, "NOTES.md", "third", { key: "third", name: "Kiwi" }).name).toBe("NOTES-3.md");
  });

  it("sanitises names and refuses a traversal name", async () => {
    const r = rig();
    const { s } = await r.working("Pip");
    for (const bad of ["../x", "a/b", "..", "a..b", ".hidden", "x\\y", "", "   ", "name\u0000", "n".repeat(61)]) {
      await expect(add(r, s.id, bad, "hi")).rejects.toThrow(ToolError);
    }
    expect(await add(r, s.id, "  Findings 1.txt  ", "hi")).toMatch(/Findings 1\.txt/);
    expect(fs.readdirSync(path.join(r.support, "task-folders")).length).toBe(1);
    await expect(r.tools.call(s.id, "task_file_read", { name: "../../etc/passwd" })).rejects.toThrow(ToolError);
  });

  it("refuses the 31st file, an oversized file and a full folder", async () => {
    const r = rig();
    const { s } = await r.working("Pip");
    for (let i = 0; i < TASK_FOLDER_CAPS.files; i++) await add(r, s.id, `n${i}.txt`, "x");
    await expect(add(r, s.id, "one-more.txt", "x")).rejects.toThrow(/at most 30 files/);
    // Replacing a file of your own is still allowed at the cap.
    await add(r, s.id, "n0.txt", "y");
    const r2 = rig();
    const two = await r2.working("Pip");
    await expect(add(r2, two.s.id, "big.txt", filler(TASK_FOLDER_CAPS.fileBytes + 1))).rejects.toThrow(/too long/);
    expect(await add(r2, two.s.id, "ok.txt", filler(TASK_FOLDER_CAPS.fileBytes))).toMatch(/ok\.txt/);
    const r3 = rig();
    const three = await r3.working("Pip");
    for (let i = 0; i < TASK_FOLDER_CAPS.totalBytes / TASK_FOLDER_CAPS.fileBytes; i++) {
      await add(r3, three.s.id, `f${i}.txt`, filler(TASK_FOLDER_CAPS.fileBytes));
    }
    await expect(add(r3, three.s.id, "more.txt", "x")).rejects.toThrow(/full/);
  });

  it("refuses a file that looks like it holds a secret, and writes nothing", async () => {
    const r = rig();
    const { s, task } = await r.working("Pip");
    await expect(add(r, s.id, "env.txt", "password: hunter2hunter2")).rejects.toThrow(/secret/);
    await expect(add(r, s.id, "key.txt", "use ghp_abcdefghijklmnopqrstuvwxyz0123")).rejects.toThrow(/secret/);
    expect(r.folders.list(task.id)).toEqual([]);
    expect(fs.existsSync(dirOf(r.support, task.id))).toBe(false);
  });

  it("refuses a Duck with no working Task", async () => {
    const r = rig();
    const s = r.chat("Loose");
    await expect(add(r, s.id, "a.txt", "hi")).rejects.toThrow(/no task/i);
    await expect(r.tools.call(s.id, "task_files", {})).rejects.toThrow(/no task/i);
    await expect(r.tools.call(s.id, "task_file_read", { name: "a.txt" })).rejects.toThrow(/no task/i);
  });

  it("never follows a symlink out of the folder", async () => {
    const r = rig();
    const { s, task } = await r.working("Pip");
    await add(r, s.id, "a.txt", "hi");
    const outside = path.join(r.dir, "outside.txt");
    fs.writeFileSync(outside, "outside");
    fs.symlinkSync(outside, path.join(dirOf(r.support, task.id), "link.txt"));
    await expect(r.tools.call(s.id, "task_file_read", { name: "link.txt" })).rejects.toThrow(ToolError);
    await expect(add(r, s.id, "link.txt", "overwrite")).rejects.toThrow(ToolError);
    expect(fs.readFileSync(outside, "utf8")).toBe("outside");
  });
});
