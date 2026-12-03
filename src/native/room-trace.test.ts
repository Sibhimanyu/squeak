/* eslint-disable @typescript-eslint/no-explicit-any -- host events and timeline rows are built loosely in tests */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { Room } from "./room.js";
import { RoomTrace } from "./room-trace.js";
import type { FinishWriterPort } from "./room-finish.js";
import { NativeStore } from "./store.js";
import { TimelineLog } from "./timeline-log.js";
import type { HostEvent } from "./host.js";
import { rawDbForTests } from "./store-test-support.js";

const before = process.env.SQUEAK_ROOM_CARDS;
afterEach(() => {
  if (before === undefined) delete process.env.SQUEAK_ROOM_CARDS;
  else process.env.SQUEAK_ROOM_CARDS = before;
});

const isoAgo = (minAgo: number): string => new Date(Date.now() - minAgo * 60_000).toISOString();

function rig(
  members = 0,
  opts: {
    isPrivate?: (sessionId: string, projectId: string) => boolean;
    writers?: (line: string) => FinishWriterPort[];
    task?: {
      has(sessionId: string): boolean;
      add(sessionId: string, line: string): boolean;
      next?(sessionId: string, line: string | null): boolean;
    };
  } = {},
) {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "milestones-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sibhi", members: () => members });
  const chat = (name: string) => {
    const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: name });
    room.setDuck(s.id, { name });
    return s;
  };
  const log = new TimelineLog(rawDbForTests(store));
  const trace = new RoomTrace({
    store,
    room,
    ...(opts.isPrivate ? { isPrivate: opts.isPrivate } : {}),
    ...(opts.writers ? { writers: opts.writers } : {}),
    ...(opts.task ? { task: opts.task } : {}),
  });
  const listeners: Array<(e: HostEvent) => void> = [];
  trace.attach({ on: (_n: string, l: any) => void listeners.push(l), off: () => undefined } as any);
  const send = (e: any) => {
    for (const l of listeners) l(e);
  };
  let seq = 0;
  const turnStart = (sessionId: string, turnId: string, text = "Ship the milestones", ago = 5) => {
    log.append(sessionId, { type: "turn.started", turnId, promptMessageId: "m", text, at: isoAgo(ago) } as any);
    send({ type: "timeline", sessionId, event: { type: "turn.started", turnId, at: isoAgo(ago) } });
  };
  const turnEnd = (sessionId: string, turnId: string, outcome: "done" | "error" | "stopped" = "done", ago = 0) => {
    const event = { type: "turn.ended", turnId, outcome, at: isoAgo(ago) } as any;
    log.append(sessionId, event);
    send({ type: "timeline", sessionId, event });
  };
  const progress = (sessionId: string, turnId: string, steps: string[], current: number, percent?: number) => {
    const event = {
      type: "step.updated",
      turnId,
      stepId: "progress",
      kind: "progress",
      label: "",
      status: "running",
      detail: { steps, current, ...(percent !== undefined ? { percent } : {}) },
      at: isoAgo(1),
    } as any;
    log.append(sessionId, event);
    send({ type: "timeline", sessionId, event });
  };
  /** A Bash call and its result, in the chat or (with `parent`) inside one of its Ducklings. */
  const bash = (sessionId: string, command: string, opts: { fail?: boolean; parent?: string; ago?: number } = {}) => {
    const id = `tool-${++seq}`;
    const parent = opts.parent ? { parent_tool_use_id: opts.parent } : {};
    send({
      type: "message",
      sessionId,
      seq: ++seq,
      role: "agent",
      kind: "assistant",
      createdAt: isoAgo(opts.ago ?? 1),
      payload: {
        type: "assistant",
        ...parent,
        message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] },
      },
    });
    send({
      type: "message",
      sessionId,
      seq: ++seq,
      role: "agent",
      kind: "user",
      createdAt: isoAgo(opts.ago ?? 1),
      payload: {
        type: "user",
        ...parent,
        message: { content: [{ type: "tool_result", tool_use_id: id, is_error: opts.fail === true }] },
      },
    });
  };
  const cards = () =>
    store.roomPosts(project.id, { limit: 50 }).filter((p) => p.id.startsWith("fb:trace:") && !p.id.endsWith(":done"));
  const card = (i = 0) =>
    JSON.parse(cards()[i]!.card!) as { headline: string; status: string; points: string[]; details?: string };
  return {
    store,
    project,
    room,
    chat,
    trace,
    turnStart,
    turnEnd,
    progress,
    bash,
    cards,
    card,
    lines: () => store.roomPosts(project.id, { limit: 50 }),
  };
}

