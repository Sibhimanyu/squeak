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
    /** The Task the Duck holds (default: one that records what it is given); `null`: the Duck holds none. */
    task?: {
      has(sessionId: string): boolean;
      add(sessionId: string, line: string): boolean;
      next?(sessionId: string, line: string | null): boolean;
    } | null;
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
  /** What the Duck's Task card was given: Milestone lines and the open step. */
  const given = { lines: [] as string[], next: [] as Array<string | null> };
  const onCard = {
    has: () => true,
    add: (_id: string, line: string) => (given.lines.push(line), true),
    next: (_id: string, line: string | null) => (given.next.push(line), true),
  };
  const trace = new RoomTrace({
    store,
    room,
    ...(opts.isPrivate ? { isPrivate: opts.isPrivate } : {}),
    ...(opts.writers ? { writers: opts.writers } : {}),
    ...(opts.task === undefined ? { task: onCard } : opts.task ? { task: opts.task } : {}),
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
    given,
    lines: () => store.roomPosts(project.id, { limit: 50 }),
  };
}

describe("Milestones go on the Duck's Task card (spec 29)", () => {
  const traces = (r: ReturnType<typeof rig>) => r.lines().filter((p) => p.id.startsWith("fb:trace:"));

  it("a plan step done mid-turn adds a line to the Task card and moves Next; nothing is posted", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.progress(s.id, "t1", ["PR 1", "PR 2", "PR 3"], 0);
    r.progress(s.id, "t1", ["PR 1", "PR 2", "PR 3"], 1);
    await r.trace.idle();
    expect(r.given.lines).toEqual(["Done: PR 1"]);
    expect(r.given.next.at(-1)).toBe("Next: PR 2");
    r.progress(s.id, "t1", ["PR 1", "PR 2", "PR 3"], 2);
    await r.trace.idle();
    expect(r.given.lines).toEqual(["Done: PR 1", "Done: PR 2"]);
    expect(r.lines()).toEqual([]);
  });

  it("a merged pull request and a release add lines to the same card, each once", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.bash(s.id, "gh pr merge 812 --squash");
    r.bash(s.id, "git tag v2.39.0 && git push origin v2.39.0");
    r.bash(s.id, "git push origin main");
    r.bash(s.id, "gh pr merge 812 --squash");
    await r.trace.idle();
    expect(r.given.lines).toEqual([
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
    expect(r.given.lines).toEqual([]);
  });

  it("a Duckling's merge lands on its parent Duck's card, and the Room never names the Duckling", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.bash(s.id, "git push origin main");
    r.bash(s.id, "gh pr merge 77 --squash", { parent: "toolu-agent" });
    await r.trace.idle();
    expect(r.given.lines).toContain("Pull request #77 is merged");
    for (const p of r.lines()) expect(p.text.toLowerCase()).not.toContain("duckling");
  });

  it("a Milestone after the turn ended still lands on the card while the Duck holds the Task", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.turnEnd(s.id, "t1");
    r.bash(s.id, "gh pr merge 78 --squash", { parent: "toolu-agent" });
    await r.trace.idle();
    expect(r.given.lines).toEqual(["Pull request #78 is merged"]);
  });

  it("with no Task to put them on, Milestones leave no standalone `fb:trace:` post and no finish line, ending or not", async () => {
    const r = rig(0, { task: null });
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.progress(s.id, "t1", ["A", "B"], 1);
    r.progress(s.id, "t1", ["A", "B"], 1, 100);
    r.bash(s.id, "gh pr merge 1 --squash");
    r.turnEnd(s.id, "t1");
    await r.trace.idle();
    expect(traces(r)).toEqual([]);
    expect(r.lines()).toEqual([]);
  });

  it("a question makes its own line, the only thing this posts", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    const posted: string[] = [];
    r.room.on("post", (row: { kind: string }) => posted.push(row.kind));
    r.turnStart(s.id, "t1");
    r.bash(s.id, "gh pr merge 1 --squash");
    await r.trace.idle();
    const payload = {
      input: { questions: [{ question: "Should I release it?", options: [{ label: "Yes" }, { label: "No" }] }] },
    };
    r.trace["onRequest"]({ id: "req9", sessionId: s.id, kind: "question", payload });
    await r.trace.idle();
    expect(r.lines().filter((p) => p.kind === "needs")).toHaveLength(1);
    expect(posted).toEqual(["needs"]);
  });

  it("a private Duck leaves nothing", async () => {
    const r = rig(0, { isPrivate: () => true });
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.progress(s.id, "t1", ["A", "B"], 1);
    r.bash(s.id, "gh pr merge 1 --squash");
    r.turnEnd(s.id, "t1");
    await r.trace.idle();
    expect(r.lines()).toEqual([]);
    expect(r.given.lines).toEqual([]);
  });

  it("a Task's open plan step goes on its card as Next, and is cleared when the plan completes", async () => {
    const r = rig();
    const s = r.chat("Cleo");
    r.turnStart(s.id, "t1");
    r.progress(s.id, "t1", ["One", "Two"], 1);
    r.progress(s.id, "t1", ["One", "Two"], 1, 100);
    await r.trace.idle();
    expect(r.given.next[0]).toBe("Next: Two");
    expect(r.given.next.at(-1)).toBeNull();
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
    expect(r.given.lines).toEqual(["Pull request #1 is merged", "The login work is merged"]);
  });
});
