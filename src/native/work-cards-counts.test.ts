// WorkCards with the changes port and the image tools faked: file chips carry `+N -M`, the result carries its diffstat,
// a settled card keeps its counts, and a thumbnail that arrives later reaches the card.
/* eslint-disable @typescript-eslint/no-explicit-any -- timeline events are built loosely in tests */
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
import type { TaskChangesPort } from "./work-card-diff.js";
import { WorkCards } from "./work-cards.js";

const T0 = Date.parse("2026-12-05T10:00:00Z");
const flush = () => new Promise((r) => setTimeout(r, 10));
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function rig(opts: { changes?: TaskChangesPort; runTool?: RunTool } = {}) {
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
    } as any);
    log.append(session.id, {
      type: "step.added",
      turnId: "u1",
      stepId,
      kind: "tool",
      label,
      status: "done",
      at: new Date(T0).toISOString(),
    } as any);
  };
  return { store, project, session, cards, save, step, dir, refreshed };
}

const changes: TaskChangesPort = async () => ({
  files: [
    { path: "src/Footer.swift", added: 12, removed: 3 },
    { path: "docs/other.md", added: 4, removed: 0 },
  ],
  totals: { files: 2, added: 16, removed: 3 },
});

describe("work card file counts", () => {
  it("a file chip gains +N -M once git has answered; unmatched names stay without", async () => {
    const r = rig({ changes });
    r.step("Edit Footer.swift", "s1");
    const t = r.save({ id: "t1" });
    expect(r.cards.project(t)!.files).toEqual([{ path: "Footer.swift", edited: true }]); // nothing read yet: absent, not 0
    await flush();
    expect(r.refreshed).toEqual(["t1"]);
    expect(r.cards.project(t)!.files).toEqual([{ path: "Footer.swift", edited: true, added: 12, removed: 3 }]);
  });

  it("a settled card keeps its counts when the worktree has nothing left to read, and supplies the diffstat", async () => {
    let live = true;
    const r = rig({
      changes: async (s) => (live ? changes(s) : { files: [], totals: { files: 0, added: 0, removed: 0 } }),
    });
    r.step("Edit Footer.swift", "s1");
    r.cards.project(r.save({ id: "t1" }));
    await flush();
    live = false; // merged and cleaned up
    const done = r.save({ id: "t1", state: "done", summary: "Fixed.", updatedAt: T0 });
    const first = r.cards.project(done)!;
    await flush();
    const card = r.cards.project(done)!;
    expect(first.files[0]).toMatchObject({ added: 12, removed: 3 });
    expect(card.files[0]).toMatchObject({ added: 12, removed: 3 });
    expect(card.moment).toMatchObject({ kind: "result", diffstat: { files: 2, added: 16, removed: 3 } });
  });

  it("without a changes port, or a failing one, the card has no counts and no diffstat", async () => {
    const none = rig();
    none.step("Edit Footer.swift", "s1");
    expect(none.cards.project(none.save({ id: "t1" }))!.files).toEqual([{ path: "Footer.swift", edited: true }]);
    const bad = rig({ changes: async () => Promise.reject(new Error("no git")) });
    bad.step("Edit Footer.swift", "s1");
    const done = bad.save({ id: "t1", state: "done", summary: "ok", updatedAt: T0 });
    bad.cards.project(done);
    await flush();
    const card = bad.cards.project(done)!;
    expect(card.files).toEqual([{ path: "Footer.swift", edited: true }]);
    expect((card.moment as { diffstat?: unknown }).diffstat).toBeUndefined();
  });
});

describe("work card thumbnails", () => {
  const fakeTool: RunTool = async (cmd, args) => {
    if (cmd === "sips") fs.writeFileSync(args[args.indexOf("--out") + 1]!, Buffer.alloc(300, 1));
  };

  it("a shown picture gets a data-URI thumbnail on its card and the Shelf once made, and the card is sent again", async () => {
    const r = rig({ runTool: fakeTool });
    const png = path.join(r.dir, "shot.png");
    fs.writeFileSync(png, "pixels");
    r.store.recordShownArtifact({ projectId: r.project.id, path: png, sessionId: r.session.id, at: T0 });
    r.step("Edit Footer.swift", "s1");
    const done = r.save({ id: "t1", state: "done", summary: "ok", updatedAt: T0 });
    const first = r.cards.project(done)!;
    expect((first.moment as any).artifacts[0].thumb).toBeUndefined();
    await flush();
    expect(r.refreshed).toContain("t1");
    const card = r.cards.project(done)!;
    expect((card.moment as any).artifacts[0].thumb).toMatch(/^data:image\/jpeg;base64,/);
    expect(r.cards.shelf(r.project.id)[0]!.thumb).toMatch(/^data:image\/jpeg;base64,/);
  });

  it("a failing tool leaves the card as it was", async () => {
    const r = rig({ runTool: async () => Promise.reject(new Error("no sips")) });
    const png = path.join(r.dir, "shot.png");
    fs.writeFileSync(png, "pixels");
    r.store.recordShownArtifact({ projectId: r.project.id, path: png, sessionId: r.session.id, at: T0 });
    r.step("Edit Footer.swift", "s1");
    const done = r.save({ id: "t1", state: "done", summary: "ok", updatedAt: T0 });
    r.cards.project(done);
    await flush();
    expect((r.cards.project(done)!.moment as any).artifacts[0].thumb).toBeUndefined();
  });
});
