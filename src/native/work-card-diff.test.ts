import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { Room } from "./room.js";
import type { RoomTask } from "./room-tasks.js";
import type { RunTool } from "./room-thumbs.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import { TimelineLog } from "./timeline-log.js";
import { TaskDiffCounts, WORKING_REFRESH_MS, type TaskChangesPort } from "./work-card-diff.js";
import { WorkCards } from "./work-cards.js";

type Read = Awaited<ReturnType<TaskChangesPort>>;
const set = (files: Array<[string, number, number]>, binary: string[] = []): Read => ({
  files: [
    ...files.map(([p, added, removed]) => ({ path: p, added, removed })),
    ...binary.map((p) => ({ path: p, added: 0, removed: 0, binary: true })),
  ],
  totals: {
    files: files.length + binary.length,
    added: files.reduce((n, f) => n + f[1], 0),
    removed: files.reduce((n, f) => n + f[2], 0),
  },
});
const flush = () => new Promise((r) => setTimeout(r, 0));

function rig(persistPath?: string) {
  const clock = { at: 1_000 };
  const answer: { value: Read | "throw" } = { value: set([["src/A.swift", 3, 1]]) };
  const ready: string[] = [];
  let reads = 0;
  const counts = new TaskDiffCounts({
    read: async () => {
      reads += 1;
      if (answer.value === "throw") throw new Error("git gone");
      return answer.value;
    },
    now: () => clock.at,
    ...(persistPath ? { persistPath } : {}),
    onReady: (id) => ready.push(id),
  });
  return { counts, clock, answer, ready, reads: () => reads };
}

describe("TaskDiffCounts", () => {
  it("answers at once with nothing, reads behind it, then holds the counts and says so", async () => {
    const r = rig();
    expect(r.counts.get("t1", "s1", false)).toBeUndefined();
    await flush();
    expect(r.ready).toEqual(["t1"]);
    expect(r.counts.get("t1", "s1", false)?.files["src/A.swift"]).toEqual({ added: 3, removed: 1 });
  });

  it("a working Task is read again only after the refresh interval", async () => {
    const r = rig();
    r.counts.get("t1", "s1", false);
    await flush();
    r.counts.get("t1", "s1", false);
    await flush();
    expect(r.reads()).toBe(1);
    r.clock.at += WORKING_REFRESH_MS;
    r.answer.value = set([["src/A.swift", 9, 1]]);
    r.counts.get("t1", "s1", false);
    await flush();
    expect(r.reads()).toBe(2);
    expect(r.counts.get("t1", "s1", false)?.totals.added).toBe(9);
  });

  it("a settled Task keeps what it captured: a later empty or failed read never replaces it", async () => {
    const r = rig();
    r.counts.get("t1", "s1", true);
    await flush();
    expect(r.counts.get("t1", "s1", true)?.totals).toEqual({ files: 1, added: 3, removed: 1 });
    // The branch merged and its folder is gone: git says nothing.
    r.answer.value = set([]);
    r.counts.get("t1", "s1", true);
    r.answer.value = "throw";
    r.counts.get("t1", "s1", true);
    await flush();
    expect(r.reads()).toBe(1); // a settled Task is read once
    expect(r.counts.get("t1", "s1", true)?.totals.added).toBe(3);
  });

  it("a read that finds nothing, or fails, leaves the counts absent (never 0)", async () => {
    const r = rig();
    r.answer.value = set([]);
    expect(r.counts.get("t1", "s1", true)).toBeUndefined();
    await flush();
    expect(r.counts.get("t1", "s1", true)).toBeUndefined();
    const f = rig();
    f.answer.value = "throw";
    f.counts.get("t2", "s1", false);
    await flush();
    expect(f.counts.get("t2", "s1", false)).toBeUndefined();
    expect(f.ready).toEqual([]);
  });

  it("mayRead false only serves what is held", async () => {
    const r = rig();
    expect(r.counts.get("t1", "s1", false, false)).toBeUndefined();
    await flush();
    expect(r.reads()).toBe(0);
  });

  it("settled counts survive a restart and are not read again", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "work-card-diff-"));
    const file = path.join(dir, "counts.json");
    const first = rig(file);
    first.counts.get("t1", "s1", true);
    await flush();
    const second = rig(file);
    expect(second.counts.get("t1", "s1", true)?.totals.added).toBe(3);
    await flush();
    expect(second.reads()).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

// WorkCards with the changes port and the image tools faked.
const T0 = Date.parse("2026-12-05T10:00:00Z");
const flush10 = () => new Promise((r) => setTimeout(r, 10));
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function cardsRig(opts: { changes?: TaskChangesPort; runTool?: RunTool } = {}) {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "work-cards-counts-"));
  dirs.push(dir);
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const session = store.createSession({
    cwd: dir,
    agent: "claude",
    model: "m",
    permissionMode: "default",
    title: "Pip",
  });
  const room = new Room({ store, ownerName: () => "Sam" });
  const log = new TimelineLog(rawDbForTests(store));
  const refreshed: string[] = [];
  const cards = new WorkCards({
    store,
    room,
    now: () => T0,
    ...(opts.changes ? { taskChanges: opts.changes, countsPath: path.join(dir, "counts.json") } : {}),
    ...(opts.runTool ? { thumbsDir: path.join(dir, "thumbs"), runTool: opts.runTool } : {}),
    onCounts: (id) => refreshed.push(id),
  });
  const post = room.personPost(project.id, "fix the footer cutoff please");
  const save = (over: Partial<RoomTask> & { id: string }): RoomTask => {
    const t = {
      messageId: post.id,
      text: "fix",
      title: "Fix the footer",
      state: "working",
      discussion: [],
      createdAt: T0 - 60_000,
      updatedAt: T0 - 60_000,
      handedTo: { sessionId: session.id, title: "Pip", newThread: false, turnId: `${session.id}:u1` },
      ...over,
    } as RoomTask;
    store.saveRoomTask({
      id: t.id,
      projectId: project.id,
      messageId: t.messageId,
      data: JSON.stringify(t),
      updatedAt: t.updatedAt,
    });
    return t;
  };
  const step = (label: string, stepId: string): void => {
    log.append(session.id, {
      type: "turn.started",
      turnId: "u1",
      promptMessageId: "m",
      text: "go",
      at: new Date(T0).toISOString(),
    } as never);
    log.append(session.id, {
      type: "step.added",
      turnId: "u1",
      stepId,
      kind: "tool",
      label,
      status: "done",
      at: new Date(T0).toISOString(),
    } as never);
  };
  return { store, project, session, cards, save, step, dir, refreshed };
}

