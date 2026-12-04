/* eslint-disable @typescript-eslint/no-explicit-any -- timeline events are written loosely in tests */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { AgentTools } from "./agent-tools.js";
import { cleanScope, ScopeError } from "./board-paths.js";
import { BOARD_EDITED_KEEP_MS, PondBoard } from "./pond-board.js";
import { Room } from "./room.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import { TimelineLog } from "./timeline-log.js";
import type { SessionRow, SessionStatus } from "./types.js";

/** A Pond in a temp folder with an in-memory store: no live host, ports or home directory is touched. */
function rig(files: string[] = []) {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sam" });
  const log = new TimelineLog(rawDbForTests(store));
  const holding = new Map<string, string>();
  const priv = new Set<string>();
  let clock = Date.now();
  const board = new PondBoard({
    store,
    room,
    workingTaskId: (sessionId) => holding.get(sessionId) ?? null,
    isPrivate: (_p, sessionId) => priv.has(sessionId),
    files: { cached: () => files },
    now: () => clock,
  });
  const duck = (name: string, opts: { workspaceId?: string; cwd?: string } = {}) => {
    const s: SessionRow = store.createSession({
      cwd: opts.cwd ?? dir,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: name,
      ...(opts.workspaceId ? { workspaceId: opts.workspaceId } : {}),
    });
    const d = store.createDuck({ projectId: project.id, name });
    store.attachSessionToDuck(d.id, s.id);
    return { session: s, duck: d };
  };
  const status = (s: SessionRow, st: SessionStatus) => store.setStatus(s.id, st);
  const edit = (s: SessionRow, file: string, at = clock - 60_000) =>
    log.append(s.id, {
      type: "step.added",
      turnId: "t1",
      stepId: `e-${file}-${at}`,
      kind: "tool",
      label: `Edit ${file}`,
      status: "done",
      at: new Date(at).toISOString(),
    } as any);
  const tools = new AgentTools({
    store,
    room,
    board,
    send: async () => ({ queued: false }),
    create: async (spec: any) => store.createSession({ ...spec, title: spec.title ?? null }),
    post: () => undefined,
  } as never);
  return {
    store,
    dir,
    project,
    room,
    board,
    tools,
    duck,
    status,
    edit,
    holding,
    priv,
    pid: project.id,
    advance: (ms: number) => (clock += ms),
    now: () => clock,
  };
}

describe("the Board's row from facts alone (spec 30)", () => {
  it("has the Stream, the status and the edited paths without any set_scope", () => {
    const r = rig(["macos/Room/ToolbarBadge.swift", "src/other.ts"]);
    const a = r.duck("Pixel");
    r.status(a.session, "working");
    r.holding.set(a.session.id, "task:1");
    r.edit(a.session, "ToolbarBadge.swift");
    const [row] = r.board.rows(r.pid);
    expect(row).toMatchObject({
      duckId: a.duck.id,
      goal: "",
      stream: "main",
      status: "working",
      taskId: "task:1",
      // The timeline keeps only the file name; the Pond's file list says which file that is.
      paths: ["macos/Room/ToolbarBadge.swift"],
    });
  });

  it("marks a Duck waiting on a person blocked, an idle one idle, and keeps a Closed Duck's row as idle", () => {
    const r = rig();
    const a = r.duck("Pixel");
    const b = r.duck("Cleo");
    const c = r.duck("Moss");
    r.status(a.session, "awaiting_answer");
    r.status(b.session, "idle");
    r.status(c.session, "working");
    r.room.setOpen(c.session.id, false);
    const by = new Map(r.board.rows(r.pid).map((x) => [x.duckId, x]));
    expect(by.get(a.duck.id)).toMatchObject({ status: "blocked", blockedOn: "a person" });
    expect(by.get(b.duck.id)).toMatchObject({ status: "idle" });
    expect(by.get(c.duck.id)).toMatchObject({ status: "idle" });
  });

  it("puts a Duck in a Stream by its chat's place, and gives a Private Duck no row", () => {
    const r = rig();
    const wsDir = path.join(r.dir, "ws");
    const ws = r.store.createWorkspace({ projectId: r.pid, name: "ws", path: wsDir, branch: "feat/x" });
    const a = r.duck("Pixel", { workspaceId: ws.id, cwd: wsDir });
    const b = r.duck("Cleo");
    expect(new Map(r.board.rows(r.pid).map((x) => [x.duckId, x.stream])).get(a.duck.id)).toBe("feat/x");
    r.priv.add(b.session.id);
    const ids = r.board.rows(r.pid).map((x) => x.duckId);
    expect(ids).toContain(a.duck.id);
    expect(ids).not.toContain(b.duck.id);
    // It had a row before it went Private: that row is gone.
    r.priv.delete(b.session.id);
    expect(r.board.rows(r.pid).map((x) => x.duckId)).toContain(b.duck.id);
    r.priv.add(b.session.id);
    r.board.rows(r.pid);
    expect(r.store.boardRows(r.pid).map((x) => x.duckId)).not.toContain(b.duck.id);
  });

  it("is served for /state per Pond, empty Ponds left out", () => {
    const r = rig();
    expect(r.board.all()).toEqual({});
    const a = r.duck("Pixel");
    expect(Object.keys(r.board.all())).toEqual([r.pid]);
    expect(r.board.all()[r.pid]![0]!.duckId).toBe(a.duck.id);
  });
});