describe("Milestones gather on one Room card (spec 29)", () => {
  it("a plan step done mid-turn adds a point to one card without the turn ending", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.progress(s.id, "t1", ["PR 1", "PR 2", "PR 3"], 0);
    r.progress(s.id, "t1", ["PR 1", "PR 2", "PR 3"], 1);
    await r.trace.idle();
    expect(r.cards()).toHaveLength(1);
    expect(r.card()).toEqual({
      headline: "Ship the milestones",
      status: "In progress",
      points: ["Done: PR 1", "Next: PR 2"],
    });
    r.progress(s.id, "t1", ["PR 1", "PR 2", "PR 3"], 2);
    await r.trace.idle();
    expect(r.cards()).toHaveLength(1);
    expect(r.card().points).toEqual(["Done: PR 1", "Done: PR 2", "Next: PR 3"]);
  });

  it("a merged pull request and a release add points to the same card", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.bash(s.id, "gh pr merge 812 --squash");
    r.bash(s.id, "git tag v2.39.0 && git push origin v2.39.0");
    r.bash(s.id, "git push origin main");
    await r.trace.idle();
    expect(r.cards()).toHaveLength(1);
    expect(r.card().points).toEqual([
      "Pull request #812 is merged",
      "Version 2.39.0 is released",
      "New work reached the main version",
    ]);
  });

  it("a failed command and a push to another branch are not Milestones", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.bash(s.id, "gh pr merge 812 --squash", { fail: true });
    r.bash(s.id, "git push origin feat/x");
    await r.trace.idle();
    expect(r.cards()).toEqual([]);
  });

  it("a Duckling's merge lands on its parent Duck's card, and the Room never names the Duckling", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.bash(s.id, "git push origin main");
    r.bash(s.id, "gh pr merge 77 --squash", { parent: "toolu-agent" });
    await r.trace.idle();
    expect(r.cards()).toHaveLength(1);
    expect(r.card().points).toContain("Pull request #77 is merged");
    for (const p of r.lines()) expect(p.text.toLowerCase()).not.toContain("duckling");
  });

  it("a Duckling's merge after the turn ended still counts, on the same card", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.bash(s.id, "git push origin main");
    r.turnEnd(s.id, "t1");
    r.bash(s.id, "gh pr merge 78 --squash", { parent: "toolu-agent" });
    await r.trace.idle();
    expect(r.cards()).toHaveLength(1);
    expect(r.card().points).toContain("Pull request #78 is merged");
  });

  it("a second plan starts a second card", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.progress(s.id, "t1", ["A", "B"], 1);
    r.progress(s.id, "t1", ["X", "Y", "Z"], 1);
    r.bash(s.id, "gh pr merge 5 --squash");
    await r.trace.idle();
    expect(r.cards()).toHaveLength(2);
    expect(r.card(0).points).toEqual(["Done: A", "Next: B"]);
    expect(r.card(1).points).toEqual(["Done: X", "Pull request #5 is merged", "Next: Y"]);
  });

  it("the card keeps its id and its place while it grows (the feed only appends)", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    const updated: string[] = [];
    r.room.on("post-updated", (row: { id: string }) => updated.push(row.id));
    r.turnStart(s.id, "t1");
    r.bash(s.id, "gh pr merge 1 --squash");
    await r.trace.idle();
    const first = r.cards()[0]!;
    r.room.post({
      projectId: r.project.id,
      author: { kind: "person", id: "owner", name: "Sibhi" },
      kind: "message",
      text: "hello",
    });
    r.bash(s.id, "gh pr merge 2 --squash");
    r.bash(s.id, "gh pr merge 3 --squash");
    await r.trace.idle();
    const rows = r.lines();
    expect(r.cards()).toHaveLength(1);
    expect(r.cards()[0]).toMatchObject({ id: first.id, seq: first.seq });
    expect(rows.map((p) => p.id)).toEqual([first.id, rows[1]!.id]);
    expect(rows[0]!.editedAt).toBeFalsy();
    expect(updated).toEqual([first.id, first.id]);
    expect(r.card().points).toEqual([
      "Pull request #1 is merged",
      "Pull request #2 is merged",
      "Pull request #3 is merged",
    ]);
  });

  it("older Milestones fold into Details once there are more than four points", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    for (const n of [1, 2, 3, 4, 5, 6]) r.bash(s.id, `gh pr merge ${n} --squash`);
    await r.trace.idle();
    expect(r.card().points).toHaveLength(4);
    expect(r.card().points.at(-1)).toBe("Pull request #6 is merged");
    expect(r.card().details).toContain("Pull request #1 is merged");
  });

  it("status follows the work: In progress, Needs you, then Done with a finish line that links back", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.bash(s.id, "gh pr merge 1 --squash");
    await r.trace.idle();
    expect(r.card().status).toBe("In progress");
    r.trace["onRequest"]({ id: "req1", sessionId: s.id, kind: "tool", payload: {} });
    await r.trace.idle();
    expect(r.card().status).toBe("Needs you");
    r.trace["onResolved"]("req1");
    await r.trace.idle();
    expect(r.card().status).toBe("In progress");
    r.turnEnd(s.id, "t1");
    await r.trace.idle();
    expect(r.card().status).toBe("Done");
    const cardRow = r.cards()[0]!;
    const finish = r.lines().filter((p) => p.id.endsWith(":done"));
    expect(finish).toHaveLength(1);
    expect(finish[0]).toMatchObject({ replyTo: cardRow.id, text: "Cleo finished: Ship the milestones" });
    expect(finish[0]!.seq).toBeGreaterThan(cardRow.seq);
  });

  it("a plan is Done when its last step ends the turn finished; the finish line is posted once", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.progress(s.id, "t1", ["One", "Two"], 1);
    await r.trace.idle();
    expect(r.card()).toMatchObject({ status: "In progress", points: ["Done: One", "Next: Two"] });
    r.turnEnd(s.id, "t1");
    await r.trace.idle();
    expect(r.card()).toMatchObject({ status: "Done", points: ["Done: One", "Done: Two"] });
    expect(r.lines().filter((p) => p.id.endsWith(":done"))).toHaveLength(1);
  });

  it("a plan with steps still open stays In progress when the turn ends", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.progress(s.id, "t1", ["One", "Two", "Three"], 1);
    r.turnEnd(s.id, "t1");
    await r.trace.idle();
    expect(r.card().status).toBe("In progress");
    expect(r.lines().filter((p) => p.id.endsWith(":done"))).toEqual([]);
  });

  it("Blocked when the turn fails or is stopped", async () => {
    for (const outcome of ["error", "stopped"] as const) {
      const r = rig();
      const s = r.chat("Cleo");
      r.turnStart(s.id, "t1");
      r.bash(s.id, "gh pr merge 1 --squash");
      r.turnEnd(s.id, "t1", outcome);
      await r.trace.idle();
      expect(r.card().status).toBe("Blocked");
    }
  });

  it("a question makes its own line, is the only thing that is not a quiet card update, and flips the card to Needs you", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    const posted: string[] = [];
    r.room.on("post", (row: { kind: string }) => posted.push(row.kind));
    r.turnStart(s.id, "t1");
    r.bash(s.id, "gh pr merge 1 --squash");
    await r.trace.idle();
    posted.length = 0;
    const payload = {
      input: { questions: [{ question: "Should I release it?", options: [{ label: "Yes" }, { label: "No" }] }] },
    };
    r.trace["onRequest"]({ id: "req9", sessionId: s.id, kind: "question", payload });
    await r.trace.idle();
    const lines = r.lines();
    expect(lines.filter((p) => p.kind === "needs")).toHaveLength(1);
    expect(posted).toEqual(["needs"]);
    expect(r.card().status).toBe("Needs you");
    expect(r.cards()).toHaveLength(1);
  });

  it("card updates never wake anyone: the card is posted and rewritten without a new post event", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    const kinds: string[] = [];
    r.room.on("post", () => kinds.push("post"));
    r.room.on("post-updated", () => kinds.push("updated"));
    r.turnStart(s.id, "t1");
    r.bash(s.id, "gh pr merge 1 --squash");
    r.bash(s.id, "gh pr merge 2 --squash");
    await r.trace.idle();
    expect(kinds).toEqual(["post", "updated"]);
  });

  it("a private Duck posts nothing", async () => {
    const r = rig(0, { isPrivate: () => true });
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.progress(s.id, "t1", ["A", "B"], 1);
    r.bash(s.id, "gh pr merge 1 --squash");
    r.turnEnd(s.id, "t1");
    await r.trace.idle();
    expect(r.lines()).toEqual([]);
  });

  it("a Task's Milestones go on its Task card, not on a card of their own", async () => {
    const lines: string[] = [];
    const r = rig(0, { task: { has: () => true, add: (_id, line) => (lines.push(line), true) } });
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.progress(s.id, "t1", ["One", "Two"], 1);
    r.bash(s.id, "gh pr merge 4 --squash");
    r.bash(s.id, "gh pr merge 4 --squash");
    await r.trace.idle();
    expect(lines).toEqual(["Done: One", "Pull request #4 is merged"]);
    expect(r.lines()).toEqual([]);
  });

  it("a Task's open plan step goes on its card as Next, and is cleared when the plan completes", async () => {
    const next: Array<string | null> = [];
    const r = rig(0, {
      task: { has: () => true, add: () => true, next: (_id, line) => (next.push(line), true) },
    });
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.progress(s.id, "t1", ["One", "Two"], 1);
    r.progress(s.id, "t1", ["One", "Two"], 1, 100);
    await r.trace.idle();
    expect(next[0]).toBe("Next: Two");
    expect(next.at(-1)).toBeNull();
  });

  it("chatter lines are still quiet in a solo Pond while the Milestone card is not", async () => {
    const r = rig(0);
    const s = r.chat("Cleo");
    expect(r.room.quietFor(r.project.id)).toBe(true);
    expect(r.room.agentPost(s, { kind: "working", text: "Cleo is working" })).toBeNull();
    r.turnStart(s.id, "t1");
    r.bash(s.id, "gh pr merge 1 --squash");
    await r.trace.idle();
    expect(r.cards()).toHaveLength(1);
  });

  it("a shared Pond gets the same one card", async () => {
    const r = rig(2);
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.bash(s.id, "gh pr merge 1 --squash");
    await r.trace.idle();
    expect(r.cards()).toHaveLength(1);
  });

  it("two requests of one person 10 minutes apart share a card; 40 minutes apart do not", async () => {
    const near = rig();
    const a = near.chat("Cleo");
    near.turnStart(a.id, "t1", "First thing", 12);
    near.bash(a.id, "gh pr merge 1 --squash", { ago: 10 });
    near.turnEnd(a.id, "t1", "done", 8);
    near.turnStart(a.id, "t2", "Second thing", 5);
    near.bash(a.id, "gh pr merge 2 --squash");
    await near.trace.idle();
    expect(near.cards()).toHaveLength(1);
    expect(near.card().points).toHaveLength(2);

    const far = rig();
    const b = far.chat("Cleo");
    const dir = far.store.getProject(far.project.id)!;
    expect(dir).toBeTruthy();
    far.turnStart(b.id, "t1", "First thing", 120);
    far.bash(b.id, "gh pr merge 1 --squash", { ago: 110 });
    far.turnEnd(b.id, "t1", "done", 100);
    await far.trace.idle();
    far.turnStart(b.id, "t2", "Second thing", 5);
    far.bash(b.id, "gh pr merge 2 --squash");
    await far.trace.idle();
    expect(far.cards()).toHaveLength(2);
  });

  it("a Room turn leaves no card (it speaks in the Room itself)", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    const log = new TimelineLog(rawDbForTests(r.store));
    log.append(s.id, {
      type: "turn.started",
      turnId: "t1",
      promptMessageId: "m",
      text: "go",
      at: isoAgo(5),
      room: true,
    } as any);
    r.bash(s.id, "gh pr merge 1 --squash");
    await r.trace.idle();
    expect(r.cards()).toEqual([]);
  });

  it("a model words each Milestone, checked by the Room voice; a refused wording falls back to the fixed one", async () => {
    const r = rig(0, {
      writers: (line) => [
        { write: async () => (line.includes("#1 ") ? "Merged 831a4d9 now" : "The login work is merged") },
      ],
    });
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.bash(s.id, "gh pr merge 1 --squash");
    r.bash(s.id, "gh pr merge 2 --squash");
    await r.trace.idle();
    expect(r.card().points).toEqual(["Pull request #1 is merged", "The login work is merged"]);
  });

  it("flag off: the card is plain text with its rendering, still one line updated in place", async () => {
    process.env.SQUEAK_ROOM_CARDS = "off";
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.bash(s.id, "gh pr merge 1 --squash");
    r.bash(s.id, "gh pr merge 2 --squash");
    await r.trace.idle();
    const [row] = r.cards();
    expect(r.cards()).toHaveLength(1);
    expect(row!.card).toBeNull();
    expect(row!.text).toContain("Pull request #2 is merged");
  });
});