const cardChanges: TaskChangesPort = async () => ({
  files: [
    { path: "src/Footer.swift", added: 12, removed: 3 },
    { path: "docs/other.md", added: 4, removed: 0 },
  ],
  totals: { files: 2, added: 16, removed: 3 },
});

describe("work card counts and thumbnails on the card", () => {
  it("a file chip gains +N -M once git has answered; unmatched names stay without", async () => {
    const r = cardsRig({ changes: cardChanges });
    r.step("Edit Footer.swift", "s1");
    const t = r.save({ id: "t1" });
    expect(r.cards.project(t)!.files).toEqual([{ path: "Footer.swift", edited: true }]); // nothing read yet: absent, not 0
    await flush10();
    expect(r.refreshed).toEqual(["t1"]);
    expect(r.cards.project(t)!.files).toEqual([{ path: "Footer.swift", edited: true, added: 12, removed: 3 }]);
  });

  const fakeTool: RunTool = async (cmd, args) => {
    if (cmd === "sips") fs.writeFileSync(args[args.indexOf("--out") + 1]!, Buffer.alloc(300, 1));
  };

  it("a shown picture gets a data-URI thumbnail on its card and the Shelf once made, and the card is sent again", async () => {
    const r = cardsRig({ runTool: fakeTool });
    const png = path.join(r.dir, "shot.png");
    fs.writeFileSync(png, "pixels");
    r.store.recordShownArtifact({ projectId: r.project.id, path: png, sessionId: r.session.id, at: T0 });
    r.step("Edit Footer.swift", "s1");
    const done = r.save({ id: "t1", state: "done", summary: "ok", updatedAt: T0 });
    const first = r.cards.project(done)!;
    expect((first.moment as { artifacts: Array<{ thumb?: string }> }).artifacts[0]?.thumb).toBeUndefined();
    await flush10();
    expect(r.refreshed).toContain("t1");
    const card = r.cards.project(done)!;
    expect((card.moment as { artifacts: Array<{ thumb?: string }> }).artifacts[0]?.thumb).toMatch(
      /^data:image\/jpeg;base64,/,
    );
    expect(r.cards.shelf(r.project.id)[0]!.thumb).toMatch(/^data:image\/jpeg;base64,/);
  });
});