describe("set_scope", () => {
  it("sets the goal and the paths on the Duck's row", async () => {
    const r = rig();
    const a = r.duck("Pixel");
    r.status(a.session, "working");
    const out = await r.tools.call(a.session.id, "set_scope", {
      goal: "Fix the toolbar badge",
      paths: ["macos/Room/", "src/native/decider.ts", `${r.dir}/docs/a.md`],
    });
    expect(out).toContain("Saved to the board");
    expect(r.board.rows(r.pid)[0]).toMatchObject({
      goal: "Fix the toolbar badge",
      paths: ["macos/Room/", "src/native/decider.ts", "docs/a.md"],
    });
  });

  it("caps the goal at 160 characters and the paths at 20, and rejects globs and paths outside the Pond", async () => {
    const r = rig();
    const a = r.duck("Pixel");
    r.status(a.session, "working");
    const call = (args: Record<string, unknown>) => r.tools.call(a.session.id, "set_scope", args);
    await expect(call({ goal: "x".repeat(161), paths: [] })).rejects.toThrow(/at most 160/);
    await expect(call({ goal: "ok", paths: Array.from({ length: 21 }, (_, i) => `src/f${i}.ts`) })).rejects.toThrow(
      /at most 20/,
    );
    await expect(call({ goal: "ok", paths: ["src/**/*.ts"] })).rejects.toThrow(/pattern/);
    await expect(call({ goal: "ok", paths: ["src/{a,b}.ts"] })).rejects.toThrow(/pattern/);
    await expect(call({ goal: "ok", paths: ["../outside.ts"] })).rejects.toThrow(/outside this pond/);
    await expect(call({ goal: "ok", paths: ["src/../../x"] })).rejects.toThrow(/outside this pond/);
    await expect(call({ goal: "ok", paths: ["/etc/passwd"] })).rejects.toThrow(/outside this pond/);
    await expect(call({ goal: "  ", paths: [] })).rejects.toThrow(/goal is required/);
    // Exactly at the limits is fine.
    await expect(
      call({ goal: "x".repeat(160), paths: Array.from({ length: 20 }, (_, i) => `f${i}`) }),
    ).resolves.toMatch(/Saved/);
    // A refused call changed nothing.
    expect(r.board.rows(r.pid)[0]!.paths).toHaveLength(20);
  });

  it("cleanScope throws ScopeError and folds the same path to one", () => {
    expect(() => cleanScope("g", ["a/*"], ["/p"])).toThrow(ScopeError);
    expect(cleanScope("g", ["a/b", "./a/b", "a/b"], ["/p"]).paths).toEqual(["a/b"]);
    expect(cleanScope("g", ["/p/src/x.ts"], ["/p"]).paths).toEqual(["src/x.ts"]);
  });

  it("says a Private Duck's scope was not put on the board, and keeps no row", async () => {
    const r = rig();
    const a = r.duck("Pixel");
    r.status(a.session, "working");
    r.priv.add(a.session.id);
    expect(await r.tools.call(a.session.id, "set_scope", { goal: "Secret", paths: ["a.ts"] })).toMatch(/private/);
    expect(r.board.rows(r.pid)).toEqual([]);
  });
});

describe("clearing at Task end", () => {
  it("clears the goal and declared paths, keeps edited paths 24 h, then drops them", async () => {
    const r = rig();
    const a = r.duck("Pixel");
    r.status(a.session, "working");
    r.holding.set(a.session.id, "task:1");
    r.edit(a.session, "Badge.swift");
    await r.tools.call(a.session.id, "set_scope", { goal: "Badge", paths: ["macos/Room/"] });
    expect(r.board.rows(r.pid)[0]).toMatchObject({ goal: "Badge", paths: ["macos/Room/", "Badge.swift"] });
    // The Task ends.
    r.holding.delete(a.session.id);
    r.status(a.session, "idle");
    expect(r.board.rows(r.pid)[0]).toMatchObject({ goal: "", paths: ["Badge.swift"] });
    expect(r.board.rows(r.pid)[0]!.taskId).toBeUndefined();
    // Still there just under 24 h after the edit, gone after.
    r.advance(BOARD_EDITED_KEEP_MS - 120_000);
    expect(r.board.rows(r.pid)[0]!.paths).toEqual(["Badge.swift"]);
    r.advance(180_000);
    expect(r.board.rows(r.pid)[0]!.paths).toEqual([]);
  });

  it("a scope declared under one Task does not carry to the next", async () => {
    const r = rig();
    const a = r.duck("Pixel");
    r.status(a.session, "working");
    r.holding.set(a.session.id, "task:1");
    await r.tools.call(a.session.id, "set_scope", { goal: "First", paths: ["a/"] });
    r.holding.set(a.session.id, "task:2");
    expect(r.board.rows(r.pid)[0]).toMatchObject({ goal: "", paths: [], taskId: "task:2" });
  });
});

