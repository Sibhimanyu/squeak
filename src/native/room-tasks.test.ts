/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are read loosely in tests */
import { reconcile } from "./work-test-support.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleMcpMessage } from "./agent-tools.js";
import { composeForTest } from "../test-support/compose.js";
import { Room } from "./room.js";
import { Decider, type DeciderModelPort } from "./decider.js";
import {
  asksForTask,
  RoomTasks,
  stripTaskPhrase,
  TaskError,
  type RoomTask,
  type RoomTasksOptions,
} from "./room-tasks.js";
import { NativeStore, taskFromJobData } from "./store.js";
import { SUGGEST_QUIET_MS } from "./task-suggester.js";
import { TimelineLog } from "./timeline-log.js";
import type { SessionRow } from "./types.js";
import { rawDbForTests } from "./store-test-support.js";

/** A Duck's briefing without its how-to-work tail, so these tests read the Task text itself. */
const unbrief = (t: string): string => t.replace(/\n\nHow to work this task:(\n- [^\n]*)+/, "");

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!();
});

/** The Task once its routing has landed (the decider runs after the Task is made). */
async function settled(r: { tasks: RoomTasks }, t: RoomTask): Promise<RoomTask> {
  await r.tasks.routed(t.id);
  return r.tasks.get(t.id)!.task;
}

const iso = (minAgo: number): string => new Date(Date.now() - minAgo * 60_000).toISOString();

function rig(
  opts: {
    call?: (i: any) => Promise<string>;
    enabled?: () => boolean;
    timeoutMs?: number;
    rules?: { askBeforeStarting: boolean; maxWorkingDucks: number };
    extra?: Partial<RoomTasksOptions>;
  } = {},
) {
  // The Pond's start rules; most tests below are about Go, so they ask before starting.
  const rules = opts.rules ?? { askBeforeStarting: true, maxWorkingDucks: 4 };
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobs-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const chat = (title: string): SessionRow =>
    store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
  const room = new Room({ store, ownerName: () => "Sam" });
  const sent: Array<{ id: string; text: string }> = [];
  const made: SessionRow[] = [];
  const calls: string[] = [];
  const tasks = new RoomTasks({
    store,
    room,
    send: async (id, text) => void sent.push({ id, text: unbrief(text) }),
    newThread: async (_p, text, title) => {
      const s = chat(title);
      made.push(s);
      calls.push(unbrief(text));
      return s;
    },
    settings: () => rules,
    call: opts.call ?? (async () => NO),
    ...(opts.enabled ? { enabled: opts.enabled } : {}),
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    ...opts.extra,
  });
  const log = new TimelineLog(rawDbForTests(store));
  const turn = (
    s: SessionRow,
    turnId: string,
    text: string,
    minAgo: number,
    end?: { minAgo: number; reply?: string; outcome?: "done" | "failed" | "stopped" },
  ) => {
    log.append(s.id, { type: "turn.started", turnId, promptMessageId: "m", text, at: iso(minAgo) } as any);
    if (end) {
      if (end.reply)
        log.append(s.id, {
          type: "reply.done",
          turnId,
          messageId: `r-${turnId}`,
          text: end.reply,
          at: iso(end.minAgo),
        });
      log.append(s.id, { type: "turn.ended", turnId, outcome: end.outcome ?? "done", at: iso(end.minAgo) } as any);
    }
  };
  const say = (text: string) => room.personPost(project.id, text);
  return { store, project, chat, room, tasks, sent, made, calls, log, turn, say, rules, pid: project.id };
}

/** Fake timers for the suggester's pause; `pause` lets the quiet window end and the one model call finish. */
function usePauses() {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-12-08T10:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}
const pause = async (r: { tasks: RoomTasks }, ms = SUGGEST_QUIET_MS + 1_000): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await r.tasks.idle();
};
const answer = (title: string, text: string, carries: number[]): string =>
  JSON.stringify({ task: true, title, text, carries });
const NO = '{"task":false,"title":"","text":"","carries":[]}';
/** The proposed Tasks of the Pond (live and dropped). */
const proposed = (r: ReturnType<typeof rig>) => r.tasks.list(r.pid).filter((t) => t.proposed);

