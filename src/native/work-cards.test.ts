// WorkCards through its interface: a real store (in memory) and Room, the pull request as a port, the clock as a port.
// `project` gives the card, the version moves with the card's content, `settled` is one rule shared by the window, the
// card, the shelf and the caption, and a page or the shelf read twice parses no Task row twice. No live host, no git.
/* eslint-disable @typescript-eslint/no-explicit-any -- timeline events are built loosely in tests */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { Room } from "./room.js";
import type { RoomTask } from "./room-tasks.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import { TimelineLog } from "./timeline-log.js";
import { taskEnded, WorkCards } from "./work-cards.js";

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-05T10:00:00Z");

type PR = { number: number; url: string; state: "open" | "merged" | "closed" };

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "work-cards-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const session = (title: string) =>
    store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
  const room = new Room({ store, ownerName: () => "Sam" });
  const log = new TimelineLog(rawDbForTests(store));
  const clock = { at: T0 };
  const pr: { fn: (sessionId: string) => PR | null } = { fn: () => null };
  const cards = new WorkCards({ store, room, now: () => clock.at, pullRequest: (s) => pr.fn(s) });
  const post = room.personPost(project.id, "fix the footer cutoff please");
  let n = 0;
  const save = (over: Partial<RoomTask> & { id: string }, sessionId: string): RoomTask => {
    const t: RoomTask = {
      messageId: post.id,
      text: "fix the footer cutoff please",
      title: "Fix the footer cutoff",
      state: "working",
      discussion: [],
      createdAt: T0 - 60_000 + ++n,
      updatedAt: T0 - 60_000,
      handedTo: { sessionId, title: "Pip", newThread: false, turnId: `${sessionId}:u1` },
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
  const step = (sessionId: string, label: string, stepId: string): void => {
    log.append(sessionId, {
      type: "turn.started",
      turnId: "u1",
      promptMessageId: "m",
      text: "go",
      at: new Date(T0).toISOString(),
    } as any);
    log.append(sessionId, {
      type: "step.added",
      turnId: "u1",
      stepId,
      kind: "tool",
      label,
      status: "done",
      at: new Date(T0).toISOString(),
    } as any);
  };
  return { store, project, session, room, cards, clock, pr, save, step, pid: project.id };
}

const parsesOfTaskRows = (spy: { mock: { calls: unknown[][] } }): number =>
  spy.mock.calls.filter(([text]) => typeof text === "string" && text.includes('"messageId"')).length;

afterEach(() => vi.restoreAllMocks());

describe("WorkCards.project", () => {
  it("a Task nobody holds, a proposed Task and a sub-Task have no card of their own", () => {
    const r = rig();
    const s = r.session("Pip");
    const bare = r.save({ id: "bare" }, s.id);
    delete (bare as Partial<RoomTask>).handedTo;
    expect(r.cards.project(bare)).toBeUndefined();
    expect(r.cards.project(r.save({ id: "prop", proposed: true } as never, s.id))).toBeUndefined();
    const kid = r.save({ id: "kid", parentTaskId: "mom" }, s.id);
    r.save({ id: "mom", split: { children: ["kid"], at: T0 } } as never, s.id);
    expect(r.cards.project(kid)).toBeUndefined();
  });

  it("a split parent has one card made of its sub-Tasks", () => {
    const r = rig();
    const s = r.session("Pip");
    r.save({ id: "kid1", parentTaskId: "mom", state: "done", title: "One" }, s.id);
    r.save({ id: "kid2", parentTaskId: "mom", state: "working", title: "Two" }, s.id);
    const mom = r.save({ id: "mom", state: "waiting", split: { children: ["kid1", "kid2"], at: T0 } } as never, s.id);
    delete (mom as Partial<RoomTask>).handedTo;
    const card = r.cards.project(mom)!;
    expect(card.children?.map((c) => [c.taskId, c.status])).toEqual([
      ["kid1", "done"],
      ["kid2", "working"],
    ]);
    expect(card.status).toBe("working");
    expect(card.settled).toBe(false);
  });

  it("the version moves only when what the card shows changes", () => {
    const r = rig();
    const s = r.session("Pip");
    r.step(s.id, "Read A.swift", "s1");
    const t = r.save({ id: "t1" }, s.id);
    const first = r.cards.project(t)!;
    expect(first.version).toBe(T0);
    // Nothing visible changed: the clock, the row's updatedAt, a re-read.
    r.clock.at += 5_000;
    expect(r.cards.project({ ...t, updatedAt: t.updatedAt + 1 })!.version).toBe(first.version);
    expect(r.cards.project(t)!.version).toBe(first.version);
    // A new step changes the card.
    r.step(s.id, "Edit B.swift", "s2");
    const second = r.cards.project(t)!;
    expect(second.stepCount).toBe(first.stepCount + 1);
    expect(second.version).toBe(first.version + 1);
    // So does its title and its state.
    expect(r.cards.project({ ...t, title: "Fix the footer" })!.version).toBe(second.version + 1);
    const done = r.cards.project({ ...t, title: "Fix the footer", state: "done", summary: "Fixed." })!;
    expect(done.status).toBe("done");
    expect(done.version).toBe(second.version + 2);
  });

  it("an action appearing or disappearing moves the card version", () => {
    const r = rig();
    const t = r.save({ id: "t1" }, r.session("Pip").id);
    const first = r.cards.project(t)!;
    const proposed = r.cards.project({ ...t, plan: { state: "proposed" } })!;
    expect(first.actions?.map((a) => a.id)).toEqual(["pause", "drop"]);
    expect(proposed.actions?.map((a) => a.id)).toEqual(["approve-plan", "pause", "drop"]);
    expect(proposed.version).toBe(first.version + 1);
    const approved = r.cards.project({ ...t, plan: { state: "approved" } })!;
    expect(approved.actions).toEqual(first.actions);
    expect(approved.version).toBe(proposed.version + 1);
  });

  it("a dropped Task's version memory goes: its next card starts on the clock again", () => {
    const r = rig();
    const s = r.session("Pip");
    const t = r.save({ id: "t1" }, s.id);
    r.cards.project(t);
    r.cards.project({ ...t, title: "Other" });
    r.clock.at += 10_000;
    r.cards.taskDropped(t.id);
    expect(r.cards.project(t)!.version).toBe(r.clock.at);
  });

  it("a card the Task's own milestones settle does not need the git cache; a live pull request shows open and unsettled", () => {
    const r = rig();
    const s = r.session("Pip");
    const merged = r.cards.project(
      r.save({ id: "m", state: "done", milestones: ["Pull request #214 is merged"] }, s.id),
    )!;
    expect(merged).toMatchObject({ status: "done", outcome: "PR #214 merged", settled: true });
    r.pr.fn = () => ({ number: 9, url: "https://x/pull/9", state: "open" });
    const open = r.cards.project(r.save({ id: "o", state: "done" }, s.id))!;
    expect(open.moment).toMatchObject({ kind: "result", pr: { number: 9, state: "open" } });
    expect(open.settled).toBe(true); // over: nothing left but the person's merge, drawn from the result moment
  });

  it("an older Task never reads the chat's live pull request, and neither do the decision facts", () => {
    const r = rig();
    const s = r.session("Pip");
    const older = r.save({ id: "a", state: "done" }, s.id);
    r.save({ id: "b", state: "working" }, s.id);
    r.pr.fn = () => ({ number: 214, url: "u", state: "open" });
    expect(r.cards.project(older)!.moment).not.toMatchObject({ pr: expect.anything() });
    expect(r.cards.decisionFacts(older)).toMatchObject({ pr: null, live: { number: 214 } });
    expect(r.cards.decisionFacts(r.cards.tasks(r.pid).find((t) => t.id === "b")!)).toMatchObject({
      pr: { number: 214 },
    });
  });
});

describe("settled is one rule", () => {
  it("is the Task's status: done, failed and dropped are over, a Task waiting on a person is not", () => {
    const r = rig();
    const s = r.session("Pip");
    const over = (id: string, over: Partial<RoomTask>) => r.cards.project(r.save({ id, ...over }, s.id))!.settled;
    expect(over("d", { state: "done" })).toBe(true);
    expect(over("x", { state: "dropped" })).toBe(true);
    expect(over("w", { state: "working" })).toBe(false);
    expect(over("q", { state: "waiting" })).toBe(false);
    // The three-failures need: the Task still waits on a person.
    expect(over("f", { state: "blocked", needsYou: { reason: "Failed 3 times", at: T0 }, failures: 3 })).toBe(false);
    expect(over("b", { state: "blocked" })).toBe(true);
  });

  it("agrees across the live window, the card, the shelf and the caption", () => {
    const r = rig();
    const s1 = r.session("Landed");
    const s2 = r.session("Running");
    const s3 = r.session("Waiting on a merge");
    const old = T0 - 30 * HOUR;
    r.save(
      {
        id: "landed",
        state: "done",
        updatedAt: old,
        createdAt: old - 1000,
        milestones: ["Pull request #214 is merged"],
      },
      s1.id,
    );
    r.save({ id: "running", state: "working" }, s2.id);
    r.save({ id: "unmerged", state: "done", updatedAt: old, createdAt: old - 500 }, s3.id);
    r.pr.fn = (sid) => (sid === s3.id ? { number: 9, url: "https://x/pull/9", state: "open" } : null);

    const live = r.cards.window(r.pid).map((t) => t.id);
    expect(live).toEqual(["running"]);
    const listed = r.cards.window(r.pid, { from: old - 10_000, to: T0 });
    expect(listed.map((t) => t.id).sort()).toEqual(["landed", "running", "unmerged"]);

    for (const t of listed) {
      const card = r.cards.project(t)!;
      // A card is settled only for a Task that is over, and the window drops over Tasks from the live slice after 24 h.
      if (card.settled) expect(taskEnded(t)).toBe(true);
      if (!live.includes(t.id)) expect(taskEnded(t)).toBe(true);
    }
    expect(r.cards.project(r.cards.tasks(r.pid).find((t) => t.id === "landed")!)!.settled).toBe(true);
    expect(r.cards.project(r.cards.tasks(r.pid).find((t) => t.id === "running")!)!.settled).toBe(false);
    // Over but unmerged: the Task is over (settled is the Task's status), and the shelf links its pull request to that card.
    expect(r.cards.project(r.cards.tasks(r.pid).find((t) => t.id === "unmerged")!)!.settled).toBe(true);
    expect(r.cards.shelf(r.pid).map((i) => [i.id, i.cardId])).toEqual(
      expect.arrayContaining([
        ["pr:landed", "landed"],
        ["pr:unmerged", "unmerged"],
      ]),
    );
    // The caption is the fold line of the chat's newest Task when it is over, from the same card.
    expect(r.cards.caption(s1.id)).toBe("PR #214 merged");
    expect(r.cards.caption(s2.id)).toBeUndefined();
  });
});

describe("parsing Task rows", () => {
  it("a second page read or shelf read parses no Task row again; only a changed row is parsed anew", () => {
    const r = rig();
    for (let i = 0; i < 6; i++)
      r.save(
        { id: `t${i}`, state: i % 2 ? "working" : "done", milestones: [`Pull request #${i} is merged`] },
        r.session(`c${i}`).id,
      );
    const spy = vi.spyOn(JSON, "parse");
    r.cards.window(r.pid, { from: 0, to: T0 + HOUR });
    r.cards.shelf(r.pid);
    expect(parsesOfTaskRows(spy)).toBe(6);
    spy.mockClear();
    r.cards.window(r.pid, { from: 0, to: T0 + HOUR });
    r.cards.shelf(r.pid);
    r.cards.shelf(r.pid);
    expect(parsesOfTaskRows(spy)).toBe(0);
    // One Task written: that row, and only that row, is parsed again.
    r.save(
      { id: "t3", state: "done", milestones: ["Pull request #3 is merged"], title: "Renamed" },
      r.session("c3b").id,
    );
    spy.mockClear();
    r.cards.shelf(r.pid);
    expect(parsesOfTaskRows(spy)).toBe(1);
  });

  it("a card read twice parses no Task row the second time either", () => {
    const r = rig();
    const s = r.session("Pip");
    const t = r.save({ id: "t1", state: "done" }, s.id);
    r.save({ id: "t2", state: "done", createdAt: t.createdAt + 5 }, s.id);
    r.cards.project(t);
    const spy = vi.spyOn(JSON, "parse");
    r.cards.project(t);
    expect(parsesOfTaskRows(spy)).toBe(0);
  });
});