describe("overlap warning", () => {
  it("set_scope names another working Duck in the same Stream, and both briefings say so", async () => {
    const r = rig();
    const a = r.duck("Pixel");
    const b = r.duck("Cleo");
    r.status(a.session, "working");
    r.status(b.session, "working");
    await r.tools.call(b.session.id, "set_scope", { goal: "Room panel", paths: ["macos/Room/"] });
    const out = await r.tools.call(a.session.id, "set_scope", { goal: "Badge", paths: ["macos/Room/Badge.swift"] });
    expect(out).toContain("Overlaps Cleo in macos/Room/");
    const mine = r.board.briefing(r.pid, a.duck.id)!;
    expect(mine).toContain("Overlaps Cleo in macos/Room/");
    expect(mine).toContain("Cleo: Room panel in macos/Room/");
    const theirs = r.board.briefing(r.pid, b.duck.id)!;
    expect(theirs).toContain("Pixel is now working in macos/Room/");
    // A notice is given once.
    expect(r.board.briefing(r.pid, b.duck.id)).not.toContain("Pixel is now working");
  });

  it("never warns across Streams, nor about an idle Duck", async () => {
    const r = rig();
    const wsDir = path.join(r.dir, "ws");
    const ws = r.store.createWorkspace({ projectId: r.pid, name: "ws", path: wsDir, branch: "feat/x" });
    const a = r.duck("Pixel");
    const b = r.duck("Cleo", { workspaceId: ws.id, cwd: wsDir });
    const c = r.duck("Moss");
    r.status(a.session, "working");
    r.status(b.session, "working");
    r.status(c.session, "idle");
    await r.tools.call(b.session.id, "set_scope", { goal: "Room panel", paths: ["macos/Room/"] });
    await r.tools.call(c.session.id, "set_scope", { goal: "Old", paths: ["macos/Room/"] });
    const out = await r.tools.call(a.session.id, "set_scope", { goal: "Badge", paths: ["macos/Room/Badge.swift"] });
    expect(out).not.toContain("Overlaps");
    expect(r.board.briefing(r.pid, a.duck.id)).not.toContain("Overlaps");
  });

  it("overlapsFor in a new Stream finds nobody", async () => {
    const r = rig();
    const b = r.duck("Cleo");
    r.status(b.session, "working");
    await r.tools.call(b.session.id, "set_scope", { goal: "Room", paths: ["macos/Room/"] });
    expect(PondBoard.streamOf({ kind: "new", branch: "feat/y" })).toBeNull();
    expect(r.board.overlapsFor(r.pid, { stream: "main", paths: ["macos/Room/x.swift"] })).toMatchObject([
      { name: "Cleo", path: "macos/Room/", line: "Overlaps Cleo in macos/Room/" },
    ]);
    expect(r.board.overlapsFor(r.pid, { stream: "feat/y", paths: ["macos/Room/x.swift"] })).toEqual([]);
  });
});

describe("readers", () => {
  it("read_room returns the Board beside the posts", async () => {
    const r = rig();
    const a = r.duck("Pixel");
    r.status(a.session, "working");
    await r.tools.call(a.session.id, "set_scope", { goal: "Fix the badge", paths: ["macos/Room/"] });
    const text = await r.tools.call(a.session.id, "read_room", {});
    expect(text).toContain("Board:");
    expect(text).toContain("Pixel (working, main): Fix the badge in macos/Room/");
  });

  it("the briefing lists only the other working Ducks' goals and paths", async () => {
    const r = rig();
    const a = r.duck("Pixel");
    const b = r.duck("Cleo");
    const c = r.duck("Moss");
    r.status(b.session, "working");
    r.status(c.session, "idle");
    await r.tools.call(b.session.id, "set_scope", { goal: "Room panel", paths: ["macos/Room/"] });
    await r.tools.call(c.session.id, "set_scope", { goal: "Idle goal", paths: ["x/"] });
    const text = r.board.briefing(r.pid, a.duck.id)!;
    expect(text).toContain("- Cleo: Room panel in macos/Room/");
    expect(text).not.toContain("Pixel:");
    expect(text).not.toContain("Idle goal");
    expect(text).toContain("set_scope");
  });
});