describe("the Task suggester through RoomTasks", () => {
  usePauses();

  it("makes a suggested Task from a model yes, and none from a no, a failure or a timeout", async () => {
    const yes = rig({ call: async () => answer("Fix layout spacing", "Fix the spacing in the layout builder", [1]) });
    yes.tasks.attach(yes.room as any);
    const seen: RoomTask[] = [];
    yes.tasks.on("task", (f) => seen.push(f.task));
    const post = yes.say("hey can someone fix the spacing in the layout builder");
    await pause(yes);
    expect(yes.tasks.list(yes.pid)).toMatchObject([
      {
        messageId: post.id,
        text: "Fix the spacing in the layout builder",
        title: "Fix layout spacing",
        state: "waiting",
        proposed: true,
        suggestionVersion: 1,
        carries: { count: 1, from: [{ name: "Sam", kind: "owner" }] },
      },
    ]);
    expect(seen.length).toBeGreaterThanOrEqual(2);

    for (const call of [
      async () => NO,
      async () => {
        throw new Error("offline");
      },
      async () => "garbage",
      () => new Promise<string>(() => {}),
    ]) {
      const r = rig({ call, timeoutMs: 20 });
      r.tasks.attach(r.room as any);
      r.say("please fix the spacing in the layout builder");
      await pause(r, SUGGEST_QUIET_MS + 1_000);
      expect(r.tasks.list(r.pid)).toEqual([]);
    }
  });

  it("skips small talk, rate-limits, and honours the flag; a manual Task still works", async () => {
    const asked: string[] = [];
    const r = rig({
      call: async (i) => {
        asked.push(i.prompt);
        return NO;
      },
    });
    r.tasks.attach(r.room as any);
    r.say("hello there");
    r.say("thanks");
    await pause(r);
    expect(asked).toHaveLength(0);
    r.say("fix login");
    await pause(r);
    expect(asked).toHaveLength(1);
    for (let i = 0; i < 40; i++) {
      r.say(`please look at thing number ${i} now`);
      await pause(r);
    }
    expect(asked.length).toBeLessThanOrEqual(30);

    let on = false;
    const off = rig({ call: async () => answer("Fix it", "Fix it now", [1]), enabled: () => on });
    off.tasks.attach(off.room as any);
    const post = off.say("please fix the login redirect bug");
    await pause(off);
    expect(off.tasks.list(off.pid)).toEqual([]);
    const manual = off.tasks.fromMessage(off.pid, post.id);
    expect(manual).toMatchObject({ state: "waiting", text: "please fix the login redirect bug" });
    expect(() => off.tasks.fromMessage(off.pid, post.id)).toThrow(/already a task/);
    on = true;
  });

  it("three messages forming one request make one proposed Task that carries all three", async () => {
    const r = rig({
      call: async () =>
        answer(
          "Cache the export dialog",
          "Cache the layout so the export dialog opens fast on big projects",
          [1, 2, 3],
        ),
    });
    r.tasks.attach(r.room as any);
    r.say("the export dialog is slow to open");
    r.say("it hangs on big projects");
    const last = r.say("someone should cache the layout for it");
    await pause(r);
    const all = r.tasks.list(r.pid);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      proposed: true,
      messageId: last.id,
      title: "Cache the export dialog",
      suggestionVersion: 1,
      carries: { count: 3, from: [{ name: "Sam", kind: "owner" }] },
    });
    expect(all[0]!.discussion.map((m) => m.text)).toEqual([
      "the export dialog is slow to open",
      "it hangs on big projects",
      "someone should cache the layout for it",
    ]);
  });

  it("waits for the quiet window: nothing is asked while people keep posting", async () => {
    const asked: string[] = [];
    const r = rig({
      call: async (i) => {
        asked.push(i.prompt);
        return NO;
      },
    });
    r.tasks.attach(r.room as any);
    r.say("the export dialog is slow to open");
    await pause(r, SUGGEST_QUIET_MS - 5_000);
    r.say("it hangs on big projects too");
    await pause(r, SUGGEST_QUIET_MS - 5_000);
    expect(asked).toHaveLength(0);
    await pause(r, 6_000);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("it hangs on big projects too");
  });

  it("a clear order needs no pause", async () => {
    const r = rig({ call: async () => answer("Write notes", "Write a text file called notes", [1]) });
    r.tasks.attach(r.room as any);
    r.say("write a text file called notes");
    await r.tasks.idle();
    expect(proposed(r)).toHaveLength(1);
  });

  it("continued discussion revises the same Task (version 2) instead of making another", async () => {
    let n = 0;
    const r = rig({
      call: async () =>
        ++n === 1
          ? answer("Cache export dialog", "Cache the layout for the export dialog", [1, 2])
          : answer("Cache export dialog", "Cache the layout for the export dialog, and warm it at startup", [1, 2, 3]),
    });
    r.tasks.attach(r.room as any);
    r.say("the export dialog is slow to open");
    r.say("someone should cache the layout for it");
    await pause(r);
    const first = proposed(r);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ suggestionVersion: 1, carries: { count: 2 } });
    r.say("and warm that cache at startup too");
    await pause(r);
    const now = proposed(r);
    expect(now).toHaveLength(1);
    expect(now[0]!.id).toBe(first[0]!.id);
    expect(now[0]).toMatchObject({
      suggestionVersion: 2,
      text: "Cache the layout for the export dialog, and warm it at startup",
      carries: { count: 3 },
    });
    expect(now[0]!.discussion).toHaveLength(3);
  });

  it("Goes to follows the revised text", async () => {
    let n = 0;
    const r = rig({
      call: async () =>
        ++n === 1
          ? answer("Rework billing retries", "Retry failed billing webhook events", [1])
          : answer("Fix layout spacing", "Fix the layout builder spacing", [1, 2]),
    });
    const billing = r.chat("Billing webhook");
    r.turn(billing, "b1", "retry failed billing webhook events", 30, { minAgo: 20, reply: "Done." });
    const layout = r.chat("Layout builder");
    r.turn(layout, "l1", "refactor the layout builder grid", 30, { minAgo: 20, reply: "Done." });
    r.tasks.attach(r.room as any);
    r.say("please retry failed billing webhook events");
    await pause(r);
    const id = proposed(r)[0]!.id;
    await r.tasks.routed(id);
    expect(r.tasks.get(id)!.task.suggestion?.sessionId).toBe(billing.id);
    r.say("actually fix the layout builder spacing instead");
    await pause(r);
    await r.tasks.routed(id);
    expect(proposed(r)).toHaveLength(1);
    expect(r.tasks.get(id)!.task.suggestion?.sessionId).toBe(layout.id);
  });

  it("thread comments and @mentions are never suggested", async () => {
    const asked: string[] = [];
    const r = rig({
      call: async (i) => {
        asked.push(i.prompt);
        return answer("Do it", "Fix the spacing in the layout builder", [1]);
      },
    });
    const mk = (name: string) => {
      const s = r.chat(name);
      const d = r.store.createDuck({ projectId: r.pid, name });
      r.store.attachSessionToDuck(d.id, s.id);
      return s;
    };
    const pip = mk("Pip");
    r.tasks.attach(r.room as any);
    const card = r.room.agentPost(pip, { kind: "plan", text: "Plan: fix the bar", detail: "Steps" })!;
    r.room.personPost(r.pid, "please keep the old header and the footer", "room", undefined, card.id);
    r.room.personPost(r.pid, "@Pip check the spacing in the layout builder please");
    await pause(r);
    expect(asked).toHaveLength(0);
    expect(proposed(r)).toHaveLength(0);
  });

  it("after Drop the same topic is quiet; a different request is suggested again", async () => {
    let n = 0;
    const r = rig({
      call: async () =>
        ++n <= 2
          ? answer("Fix layout spacing", "Fix the spacing in the layout builder", [1])
          : answer("Rename onboarding", "Rename the onboarding screen copy to match the new brand", [3]),
    });
    r.tasks.attach(r.room as any);
    r.say("please fix the spacing in the layout builder");
    await pause(r);
    const sug = proposed(r)[0]!;
    await r.tasks.act(r.pid, sug.id, { action: "drop" });
    expect(r.tasks.get(sug.id)!.task.state).toBe("dropped");
    await vi.advanceTimersByTimeAsync(5_000);
    r.say("yes the spacing in the layout builder is off");
    await pause(r);
    expect(proposed(r)).toHaveLength(1);
    expect(r.tasks.get(sug.id)!.task.state).toBe("dropped");
    expect(n).toBe(2);
    r.say("rename the onboarding screen copy to match the new brand");
    await pause(r);
    const live = proposed(r).filter((t) => t.state === "waiting");
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ title: "Rename onboarding", suggestionVersion: 1 });
  });

  it("'make it a task' with an open Suggestion takes that Suggestion up instead of making a second Task", async () => {
    const r = rig({
      call: async () => answer("Cache export dialog", "Cache the layout for the export dialog", [1, 2]),
    });
    r.tasks.attach(r.room as any);
    r.say("the export dialog is slow to open");
    const anchor = r.say("someone should cache the layout for it");
    await pause(r);
    expect(proposed(r)).toHaveLength(1);
    const id = proposed(r)[0]!.id;
    r.say("make it a task");
    const all = r.tasks.list(r.pid);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      id,
      messageId: anchor.id,
      state: "waiting",
      text: "Cache the layout for the export dialog",
    });
    expect(all[0]!.proposed).toBeUndefined();
    // The conversation is cut at the Task: later talk starts a new one, and the pause asks nothing about the old messages.
    await pause(r);
    expect(r.tasks.list(r.pid)).toHaveLength(1);
  });
});

describe("matching", () => {
  it("ranks the related thread first with a reason; a weak match suggests nothing", async () => {
    const r = rig();
    const layout = r.chat("Layout builder");
    const billing = r.chat("Billing webhook");
    r.turn(layout, "t1", "refactor the layout builder grid", 30, { minAgo: 10, reply: "Grid refactored. Done." });
    r.turn(billing, "t2", "retry failed stripe events", 50, { minAgo: 40, reply: "Retries added." });
    const post = r.say("make the layout builder spacing consistent");
    const task = await settled(r, r.tasks.fromMessage(r.pid, post.id));
    expect(task.suggestion).toMatchObject({ sessionId: layout.id, title: "Layout builder", state: "idle" });
    expect(task.suggestion!.reason).toMatch(/^related to .*layout.* work$/);
    expect(task.candidates ?? []).not.toContainEqual(expect.objectContaining({ sessionId: layout.id }));

    const weak = await settled(r, r.tasks.fromMessage(r.pid, r.say("rename the onboarding screen copy").id));
    expect(weak.suggestion).toBeUndefined();
  });

  it("marks a working thread", async () => {
    const r = rig();
    const s = r.chat("Webcam view");
    r.store.setStatus(s.id, "working");
    const task = await settled(r, r.tasks.fromMessage(r.pid, r.say("polish the webcam view framing").id));
    expect(task.suggestion).toMatchObject({ sessionId: s.id, state: "working" });
    expect(task.suggestion!.reason).toContain("webcam");
  });
});

