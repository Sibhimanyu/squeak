import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {} from "./agent-tools.js";
import {} from "./room-voice.js";
import { NOTEBOOK_MAX_ENTRIES, NOTEBOOK_PER_TASK, NotebookError, PondNotebook } from "./pond-notebook.js";
import { NativeStore } from "./store.js";
import { composeForTest } from "../test-support/compose.js";

/** The Pond Notebook: caps and trimming, written at Task end only, in the briefing, owner edits, migration. */

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pond-notebook-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  let t = 1000;
  const now = () => ++t;
  const chat = (title: string) =>
    store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
  const { notebook, room, tasks, tools } = composeForTest({
    store,
    dir,
    notebookClock: now,
    room: { ownerName: () => "Sam", members: () => 1, deliver: async () => undefined },
    tasks: {
      settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
      send: async () => undefined,
      newThread: async (_p, _t, title) => chat(title),
    },
  });
  // The notebook has no clock override: tie-breaking in these tests needs a strictly increasing one.
  const duck = (name: string) => {
    const s = chat(name);
    const d = store.createDuck({ projectId: project.id, name });
    store.attachSessionToDuck(d.id, s.id);
    return { s, d: store.duckRow(d.id)! };
  };
  const pid = project.id;
  /** A Duck holding a working Task from the Room. */
  const working = async (name: string, text = "please redo the settings page") => {
    const d = duck(name);
    const ask = room.personPost(pid, text);
    const task = tasks.fromMessage(pid, ask.id);
    await tasks.act(pid, task.id, { action: "go", duckId: d.d.id });
    return { ...d, task };
  };
  return { store, project, pid, notebook, tasks, tools, duck, working, room, chat };
}

const note = (r: ReturnType<typeof rig>, sessionId: string, args: Record<string, unknown>) =>
  r.tools.call(sessionId, "remember", args);

describe("Pond Notebook storage", () => {
  it("adds a lesson once, one line, and a repeat only counts as used", () => {
    const r = rig();
    expect(r.notebook.add(r.pid, "Run the\nfull suite before pushing.", "Pip")).toMatchObject({ added: true });
    expect(r.notebook.add(r.pid, "Run the full suite before pushing.", "Sage")).toMatchObject({ added: false });
    expect(r.notebook.view(r.pid).entries.map((e) => e.text)).toEqual(["Run the full suite before pushing."]);
    expect(() => r.notebook.add(r.pid, "   ", null)).toThrow(NotebookError);
  });

  it("keeps entries that Ducks were given in a briefing over ones nobody used", () => {
    const r = rig();
    r.notebook.add(r.pid, "old but read", null);
    for (let i = 0; i < NOTEBOOK_MAX_ENTRIES - 1; i++) r.notebook.add(r.pid, `filler ${i}`, null);
    r.notebook.forBriefing(r.pid); // everything read now...
    r.notebook.add(r.pid, "old but read", null); // ...and this one read again last
    r.notebook.add(r.pid, "brand new", null);
    const texts = r.notebook.view(r.pid).entries.map((e) => e.text);
    expect(texts).toHaveLength(NOTEBOOK_MAX_ENTRIES);
    expect(texts).toContain("old but read");
    expect(texts).toContain("brand new");
    expect(texts).not.toContain("filler 0");
  });
});

describe("remember: Task end only", () => {
  it("refuses a chat that holds no Task from the Room", async () => {
    const r = rig();
    const { s } = r.duck("Pip");
    await expect(note(r, s.id, { lesson: "x", taskDone: true })).rejects.toThrow(/end of a task/);
    expect(r.notebook.view(r.pid).entries).toEqual([]);
  });

  it("allows a few lessons per Task, then says that is enough", async () => {
    const r = rig();
    const pip = await r.working("Pip");
    for (let i = 0; i < NOTEBOOK_PER_TASK; i++) {
      await note(r, pip.s.id, { lesson: `lesson ${i}`, taskDone: true });
    }
    await expect(note(r, pip.s.id, { lesson: "one more", taskDone: true })).rejects.toThrow(/enough/);
    expect(r.notebook.view(r.pid).entries).toHaveLength(NOTEBOOK_PER_TASK);
  });

  it("refuses after the Task has ended", async () => {
    const r = rig();
    const pip = await r.working("Pip");
    const row = r.store.roomTaskRows(r.pid)[0]!;
    const task = JSON.parse(row.data);
    task.state = "done";
    r.store.saveRoomTask({
      id: task.id,
      projectId: r.pid,
      messageId: task.messageId,
      data: JSON.stringify(task),
      updatedAt: task.updatedAt + 1,
    });
    await expect(note(r, pip.s.id, { lesson: "late", taskDone: true })).rejects.toThrow(/end of a task/);
  });
});