describe("actions", () => {
  async function act(r: ReturnType<typeof rig>, id: string, body: Record<string, unknown>) {
    return r.tasks.act(r.pid, id, body);
  }
  const code = async (p: Promise<unknown>) =>
    p.then(
      () => 0,
      (e) => (e instanceof TaskError ? e.status : -1),
    );

  it("go sends the text as a new turn to the suggestion and hands it over; a second action is a 409", async () => {
    const r = rig();
    const s = r.chat("Layout builder");
    const task = r.tasks.fromMessage(r.pid, r.say("fix the layout builder spacing").id);
    const done = await act(r, task.id, { action: "go" }); // waits for the routing
    expect(done).toMatchObject({ state: "working", handedTo: { sessionId: s.id, newThread: false } });
    expect(r.sent).toEqual([{ id: s.id, text: "fix the layout builder spacing" }]);
    expect(await code(act(r, task.id, { action: "go" }))).toBe(409);
    expect(await code(act(r, "task:none", { action: "go" }))).toBe(404);
  });

  it("go needs a thread; a named one wins; a bad action or key is 400", async () => {
    const r = rig();
    const other = r.chat("Other");
    const task = r.tasks.fromMessage(r.pid, r.say("rename the onboarding screen copy").id);
    expect(await code(act(r, task.id, { action: "go" }))).toBe(409);
    expect(await code(act(r, task.id, { action: "fly" }))).toBe(400);
    expect(await code(act(r, task.id, { action: "go", extra: 1 }))).toBe(400);
    expect(await code(act(r, task.id, { action: "drop", sessionId: "x" }))).toBe(400);
    expect((await act(r, task.id, { action: "go", sessionId: other.id })).handedTo?.sessionId).toBe(other.id);
  });

  it("new starts a thread with the job text; drop is final", async () => {
    const r = rig();
    const task = r.tasks.fromMessage(r.pid, r.say("add a dark mode toggle to settings").id);
    const handed = await act(r, task.id, { action: "new" });
    expect(handed).toMatchObject({ state: "working", handedTo: { newThread: true, sessionId: r.made[0]!.id } });
    expect(r.calls).toEqual(["add a dark mode toggle to settings"]);
    const other = r.tasks.fromMessage(r.pid, r.say("remove the old banner from home").id);
    expect((await act(r, other.id, { action: "drop" })).state).toBe("dropped");
    expect(await code(act(r, other.id, { action: "new" }))).toBe(409);
    expect(r.made).toHaveLength(1);
  });

  it("follows the handed turn: working, then done with the outcome sentence", async () => {
    const r = rig();
    r.tasks.attach(r.room as any);
    const s = r.chat("Layout builder");
    const task = r.tasks.fromMessage(r.pid, r.say("fix the layout builder spacing").id);
    await act(r, task.id, { action: "go" });
    const status = () => r.tasks.get(task.id)!.task;
    expect(status().state).toBe("working");
    r.turn(s, "u1", "fix the layout builder spacing", 0);
    reconcile(r.tasks, r.store, status());
    expect(status()).toMatchObject({ state: "working", handedTo: { turnId: `${s.id}:u1` } });
    r.log.append(s.id, {
      type: "reply.done",
      turnId: "u1",
      messageId: "r1",
      text: "Spacing is fixed. Tests pass.",
      at: iso(0),
    });
    r.log.append(s.id, { type: "turn.ended", turnId: "u1", outcome: "done", at: iso(0) } as any);
    reconcile(r.tasks, r.store, status());
    expect(status()).toMatchObject({ state: "done", result: "Spacing is fixed." });

    const f = rig();
    const t = f.chat("Uploader");
    const j = f.tasks.fromMessage(f.pid, f.say("fix the uploader retry").id);
    await f.tasks.act(f.pid, j.id, { action: "go" });
    f.turn(t, "x", "fix the uploader retry", 0, { minAgo: 0, outcome: "failed" });
    reconcile(f.tasks, f.store, f.tasks.get(j.id)!.task);
    expect(f.tasks.get(j.id)!.task.state).toBe("blocked");
  });

  it("claims: ask, allow hands over, deny keeps the job; a claim never starts work", async () => {
    const r = rig();
    const a = r.chat("Layout builder");
    const b = r.chat("Other");
    const task = r.tasks.fromMessage(r.pid, r.say("fix the layout builder spacing").id);
    const claimed = r.tasks.claim(a, r.pid, task.id, "10 min");
    expect(claimed.claim).toMatchObject({ sessionId: a.id, eta: "10 min", status: "asking" });
    expect(r.sent).toEqual([]);
    expect(() => r.tasks.claim(b, r.pid, task.id)).toThrow(/already asked/);
    expect(() => r.tasks.claim(a, r.pid, task.id)).toThrow(/already asked/);
    expect(r.tasks.openFor(r.pid, b)).toEqual([]);

    const denied = await act(r, task.id, { action: "deny" });
    expect(denied).toMatchObject({ state: "waiting", claim: { status: "denied" } });
    expect(await code(act(r, task.id, { action: "deny" }))).toBe(409);
    expect(await code(act(r, task.id, { action: "allow" }))).toBe(409);
    // The body is checked before the claim: a bad place or trim is a 400 even with no Duck asking.
    expect(await code(act(r, task.id, { action: "allow", place: { kind: "x" } }))).toBe(400);
    expect(await code(act(r, task.id, { action: "allow", messageIds: ["nope"] }))).toBe(400);
    expect(() => r.tasks.claim(a, r.pid, task.id)).toThrow(/said no/);
    expect(r.tasks.claim(b, r.pid, task.id).claim).toMatchObject({ sessionId: b.id, status: "asking" });
    const allowed = await act(r, task.id, { action: "allow" });
    expect(allowed).toMatchObject({ state: "working", handedTo: { sessionId: b.id }, claim: { status: "allowed" } });
    expect(r.sent).toEqual([{ id: b.id, text: "fix the layout builder spacing" }]);
  });
});

describe("tools and routes", () => {
  async function server() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobs-srv-"));
    const tokenPath = path.join(dir, "hook-token");
    const {
      store,
      host,
      server: srv,
    } = composeForTest({
      dir,
      tokenPath,
      heartbeatMs: 40,
      // gitUser given: settings never spawn a sync, load-sensitive `git config` for the branch prefix.
      workspaces: { squeakRoot: path.join(dir, "ws"), gitUser: "tester" },
    });
    const port = await srv.start();
    open.push(async () => {
      await srv.stop();
      await host.stop();
    });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "jobs-pond-"));
    const project = store.createProject({ name: "app", rootPath: root, defaultBranch: "main", kind: "folder" });
    // These tests are about Go and claims; the start-at-once routes below turn this off over HTTP.
    store.saveProjectSettings({ ...store.getProjectSettings(project.id), askBeforeStarting: true });
    const chat = (title: string): SessionRow =>
      store.createSession({ cwd: root, agent: "claude", model: "m", permissionMode: "default", title });
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const call = (method: string, url: string, body?: unknown) =>
      fetch(`http://127.0.0.1:${port}${url}`, {
        method,
        headers: { "x-squeak-token": token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    return { store, srv, project, chat, call, host };
  }

  it("lists jobs on the page, takes the actions over HTTP, and 409s a stale one", async () => {
    const h = await server();
    const s = h.chat("Layout builder");
    const post = h.srv.room.personPost(h.project.id, "fix the layout builder spacing");
    const base = `/native/projects/${h.project.id}/room`;
    expect((await h.call("POST", `${base}/tasks`, { messageId: post.id, x: 1 })).status).toBe(400);
    expect((await h.call("POST", `${base}/tasks`, { messageId: "nope" })).status).toBe(404);
    const made = await h.call("POST", `${base}/tasks`, { messageId: post.id });
    expect(made.status).toBe(201);
    const task = ((await made.json()) as any).task;
    await h.srv.tasks.routed(task.id);
    const routed = h.srv.tasks.get(task.id)!.task;
    expect(routed.suggestion!.sessionId).toBe(s.id);
    expect(((await (await h.call("GET", base)).json()) as any).tasks).toHaveLength(1);
    const dis = await h.call("POST", `${base}/tasks/${encodeURIComponent(task.id)}`, { action: "drop" });
    expect(((await dis.json()) as any).task.state).toBe("dropped");
    expect((await h.call("POST", `${base}/tasks/${encodeURIComponent(task.id)}`, { action: "go" })).status).toBe(409);
  });

  it("Pond settings: Ask before starting is off and the limit is 4 until set; bad values are 400", async () => {
    const h = await server();
    const url = `/native/projects/${h.project.id}/settings`;
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), "jobs-pond-"));
    const other = h.store.createProject({ name: "two", rootPath: fresh, defaultBranch: "main", kind: "folder" });
    const first = (await (await h.call("GET", `/native/projects/${other.id}/settings`)).json()) as any;
    expect(first.effective).toMatchObject({ askBeforeStarting: false, maxWorkingDucks: 4 });
    const set = (await (await h.call("PATCH", url, { askBeforeStarting: false, maxWorkingDucks: 2 })).json()) as any;
    expect(set.effective).toMatchObject({ askBeforeStarting: false, maxWorkingDucks: 2 });
    expect(set.settings).toMatchObject({ askBeforeStarting: false, maxWorkingDucks: 2 });
    for (const bad of [0, 1.5, "many", 51, -1]) {
      expect((await h.call("PATCH", url, { maxWorkingDucks: bad })).status).toBe(400);
    }
    const reset = (await (
      await h.call("PATCH", url, { maxWorkingDucks: null, askBeforeStarting: null })
    ).json()) as any;
    expect(reset.effective).toMatchObject({ askBeforeStarting: false, maxWorkingDucks: 4 });
  });

  it("a routed Task starts over HTTP without Go, waits at the limit, and Ask before starting restores Go", async () => {
    const h = await server();
    const sent: Array<{ id: string; text: string }> = [];
    (h.host as any).send = async (id: string, text: string) => void sent.push({ id, text: unbrief(text) });
    const a = h.chat("Layout builder");
    const b = h.chat("Billing webhook");
    for (const [s, past] of [
      [a, "refactor the layout builder grid"],
      [b, "retry failed billing webhook events"],
    ] as const) {
      const log = new TimelineLog(rawDbForTests(h.store));
      log.append(s.id, { type: "turn.started", turnId: "old", promptMessageId: "m", text: past, at: iso(30) } as any);
      log.append(s.id, { type: "reply.done", turnId: "old", messageId: "r", text: "Done.", at: iso(20) });
      log.append(s.id, { type: "turn.ended", turnId: "old", outcome: "done", at: iso(20) } as any);
    }
    const base = `/native/projects/${h.project.id}`;
    await h.call("PATCH", `${base}/settings`, { askBeforeStarting: false, maxWorkingDucks: 1 });
    const make = async (text: string) => {
      const post = h.srv.room.personPost(h.project.id, text);
      const made = (await (await h.call("POST", `${base}/room/tasks`, { messageId: post.id })).json()) as any;
      await h.srv.tasks.idle();
      return made.task.id as string;
    };
    const state = (id: string) => h.srv.tasks.get(id)!.task.state;
    const t1 = await make("fix the layout builder spacing");
    const t2 = await make("fix the billing webhook retry");
    expect([state(t1), state(t2)]).toEqual(["working", "waiting"]);
    expect(sent.map((x) => x.id)).toEqual([a.id]);
    // Raising the limit over HTTP lets the one in line start.
    await h.call("PATCH", `${base}/settings`, { maxWorkingDucks: 2 });
    await h.srv.tasks.idle();
    expect(state(t2)).toBe("working");
    expect(sent.map((x) => x.id)).toEqual([a.id, b.id]);

    await h.call("PATCH", `${base}/settings`, { askBeforeStarting: true });
    const c = h.chat("Uploader");
    void c;
    const t3 = await make("also fix the layout builder grid on mobile");
    expect(state(t3)).toBe("waiting");
    const go = await h.call("POST", `${base}/room/tasks/${encodeURIComponent(t3)}`, { action: "go" });
    expect(((await go.json()) as any).task.state).toBe("working");
  });

  it("streams a job frame", async () => {
    const h = await server();
    const res = await h.call("GET", `/native/projects/${h.project.id}/room/stream`);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const until = async (needle: string) => {
      while (!buf.includes(needle)) {
        const { value, done } = await reader.read();
        if (done) throw new Error("stream ended");
        buf += dec.decode(value);
      }
    };
    await until("event: hello");
    const post = h.srv.room.personPost(h.project.id, "add a dark mode toggle");
    h.srv.tasks.fromMessage(h.project.id, post.id);
    await until("event: task");
    expect(buf).toContain('"state":"waiting"');
    await reader.cancel();
  });

  it("open_jobs lists what fits and claim_job only asks", async () => {
    const h = await server();
    const s = h.chat("Layout builder");
    const post = h.srv.room.personPost(h.project.id, "fix the layout builder spacing");
    const task = h.srv.tasks.fromMessage(h.project.id, post.id);
    const tool = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await handleMcpMessage((h.srv as any).tools, s.id, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      });
      return (res as any).result as { content: { text: string }[]; isError?: boolean };
    };
    const listed = await tool("open_jobs");
    expect(listed.content[0]!.text).toContain(task.id);
    const claimed = await tool("claim_job", { jobId: task.id, eta: "5 min" });
    expect(claimed.isError).toBeFalsy();
    expect(h.srv.tasks.get(task.id)!.task).toMatchObject({
      state: "waiting",
      claim: { status: "asking", eta: "5 min" },
    });
    expect((await tool("claim_job", { jobId: task.id })).isError).toBe(true);
    expect((await tool("claim_job", {})).isError).toBe(true);
  });
});

describe("tasks", () => {
  const ago = (r: ReturnType<typeof rig>, id: string, ms: number) =>
    rawDbForTests(r.store).prepare("UPDATE room_posts SET at=at-? WHERE id=?").run(ms, id);

  it("recognises 'make it a task' and its close variants, not a negation or a question about it", () => {
    for (const t of [
      "make it a task",
      "Make this a task.",
      "ok let's make that a task!",
      "can you make this into a task?",
      "turn this into a task please",
      "make a task of it",
      "fix the bar, make it a task",
    ]) {
      expect(asksForTask(t), t).toBe(true);
    }
    for (const t of [
      "don't make it a task",
      "no need to make this a task yet",
      "should we make it a task?",
      "the task list looks fine",
      "make a note",
    ]) {
      expect(asksForTask(t), t).toBe(false);
    }
    expect(stripTaskPhrase("please make this a task")).toBe("");
    expect(stripTaskPhrase("fix the bar and the nav, make it a task")).toBe("fix the bar and the nav");
  });

  it("the phrase makes a Task from the discussion since the previous Task, even with the check switched off", () => {
    const r = rig({ enabled: () => false });
    r.tasks.attach(r.room as any);
    r.say("the layout builder spacing is off on mobile");
    r.say("also the gap under the title is too big");
    const first = r.say("make it a task");
    const [t1] = r.tasks.list(r.pid);
    expect(t1).toMatchObject({
      messageId: first.id,
      state: "waiting",
      title: "also the gap under the title is too big",
    });
    expect(t1!.proposed).toBeUndefined();
    expect(t1!.discussion.map((m) => m.text)).toEqual([
      "the layout builder spacing is off on mobile",
      "also the gap under the title is too big",
      "make it a task",
    ]);
    r.say("now the settings page needs a dark mode toggle");
    r.say("add a dark mode toggle to settings, make this a task");
    const tasks = r.tasks.list(r.pid);
    expect(tasks).toHaveLength(2);
    // Made in the same millisecond, the list order is by id: pick the second by its text.
    const second = tasks.find((t) => t.id !== t1!.id)!;
    expect(second).toMatchObject({
      text: "add a dark mode toggle to settings",
      title: "add a dark mode toggle to settings",
    });
    expect(second.discussion.map((m) => m.text)).toEqual([
      "now the settings page needs a dark mode toggle",
      "add a dark mode toggle to settings, make this a task",
    ]);
  });

  it("the discussion is capped at the last 2 hours", () => {
    const r = rig();
    const old = r.say("an old thought about the footer");
    ago(r, old.id, 3 * 3_600_000);
    r.say("fresh thought about the header");
    const t = r.tasks.fromMessage(r.pid, r.say("fix the header").id);
    expect(t.discussion.map((m) => m.text)).toEqual(["fresh thought about the header", "fix the header"]);
  });

  it("a suggestion nobody took up does not cut the discussion; taking it up makes it a Task", async () => {
    const r = rig({ call: async () => answer("Fix layout spacing", "Fix the spacing in the layout builder", [2]) });
    r.tasks.attach(r.room as any);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    r.say("context first about the layout builder");
    const sug = r.say("please fix the spacing in the layout builder");
    await pause(r);
    vi.useRealTimers();
    expect(r.tasks.list(r.pid).find((t) => t.messageId === sug.id)).toMatchObject({
      proposed: true,
      state: "waiting",
    });
    r.say("something else to do with the footer, make it a task");
    const made = r.tasks.list(r.pid).find((t) => !t.proposed)!;
    expect(made.discussion.map((m) => m.text)[0]).toBe("context first about the layout builder");
    expect(r.tasks.fromMessage(r.pid, sug.id).proposed).toBeUndefined();
  });

  describe("a phrase and the suggestion before it", () => {
    usePauses();
    const suggest = () => rig({ call: async () => answer("Write hi file", "Write a text file saying hi", [1]) });

    it("'make that a task' takes up the open suggestion instead of making a second Task", async () => {
      const r = suggest();
      r.tasks.attach(r.room as any);
      const sug = r.say("write a text file saying hi");
      await pause(r);
      expect(r.tasks.list(r.pid)).toHaveLength(1);
      r.say("make that a task");
      const all = r.tasks.list(r.pid);
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ messageId: sug.id, state: "waiting" });
      expect(all[0]!.proposed).toBeUndefined();
    });

    it("the same when the phrase comes from a Cliq member's inbound post", async () => {
      const r = suggest();
      r.tasks.attach(r.room as any);
      const sug = r.say("write a text file saying hi");
      await pause(r);
      r.room.post({
        projectId: r.pid,
        author: { kind: "person", id: "m-acct-o1-u1", name: "Ana" },
        kind: "message",
        level: "room",
        text: "make that a task",
        id: "mx:cliq:m2",
      });
      const all = r.tasks.list(r.pid);
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ messageId: sug.id });
      expect(all[0]!.proposed).toBeUndefined();
    });

    it("a phrase with its own work makes a new Task and the older suggestion is dropped as covered", async () => {
      const r = suggest();
      r.tasks.attach(r.room as any);
      const sug = r.say("write a text file saying hi");
      await pause(r);
      const phrase = r.say("add a dark mode toggle to settings, make it a task");
      const all = r.tasks.list(r.pid);
      const made = all.find((t) => t.messageId === phrase.id)!;
      const old = all.find((t) => t.messageId === sug.id)!;
      expect(made.state).toBe("waiting");
      expect(old.state).toBe("dropped");
      expect(old.coveredBy).toEqual({ taskId: made.id, title: made.title });
    });

    it("a Task made by hand from the discussion covers its suggestion too", async () => {
      const r = suggest();
      r.tasks.attach(r.room as any);
      const sug = r.say("write a text file saying hi");
      await pause(r);
      const other = r.say("also tidy the readme");
      const made = r.tasks.fromMessage(r.pid, other.id);
      const old = r.tasks.list(r.pid).find((t) => t.messageId === sug.id)!;
      expect(old).toMatchObject({ state: "dropped", coveredBy: { taskId: made.id } });
    });
  });

  it("the Make task action is refused twice, and a dropped Task can be made again", async () => {
    const r = rig();
    const post = r.say("fix the layout builder spacing");
    const t = r.tasks.fromMessage(r.pid, post.id);
    expect(() => r.tasks.fromMessage(r.pid, post.id)).toThrow(/already a task/);
    expect((await r.tasks.act(r.pid, t.id, { action: "drop" })).state).toBe("dropped");
    expect(r.tasks.fromMessage(r.pid, post.id)).toMatchObject({ id: t.id, state: "waiting" });
  });

  it("a Task can carry a parent Task", () => {
    const r = rig();
    const parent = r.tasks.fromMessage(r.pid, r.say("build the settings page").id);
    const child = r.tasks.fromMessage(r.pid, r.say("add a dark mode toggle to settings").id, parent.id);
    expect(child.parentTaskId).toBe(parent.id);
    expect(() => r.tasks.fromMessage(r.pid, r.say("another one").id, "task:nope")).toThrow(/parent/);
  });

  it("the person's trim decides which messages the Duck is sent; Go and New both honour it", async () => {
    const r = rig();
    const s = r.chat("Layout builder");
    const a = r.say("the layout builder spacing is off on mobile");
    r.say("lunch is at noon");
    const t = r.tasks.fromMessage(r.pid, r.say("fix the layout builder spacing").id);
    expect(t.discussion).toHaveLength(3);
    await expect(r.tasks.act(r.pid, t.id, { action: "go", messageIds: ["nope"] })).rejects.toThrow(/isn't part/);
    await expect(r.tasks.act(r.pid, t.id, { action: "go", messageIds: "x" })).rejects.toThrow(/list of message ids/);
    await expect(r.tasks.act(r.pid, t.id, { action: "drop", messageIds: [] })).rejects.toThrow(/only for go/);
    const sentTask = await r.tasks.act(r.pid, t.id, { action: "go", messageIds: [a.id, t.messageId] });
    expect(sentTask.discussion.map((m) => m.id)).toEqual([a.id, t.messageId]);
    expect(r.sent).toEqual([
      {
        id: s.id,
        text: "fix the layout builder spacing\n\nRoom discussion before this, oldest first:\nSam: the layout builder spacing is off on mobile",
      },
    ]);
    const u = r.tasks.fromMessage(r.pid, r.say("add a dark mode toggle to settings").id);
    await r.tasks.act(r.pid, u.id, { action: "new", messageIds: [] });
    expect(r.calls.at(-1)).toBe("add a dark mode toggle to settings");
  });

  it("a failed turn leaves the Task blocked, and a blocked Task can be dropped once", async () => {
    const r = rig();
    r.tasks.attach(r.room as any);
    const s = r.chat("Layout builder");
    const t = r.tasks.fromMessage(r.pid, r.say("fix the layout builder spacing").id);
    await r.tasks.act(r.pid, t.id, { action: "go" });
    r.turn(s, "u1", "fix the layout builder spacing", 0, { minAgo: 0, outcome: "failed" });
    reconcile(r.tasks, r.store, r.tasks.get(t.id)!.task);
    expect(r.tasks.get(t.id)!.task.state).toBe("blocked");
    expect((await r.tasks.act(r.pid, t.id, { action: "drop" })).state).toBe("dropped");
    await expect(r.tasks.act(r.pid, t.id, { action: "drop" })).rejects.toThrow(/already dropped/);
  });

  it("Stop from a person leaves the Task held and names who stopped it; Continue and Drop act on it", async () => {
    const r = rig();
    r.tasks.attach(r.room as any);
    const s = r.chat("Layout builder");
    const t = r.tasks.fromMessage(r.pid, r.say("fix the layout builder spacing").id);
    await r.tasks.act(r.pid, t.id, { action: "go" });
    r.sent.length = 0;
    r.tasks.noteStopped(s.id, "Sibhi");
    r.turn(s, "u1", "fix the layout builder spacing", 0, { minAgo: 0, outcome: "stopped" });
    const held = reconcile(r.tasks, r.store, r.tasks.get(t.id)!.task);
    expect(held.state).not.toBe("blocked");
    expect(held.handedTo?.sessionId).toBe(s.id);
    expect(held.stopped?.by).toBe("Sibhi");
    expect(typeof held.stopped?.at).toBe("number");
    // reading it again does not turn it blocked
    expect(r.tasks.list(r.pid)[0]!.stopped?.by).toBe("Sibhi");

    const resumed = await r.tasks.act(r.pid, t.id, { action: "continue" });
    expect(resumed.stopped).toBeUndefined();
    expect(resumed.state).toBe("working");
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]!.id).toBe(s.id);
    // continue is for a stopped Task only
    await expect(r.tasks.act(r.pid, t.id, { action: "continue" })).rejects.toThrow(/not stopped/);

    // Stop again, then Drop acts too
    r.tasks.noteStopped(s.id, "Sibhi");
    expect(r.tasks.get(t.id)!.task.stopped?.by).toBe("Sibhi");
    const dropped = await r.tasks.act(r.pid, t.id, { action: "drop" });
    expect(dropped.state).toBe("dropped");
    expect(dropped.stopped).toBeUndefined();
  });

  it("a Stop that races a finishing turn leaves the Task done, and a stop nobody named stays blocked", async () => {
    const r = rig();
    r.tasks.attach(r.room as any);
    const s = r.chat("Layout builder");
    const t = r.tasks.fromMessage(r.pid, r.say("fix the layout builder spacing").id);
    await r.tasks.act(r.pid, t.id, { action: "go" });
    r.tasks.noteStopped(s.id, "Sibhi");
    r.turn(s, "u1", "fix the layout builder spacing", 0, { minAgo: 0, reply: "Fixed.", outcome: "done" });
    const done = reconcile(r.tasks, r.store, r.tasks.get(t.id)!.task);
    expect(done.state).toBe("done");
    expect(done.stopped).toBeUndefined();

    const q = rig();
    q.tasks.attach(q.room as any);
    const s2 = q.chat("Other");
    const t2 = q.tasks.fromMessage(q.pid, q.say("fix the other thing in the app").id);
    await q.tasks.act(q.pid, t2.id, { action: "go" });
    q.turn(s2, "u1", "fix the other thing in the app", 0, { minAgo: 0, outcome: "stopped" });
    expect(reconcile(q.tasks, q.store, q.tasks.get(t2.id)!.task).state).toBe("blocked");
  });

  it("a working Task whose turn never shows up is blocked once its chat is idle, not working for good", async () => {
    let at = 1_000_000;
    const r = rig({ extra: { now: () => at } });
    const s = r.chat("Layout builder");
    const t = r.tasks.fromMessage(r.pid, r.say("fix the layout builder spacing").id);
    await r.tasks.act(r.pid, t.id, { action: "go" });
    expect(r.tasks.get(t.id)!.task.state).toBe("working");
    // too soon: the turn may still be on its way
    const tick = () => r.tasks.workShell.apply({ t: "tick", at });
    at += 60_000;
    tick();
    expect(r.tasks.list(r.pid)[0]!.state).toBe("working");
    // a Duckling still running keeps it, however long
    r.tasks.workShell.apply({
      t: "ducklings",
      session: s.id,
      items: [{ id: "d1", name: "Scout", status: "running" }],
      at,
    });
    at += 600_000;
    tick();
    expect(r.tasks.list(r.pid)[0]!.state).toBe("working");
    // nothing runs and no turn ever came: not working any more
    r.tasks.workShell.apply({ t: "ducklings", session: s.id, items: [], at });
    tick();
    expect(r.tasks.list(r.pid)[0]!.state).toBe("blocked");
    expect(r.tasks.get(t.id)!.task.state).toBe("blocked");
  });

  it("maps pre-Task rows to Task states once, at open", () => {
    const old = (status: string, extra: object = {}) =>
      JSON.stringify({
        id: "job:1",
        messageId: "m",
        text: "Fix the bar. Now.",
        status,
        createdAt: 1,
        updatedAt: 1,
        ...extra,
      });
    const map = (status: string, extra?: object) => JSON.parse(taskFromJobData(old(status, extra))!);
    expect(map("suggested")).toMatchObject({
      state: "waiting",
      proposed: true,
      title: "Fix the bar. Now",
      discussion: [],
    });
    expect(map("handed").state).toBe("working");
    expect(map("running").state).toBe("working");
    expect(map("failed").state).toBe("blocked");
    expect(map("dismissed").state).toBe("dropped");
    const done = map("done", { outcomeText: "Fixed." });
    expect(done).toMatchObject({ state: "done", result: "Fixed." });
    expect(done.status).toBeUndefined();
    expect(done.outcomeText).toBeUndefined();
    expect(taskFromJobData(JSON.stringify(done))).toBeNull();

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mig-"));
    const file = path.join(dir, "n.db");
    const raw = new Database(file);
    raw.exec(
      "CREATE TABLE room_jobs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, message_id TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL)",
    );
    raw.prepare("INSERT INTO room_jobs VALUES ('job:1','p','m',?,1)").run(old("done", { outcomeText: "Fixed." }));
    raw.close();
    const store = new NativeStore(file);
    expect(JSON.parse(store.roomTaskRows("p")[0]!.data)).toMatchObject({ state: "done", result: "Fixed." });
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("start at once, with limits", () => {
  const topics = [
    ["Layout builder", "refactor the layout builder grid", "fix the layout builder spacing"],
    ["Billing webhook", "retry failed billing webhook events", "fix the billing webhook retry"],
    ["Uploader", "resume interrupted uploader transfers", "fix the uploader resume"],
  ] as const;
  function ducks(r: ReturnType<typeof rig>) {
    return topics.map(([title, past]) => {
      const s = r.chat(title);
      r.turn(s, `old-${title}`, past, 30, { minAgo: 20, reply: "Done." });
      return s;
    });
  }
  const finish = (r: ReturnType<typeof rig>, s: SessionRow, text: string, taskId: string) => {
    r.turn(s, `t-${s.id}`, text, 0, { minAgo: 0, reply: "Finished." });
    reconcile(r.tasks, r.store, r.tasks.get(taskId)!.task);
    r.tasks.startWaiting();
  };
  const state = (r: ReturnType<typeof rig>, id: string) => r.tasks.get(id)!.task.state;

  it("a Task with a destination starts without Go by default", async () => {
    const r = rig({ rules: { askBeforeStarting: false, maxWorkingDucks: 4 } });
    const [a] = ducks(r);
    const t = r.tasks.fromMessage(r.pid, r.say(topics[0][2]).id);
    expect(t.state).toBe("waiting");
    await r.tasks.idle();
    expect(r.tasks.get(t.id)!.task).toMatchObject({
      state: "working",
      suggestion: { sessionId: a!.id },
      handedTo: { sessionId: a!.id },
    });
    expect(r.sent).toEqual([{ id: a!.id, text: topics[0][2] }]);
  });

  it("a Task without a destination, or only suggested by the check, does not start itself", async () => {
    const r = rig({
      rules: { askBeforeStarting: false, maxWorkingDucks: 4 },
      call: async () => answer("Fix layout spacing", "Fix the layout builder spacing", [2]),
    });
    ducks(r);
    r.tasks.attach(r.room as any);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const none = r.tasks.fromMessage(r.pid, r.say("rename the onboarding screen copy").id);
    r.say("please fix the layout builder spacing");
    await pause(r);
    vi.useRealTimers();
    expect(r.sent).toEqual([]);
    expect(none.state).toBe("waiting");
    expect(r.tasks.list(r.pid).find((t) => t.proposed)).toMatchObject({ state: "waiting" });
  });

  it("Ask before starting keeps the Go tap", async () => {
    const r = rig({ rules: { askBeforeStarting: true, maxWorkingDucks: 4 } });
    const [a] = ducks(r);
    const t = r.tasks.fromMessage(r.pid, r.say(topics[0][2]).id);
    await r.tasks.idle();
    expect(state(r, t.id)).toBe("waiting");
    expect(r.sent).toEqual([]);
    await r.tasks.act(r.pid, t.id, { action: "go" });
    expect(r.sent).toEqual([{ id: a!.id, text: topics[0][2] }]);
  });

  it("over the working-Ducks limit a Task waits, and Tasks start in order as Ducks finish", async () => {
    const r = rig({ rules: { askBeforeStarting: false, maxWorkingDucks: 1 } });
    const [a, b, c] = ducks(r);
    const ta = r.tasks.fromMessage(r.pid, r.say(topics[0][2]).id);
    await r.tasks.idle();
    const tb = r.tasks.fromMessage(r.pid, r.say(topics[1][2]).id);
    const tc = r.tasks.fromMessage(r.pid, r.say(topics[2][2]).id);
    await r.tasks.idle();
    expect([state(r, ta.id), state(r, tb.id), state(r, tc.id)]).toEqual(["working", "waiting", "waiting"]);
    expect(r.sent.map((x) => x.id)).toEqual([a!.id]);

    finish(r, a!, topics[0][2], ta.id);
    await r.tasks.idle();
    expect([state(r, ta.id), state(r, tb.id), state(r, tc.id)]).toEqual(["done", "working", "waiting"]);

    finish(r, b!, topics[1][2], tb.id);
    await r.tasks.idle();
    expect([state(r, tb.id), state(r, tc.id)]).toEqual(["done", "working"]);
    expect(r.sent.map((x) => x.id)).toEqual([a!.id, b!.id, c!.id]);
  });

  it("a Task that only queues behind a busy Duck passes a hatch waiting for a free slot", async () => {
    const r = rig({ rules: { askBeforeStarting: false, maxWorkingDucks: 1 } });
    const [a] = ducks(r);
    const first = r.tasks.fromMessage(r.pid, r.say(topics[0][2]).id);
    await r.tasks.idle();
    const hatch = r.tasks.fromMessage(r.pid, r.say("translate the onboarding strings to french").id);
    await r.tasks.idle();
    expect(r.tasks.get(hatch.id)!.task).toMatchObject({ state: "waiting", routing: { kind: "hatch" } });
    const queued = r.tasks.fromMessage(r.pid, r.say("also fix the layout builder grid spacing on mobile").id);
    await r.tasks.idle();
    expect(state(r, queued.id)).toBe("working");
    expect(state(r, hatch.id)).toBe("waiting");
    expect(r.sent.map((x) => x.id)).toEqual([a!.id, a!.id]);
    expect(state(r, first.id)).toBe("working");
  });

  it("a Task whose start failed for a transient reason is retried after a backoff, a few times at most", async () => {
    const timers: Array<{ fn: () => void; ms: number }> = [];
    let fails = 1;
    const r = rig({
      rules: { askBeforeStarting: false, maxWorkingDucks: 4 },
      extra: {
        send: async () => {
          if (fails-- > 0) throw new Error("Pip is busy in another stream; wait for it to finish.");
        },
        schedule: (fn, ms) => void timers.push({ fn, ms }),
        retryDelaysMs: [10, 20, 30],
      },
    });
    ducks(r);
    const t = r.tasks.fromMessage(r.pid, r.say(topics[0][2]).id);
    await r.tasks.idle();
    await r.tasks.idle();
    expect(state(r, t.id)).toBe("waiting");
    expect(timers.map((x) => x.ms)).toEqual([10]);
    timers.shift()!.fn();
    await r.tasks.idle();
    expect(state(r, t.id)).toBe("working");
    expect(timers).toEqual([]);

    // A start that never works gives up after the attempts.
    fails = Infinity;
    const u = r.tasks.fromMessage(r.pid, r.say(topics[1][2]).id);
    await r.tasks.idle();
    await r.tasks.idle();
    let runs = 0;
    while (timers.length && runs < 10) {
      timers.shift()!.fn();
      runs++;
      await r.tasks.idle();
    }
    expect(runs).toBe(3);
    expect(state(r, u.id)).toBe("waiting");
    expect(timers).toEqual([]);
  });

  it("raising the limit starts the Tasks waiting in line", async () => {
    const r = rig({ rules: { askBeforeStarting: false, maxWorkingDucks: 1 } });
    ducks(r);
    const t1 = r.tasks.fromMessage(r.pid, r.say(topics[0][2]).id);
    await r.tasks.idle();
    const t2 = r.tasks.fromMessage(r.pid, r.say(topics[1][2]).id);
    await r.tasks.idle();
    expect(state(r, t2.id)).toBe("waiting");
    r.rules.maxWorkingDucks = 2;
    r.tasks.startWaiting(r.pid);
    await r.tasks.idle();
    expect([state(r, t1.id), state(r, t2.id)]).toEqual(["working", "working"]);
  });

  it("a Task routed to a busy Duck queues behind its work and takes no slot", async () => {
    const r = rig({ rules: { askBeforeStarting: false, maxWorkingDucks: 1 } });
    const [a] = ducks(r);
    const first = r.tasks.fromMessage(r.pid, r.say(topics[0][2]).id);
    await r.tasks.idle();
    r.store.setStatus(a!.id, "working");
    const second = r.tasks.fromMessage(r.pid, r.say("also fix the layout builder grid spacing on mobile").id);
    await r.tasks.idle();
    expect(r.tasks.get(second.id)!.task.suggestion?.sessionId).toBe(a!.id);
    expect(state(r, second.id)).toBe("working");
    expect(r.sent.map((x) => x.id)).toEqual([a!.id, a!.id]);
    expect(state(r, first.id)).toBe("working");
  });
  describe("a Member's Task waits for the Owner unless they may start", () => {
    const aarav = { memberId: "m-aarav", name: "Aarav" };

    it("waits, is never started or offered to a Duck, and the Owner approves it to start at once", async () => {
      const r = rig({ rules: { askBeforeStarting: false, maxWorkingDucks: 4 } });
      const [a] = ducks(r);
      const t = r.tasks.fromMessage(r.pid, r.say(topics[0][2]).id, undefined, { ...aarav, canStart: false });
      expect(t).toMatchObject({ state: "waiting", approval: { by: "m-aarav", name: "Aarav" } });
      expect(t.inLine).toBeUndefined();
      await r.tasks.idle();
      r.tasks.startWaiting(r.pid);
      await r.tasks.idle();
      expect(r.sent).toEqual([]);
      expect(r.tasks.openFor(r.pid, a!)).toEqual([]);
      expect(() => r.tasks.claim(a!, r.pid, t.id)).toThrow(/approval/);

      const approved = await r.tasks.act(r.pid, t.id, { action: "approve" });
      expect(approved.approval).toBeUndefined();
      await r.tasks.idle();
      expect(r.tasks.get(t.id)!.task).toMatchObject({ state: "working", handedTo: { sessionId: a!.id } });
      expect(r.sent).toEqual([{ id: a!.id, text: topics[0][2] }]);
      await expect(r.tasks.act(r.pid, t.id, { action: "approve" })).rejects.toThrow(/409|already|taken/i);
    });

    it("proceeds like the Owner's own Task when the Member may start", async () => {
      const r = rig({ rules: { askBeforeStarting: false, maxWorkingDucks: 4 } });
      const [a] = ducks(r);
      const t = r.tasks.fromMessage(r.pid, r.say(topics[0][2]).id, undefined, { ...aarav, canStart: true });
      expect(t.approval).toBeUndefined();
      await r.tasks.idle();
      expect(r.tasks.get(t.id)!.task).toMatchObject({ state: "working", handedTo: { sessionId: a!.id } });
    });

    it("a Member's 'make it a task' words wait too; the Owner's own words do not", async () => {
      const r = rig({ rules: { askBeforeStarting: false, maxWorkingDucks: 4 } });
      ducks(r);
      r.tasks.attach(r.room as any);
      r.tasks.withMemberPost("m-1", { ...aarav, canStart: false }, () => {
        r.room.post({
          projectId: r.pid,
          id: "m-1",
          author: { kind: "person", id: "m-aarav", name: "Aarav" },
          kind: "message",
          level: "room",
          text: `make it a task: ${topics[1][2]}`,
        });
      });
      await r.tasks.idle();
      expect(r.tasks.list(r.pid)).toMatchObject([{ messageId: "m-1", state: "waiting", approval: { name: "Aarav" } }]);
      expect(r.sent).toEqual([]);
      r.say(`make it a task: ${topics[2][2]}`);
      await r.tasks.idle();
      expect(r.sent).toHaveLength(1);
    });

    it("the Owner can drop it, or hand it out with Go, which is approval too", async () => {
      const r = rig();
      const [a] = ducks(r);
      const one = r.tasks.fromMessage(r.pid, r.say(topics[0][2]).id, undefined, { ...aarav, canStart: false });
      const two = r.tasks.fromMessage(r.pid, r.say(topics[1][2]).id, undefined, { ...aarav, canStart: false });
      expect((await r.tasks.act(r.pid, one.id, { action: "drop" })).state).toBe("dropped");
      expect(r.tasks.get(one.id)!.task.approval).toBeUndefined();
      const went = await r.tasks.act(r.pid, two.id, { action: "go", sessionId: a!.id });
      expect(went).toMatchObject({ state: "working" });
      expect(went.approval).toBeUndefined();
    });
  });
});

describe("the decider routes a new Task", () => {
  const layoutRig = (extra: Partial<RoomTasksOptions> = {}) => {
    const r = rig({ extra });
    const layout = r.chat("Layout builder");
    r.turn(layout, "t1", "refactor the layout builder grid", 30, { minAgo: 10, reply: "Grid refactored." });
    return { r, layout };
  };
  const SPACING = "make the layout builder spacing consistent";

  it("records who it went to and why, hatches for unrelated work, and never runs on ordinary chat", async () => {
    let runs = 0;
    const inner = new Decider();
    const counting = {
      decide: (...a: Parameters<Decider["decide"]>) => {
        runs++;
        return inner.decide(...a);
      },
    } as Decider;
    const { r, layout } = layoutRig({ decider: counting });
    r.say("hello, how is everyone doing today");
    r.say("the layout builder spacing looks off, thoughts?");
    await r.tasks.idle();
    expect(runs).toBe(0);
    const t = await settled(r, r.tasks.fromMessage(r.pid, r.say(SPACING).id));
    expect(runs).toBe(1);
    expect(t.routing).toMatchObject({ kind: "duck", duckId: t.suggestion!.duckId, by: "decider" });
    expect(t.routing!.reason).toMatch(/^related to .*layout.* work$/);
    expect(t.suggestion!.sessionId).toBe(layout.id);
    const none = await settled(r, r.tasks.fromMessage(r.pid, r.say("translate the onboarding strings to french").id));
    expect(none.routing).toMatchObject({ kind: "hatch" });
    expect(none.suggestion).toBeUndefined();
    expect(runs).toBe(2);
  });

  it("keeps the decider's reasoning out of what the Duck is sent", async () => {
    const { r, layout } = layoutRig();
    const t = await settled(r, r.tasks.fromMessage(r.pid, r.say(SPACING).id));
    expect(t.routing!.reason).not.toBe("");
    await r.tasks.act(r.pid, t.id, { action: "go" });
    expect(r.sent).toEqual([{ id: layout.id, text: SPACING }]);
    expect(r.tasks.promptOf(r.tasks.get(t.id)!.task)).not.toContain(t.routing!.reason);
  });

  it("a Duck past half full loses a big Task to a fresh Duck; the host's context meter feeds it", async () => {
    const big = `${SPACING} ${Array.from({ length: 70 }, (_, i) => `x${i}`).join(" ")}`;
    const { r, layout } = layoutRig({ contextPercent: () => 92 });
    const full = await settled(r, r.tasks.fromMessage(r.pid, r.say(big).id));
    expect(full.routing).toMatchObject({ kind: "hatch" });
    expect(full.suggestion).toBeUndefined();
    expect(layout.id).toBeTruthy();
    const calm = layoutRig({ contextPercent: () => 20 });
    const ok = await settled(calm.r, calm.r.tasks.fromMessage(calm.r.pid, calm.r.say(SPACING).id));
    expect(ok.routing).toMatchObject({ kind: "duck" });
  });

  it("the files a Duck changed count toward the Task", async () => {
    const r = rig();
    const s = r.chat("Pixel");
    r.room.setDuck(s.id, { name: "Pixel" });
    r.turn(s, "t1", "adjust things", 30, { minAgo: 10, reply: "Done." });
    r.log.append(s.id, {
      type: "step.added",
      turnId: "t1",
      stepId: "e1",
      kind: "tool",
      label: "Edit ToolbarBadge.swift",
      status: "done",
      at: iso(20),
    });
    expect(r.room.touchedFiles(r.store.duckForSession(s.id, r.pid)!.id)).toEqual(["ToolbarBadge.swift"]);
    const t = await settled(r, r.tasks.fromMessage(r.pid, r.say("fix the toolbar badge colours").id));
    expect(t.routing).toMatchObject({ kind: "duck", name: "Pixel" });
    expect(t.routing!.reason).toBe("knows ToolbarBadge.swift");
  });

  it("A Closed Duck can come back for related work", async () => {
    const { r, layout } = layoutRig();
    r.room.setOpen(layout.id, false);
    const t = await settled(r, r.tasks.fromMessage(r.pid, r.say(SPACING).id));
    expect(t.routing).toMatchObject({ kind: "duck" });
    await r.tasks.act(r.pid, t.id, { action: "go" });
    expect(r.store.duckBySession(layout.id)!.state).toBe("open");
  });

  it("an unsure score asks the model, and a model that is unsure hatches", async () => {
    const asked: string[] = [];
    let answer: "pick" | null = null;
    const model: DeciderModelPort = {
      choose: async (i) => {
        asked.push(i.task);
        return answer ? { kind: "duck", duckId: i.ducks[0]!.duckId } : null;
      },
    };
    const unsureDecider = new Decider({
      similarity: { similarities: async (_t, texts) => texts.map(() => 0.35) },
      model,
    });
    const { r, layout } = layoutRig({ decider: unsureDecider });
    const first = await settled(r, r.tasks.fromMessage(r.pid, r.say("layout rules for the export dialog").id));
    expect(asked).toEqual(["layout rules for the export dialog"]);
    expect(first.routing).toMatchObject({ kind: "hatch" });
    answer = "pick";
    const second = await settled(r, r.tasks.fromMessage(r.pid, r.say("spacing rules for the footer links").id));
    expect(second.suggestion!.sessionId).toBe(layout.id);
    expect(second.routing).toMatchObject({ kind: "duck" });
  });

  it("a suggestion routes without the model, and again with it when it is taken up", async () => {
    const asked: string[] = [];
    const model: DeciderModelPort = {
      choose: async (i) => {
        asked.push(i.task);
        return null;
      },
    };
    const unsureDecider = new Decider({
      similarity: { similarities: async (_t, texts) => texts.map(() => 0.35) },
      model,
    });
    const r = rig({
      call: async () => answer("Layout rules", "layout rules for the export dialog", [1]),
      extra: { decider: unsureDecider },
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const layout = r.chat("Layout builder");
    r.turn(layout, "t1", "refactor the layout builder grid", 30, { minAgo: 10, reply: "Grid refactored." });
    r.tasks.attach(r.room as any);
    const sug = r.say("please sort out the layout rules for the export dialog");
    await pause(r);
    vi.useRealTimers();
    expect(asked).toEqual([]);
    expect(r.tasks.list(r.pid).find((t) => t.messageId === sug.id)!.routing).toBeDefined();
    r.tasks.fromMessage(r.pid, sug.id);
    await r.tasks.idle();
    expect(asked).toHaveLength(1);
  });

  it("one tap re-routes a waiting Task to another Duck, or to a new one, without starting anything", async () => {
    const { r, layout } = layoutRig();
    const other = r.chat("Billing webhook");
    const t = await settled(r, r.tasks.fromMessage(r.pid, r.say(SPACING).id));
    const otherDuck = r.store.duckBySession(other.id)!;
    const moved = await r.tasks.act(r.pid, t.id, { action: "reroute", duckId: otherDuck.id });
    expect(moved).toMatchObject({
      state: "waiting",
      suggestion: { duckId: otherDuck.id, sessionId: other.id },
      routing: { kind: "duck", duckId: otherDuck.id, by: "person" },
    });
    expect(r.sent).toEqual([]);
    const fresh = await r.tasks.act(r.pid, t.id, { action: "reroute" });
    expect(fresh.suggestion).toBeUndefined();
    expect(fresh.routing).toMatchObject({ kind: "hatch", by: "person" });
    const back = await r.tasks.act(r.pid, t.id, { action: "reroute", duckId: r.store.duckBySession(layout.id)!.id });
    await r.tasks.act(r.pid, back.id, { action: "go" });
    expect(r.sent.map((x) => x.id)).toEqual([layout.id]);
    await expect(r.tasks.act(r.pid, t.id, { action: "reroute" })).rejects.toThrow(/already been taken up/);
  });

  it("re-route refuses a Duck that is not in the pond, and keys that do not belong", async () => {
    const { r } = layoutRig();
    const t = await settled(r, r.tasks.fromMessage(r.pid, r.say(SPACING).id));
    await expect(r.tasks.act(r.pid, t.id, { action: "reroute", duckId: "nope" })).rejects.toThrow(/isn't in this pond/);
    await expect(r.tasks.act(r.pid, t.id, { action: "reroute", place: { kind: "new", branch: "x" } })).rejects.toThrow(
      /place is only/,
    );
  });

  it("a person's re-route is not overruled by a decider that finishes later", async () => {
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const slow = new Decider({
      similarity: {
        similarities: async (_t, texts) => {
          await gate;
          return texts.map(() => 0.9);
        },
      },
    });
    const { r } = layoutRig({ decider: slow });
    const t = r.tasks.fromMessage(r.pid, r.say(SPACING).id);
    // The tap waits for the routing to land, then wins; the routing is never rewritten after it.
    const tap = r.tasks.act(r.pid, t.id, { action: "reroute" });
    release();
    await tap;
    await r.tasks.idle();
    expect(r.tasks.get(t.id)!.task.routing).toMatchObject({ kind: "hatch", by: "person" });
  });
});

describe("@mentioning a Duck by name", () => {
  it("prefers the longest matching name, so @Pip Squeak is not Pip", () => {
    const r = rig();
    const pip = r.store.createDuck({ projectId: r.pid, name: "Pip" });
    const squeak = r.store.createDuck({ projectId: r.pid, name: "Pip Squeak" });
    expect(r.tasks.mentionedDuck(r.pid, "@Pip Squeak fix the login")?.id).toBe(squeak.id);
    expect(r.tasks.mentionedDuck(r.pid, "@Pip fix the login")?.id).toBe(pip.id);
    expect(r.tasks.mentionedDuck(r.pid, "@Pip Squeak and @Pip")?.id).toBe(squeak.id);
  });
});

describe("a hatch starts a new Duck at once", () => {
  it("an unrelated Task hatches through the starter, within the working limit", async () => {
    const started: string[] = [];
    const r = rig({ rules: { askBeforeStarting: false, maxWorkingDucks: 4 } });
    const chat = r.chat("Layout builder");
    r.turn(chat, "t1", "refactor the layout builder grid", 30, { minAgo: 10, reply: "Grid refactored." });
    const t = r.tasks.fromMessage(r.pid, r.say("translate the onboarding strings to french").id);
    await r.tasks.idle();
    const now = r.tasks.get(t.id)!.task;
    expect(now).toMatchObject({ state: "working", routing: { kind: "hatch" }, handedTo: { newThread: true } });
    expect(r.calls).toEqual(["translate the onboarding strings to french"]);
    expect(started).toEqual([]);
  });

  it("the Pond asking first keeps a hatch waiting for the person", async () => {
    const r = rig({ rules: { askBeforeStarting: true, maxWorkingDucks: 4 } });
    const t = r.tasks.fromMessage(r.pid, r.say("translate the onboarding strings to french").id);
    await r.tasks.idle();
    expect(r.tasks.get(t.id)!.task).toMatchObject({ state: "waiting", routing: { kind: "hatch" } });
    expect(r.calls).toEqual([]);
  });
});

describe("a started Duck may take a role (22.8)", () => {
  const ROLES = [
    { name: "Reviewer", description: "Reads the change and says what is wrong" },
    { name: "Designer", description: "Looks after spacing and colour" },
  ];
  const TASK = "translate the onboarding strings to french";
  function roleRig(answer: string | null | "throw", askFirst = false) {
    const specs: Array<{ role?: string }> = [];
    const asked: unknown[] = [];
    let made: ReturnType<typeof rig> | null = null;
    const decider = new Decider({
      model: {
        choose: async () => null,
        chooseRole: async (input) => {
          asked.push(input);
          if (answer === "throw") throw new Error("model down");
          return answer;
        },
      },
    });
    const r = rig({
      rules: { askBeforeStarting: askFirst, maxWorkingDucks: 4 },
      extra: {
        decider,
        roles: () => ROLES,
        start: async (spec) => {
          specs.push({ ...(spec.role ? { role: spec.role } : {}) });
          return made!.chat(spec.title);
        },
      },
    });
    made = r;
    return { r, specs, asked };
  }

  it("starts with the role the decider names, and gives it the names and descriptions", async () => {
    const { r, specs, asked } = roleRig('{"role":"reviewer"}');
    const t = r.tasks.fromMessage(r.pid, r.say(TASK).id);
    await settled(r, t);
    await r.tasks.idle();
    expect(r.tasks.get(t.id)!.task.state).toBe("working");
    expect(specs).toEqual([{ role: "Reviewer" }]);
    expect(asked).toEqual([{ task: TASK, roles: ROLES }]);
  });

  it("ignores a role that does not exist, a refusal to pick, and a failing model: the start still goes ahead", async () => {
    for (const answer of ['{"role":"Wizard"}', '{"role":"none"}', "nonsense", null, "throw"] as const) {
      const { r, specs } = roleRig(answer);
      const t = r.tasks.fromMessage(r.pid, r.say(TASK).id);
      await settled(r, t);
      await r.tasks.idle();
      expect(r.tasks.get(t.id)!.task.state).toBe("working");
      expect(specs).toEqual([{}]);
    }
  });

  it("a Task that carries a role starts with it, without asking the decider", async () => {
    const { r, specs, asked } = roleRig('{"role":"Designer"}', true);
    const t = await settled(r, r.tasks.fromMessage(r.pid, r.say(TASK).id));
    await r.tasks.act(r.pid, t.id, { action: "new", role: "Reviewer" });
    expect(specs).toEqual([{ role: "Reviewer" }]);
    expect(r.tasks.get(t.id)!.task.role).toBe("Reviewer");
    expect(asked).toEqual([]);
  });

  it("role on an action must be text and only for go, allow and new", async () => {
    const { r } = roleRig(null, true);
    const t = await settled(r, r.tasks.fromMessage(r.pid, r.say(TASK).id));
    await expect(r.tasks.act(r.pid, t.id, { action: "drop", role: "Reviewer" })).rejects.toThrow(/role is only/);
    await expect(r.tasks.act(r.pid, t.id, { action: "new", role: 3 })).rejects.toThrow(/role is only/);
  });
});