describe("the briefing and the owner", () => {
  it("every new Duck's briefing carries the Notebook", async () => {
    const r = rig();
    r.notebook.add(r.pid, "Run npm run ci before pushing.", "Pip");
    const sage = r.duck("Sage");
    const ask = r.room.personPost(r.pid, "tidy the footer");
    const task = r.tasks.fromMessage(r.pid, ask.id);
    const text = r.tasks.briefingOf(r.pid, task, sage.d);
    expect(text).toContain("Pond Notebook");
    expect(text).toContain("- Run npm run ci before pushing.");
    expect(text).toMatch(/remember/);
    expect(text).toMatch(/will last/);
  });

  it("the owner replaces the list: order kept, unchanged lines keep history, edits are the owner's", () => {
    const r = rig();
    r.notebook.add(r.pid, "keep me", "Pip");
    r.notebook.add(r.pid, "fix me", "Pip");
    const kept = r.notebook.view(r.pid).entries[0]!;
    const view = r.notebook.replace(r.pid, ["new first", "keep me", "fixed it"]);
    expect(view.entries.map((e) => e.text)).toEqual(["new first", "keep me", "fixed it"]);
    expect(view.entries[1]).toMatchObject({ id: kept.id, by: "Pip" });
    expect(view.entries[0]!.by).toBe("owner");
    expect(r.notebook.replace(r.pid, []).entries).toEqual([]);
  });
});

describe("the Notebook route", () => {
  it("serves and edits the Notebook, token-gated with no CORS header", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pond-notebook-srv-"));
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
      const url = `http://127.0.0.1:${port}/native/projects/${project.id}/notebook`;
      const token = fs.readFileSync(tokenPath, "utf8").trim();
      const headers = { "x-squeak-token": token, "content-type": "application/json" };
      expect((await fetch(url)).status).toBe(401);
      const empty = await fetch(url, { headers });
      expect(empty.headers.get("access-control-allow-origin")).toBeNull();
      expect(await empty.json()).toMatchObject({ entries: [], maxEntries: NOTEBOOK_MAX_ENTRIES });
      const put = await fetch(url, {
        method: "PUT",
        headers,
        body: JSON.stringify({ entries: ["a lesson", "another"] }),
      });
      expect(put.status).toBe(200);
      const got = (await (await fetch(url, { headers })).json()) as { entries: Array<{ text: string }> };
      expect(got.entries.map((e) => e.text)).toEqual(["a lesson", "another"]);
      const bad = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ entries: "nope" }) });
      expect(bad.status).toBe(400);
      expect((await fetch(url.replace(project.id, "nope"), { headers })).status).toBe(404);
    } finally {
      await srv.stop();
      await host.stop();
    }
  });
});

/** `onChange` (10.1c): the hook the Flotilla uses to republish the Memory; it fires for a real change and nothing else. */
function changeRig() {
  const store = new NativeStore(":memory:");
  const project = store.createProject({ name: "app", rootPath: "/app", defaultBranch: "main", kind: "folder" });
  let t = 1000;
  const notebook = new PondNotebook(store, () => ++t);
  const seen: string[] = [];
  const off = notebook.onChange((projectId) => seen.push(projectId));
  return { pid: project.id, notebook, seen, off };
}

describe("PondNotebook.onChange", () => {
  it("fires for a Duck's remember, an Owner add, edit and delete, and the whole-text save", () => {
    const r = changeRig();
    r.notebook.add(r.pid, "Mind the cache.", "Upma", "Setup");
    expect(r.seen).toHaveLength(1);
    const added = r.notebook.addEntry(r.pid, "Use pnpm.", { role: "owner" });
    expect(r.seen).toHaveLength(2);
    r.notebook.editEntry(r.pid, added.id, "Use pnpm 9.", { role: "owner" });
    expect(r.seen).toHaveLength(3);
    r.notebook.deleteEntry(r.pid, added.id, { role: "owner" });
    expect(r.seen).toHaveLength(4);
    r.notebook.replace(r.pid, ["Mind the cache.", "Another."]);
    expect(r.seen).toEqual(Array(5).fill(r.pid));
  });
});
