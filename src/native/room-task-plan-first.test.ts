// Plan-first Tasks (spec 21.14, flag `planFirst`): the decider's heuristic, the briefing, the hold, the approve and
// mode-switch acts. Flag off, a Task behaves exactly as before. Tests use an in-memory store and temp dirs only.
import { reconcile } from "./work-test-support.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Room } from "./room.js";
import { RoomTasks, TaskError, type RoomTask } from "./room-tasks.js";
import { NativeStore } from "./store.js";
import { TimelineLog } from "./timeline-log.js";
import { rawDbForTests } from "./store-test-support.js";
import type { SessionRow } from "./types.js";

beforeEach(() => {
  process.env.SQUEAK_PLAN_FIRST = "on";
});
afterEach(() => {
  delete process.env.SQUEAK_PLAN_FIRST;
});

const BIG = "migrate the billing module to the new api and refactor src/a.ts, src/b.ts, src/c.ts and src/d.ts";
const SMALL = "fix the typo in the login button label";

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-first-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const chat = (title: string): SessionRow =>
    store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
  const room = new Room({ store, ownerName: () => "Sam" });
  const sent: Array<{ id: string; text: string }> = [];
  const modes: Array<{ id: string; mode: string }> = [];
  const tasks = new RoomTasks({
    store,
    room,
    send: async (id, text) => void sent.push({ id, text }),
    newThread: async (_p, _text, title) => chat(title),
    setMode: async (id, mode) => void modes.push({ id, mode }),
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
  });
  tasks.attach(room as never);
  const log = new TimelineLog(rawDbForTests(store));
  const say = (text: string) => room.personPost(project.id, text);
  const make = async (text: string): Promise<RoomTask> => {
    const t = tasks.fromMessage(project.id, say(text).id);
    await tasks.routed(t.id);
    return tasks.get(t.id)!.task;
  };
  const finishTurn = (s: SessionRow, turnId: string, text: string) => {
    const at = new Date().toISOString();
    log.append(s.id, { type: "turn.started", turnId, promptMessageId: "m", text, at } as never);
    log.append(s.id, { type: "reply.done", turnId, messageId: `r-${turnId}`, text: "Plan posted.", at } as never);
    log.append(s.id, { type: "turn.ended", turnId, outcome: "done", at } as never);
  };
  return { store, project, chat, room, tasks, sent, modes, make, finishTurn, pid: project.id };
}

describe("plan-first Tasks", () => {
  it("a big Task is plan-first: the Duck is briefed for a plan, held in plan mode, and the Task shows it waits", async () => {
    const r = rig();
    const s = r.chat("Billing");
    const t = await r.make(BIG);
    expect(t.planMode).toMatchObject({ first: true, by: "decider" });
    const started = await r.tasks.act(r.pid, t.id, { action: "go", sessionId: s.id });
    expect(started.state).toBe("working");
    expect(started.plan).toEqual({ state: "proposed", priorMode: "default" });
    expect(r.modes).toEqual([{ id: s.id, mode: "plan" }]);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]!.text).toMatch(/plan-first/);
    expect(r.sent[0]!.text).toMatch(/Do not start the work/);
    expect(r.tasks.list(r.pid)[0]!.plan?.state).toBe("proposed");
  });

  it("the Duck's plan turn ending leaves the Task held (not done); approve-plan releases it exactly once", async () => {
    const r = rig();
    const s = r.chat("Billing");
    const t = await r.make(BIG);
    await r.tasks.act(r.pid, t.id, { action: "go", sessionId: s.id });
    r.finishTurn(s, "u1", BIG);
    const held = reconcile(r.tasks, r.store, r.tasks.get(t.id)!.task);
    expect(held.state).toBe("working");
    expect(held.plan?.state).toBe("proposed");
    r.sent.length = 0;
    r.modes.length = 0;

    const approved = await r.tasks.act(r.pid, t.id, { action: "approve-plan" });
    expect(approved.plan?.state).toBe("approved");
    expect(approved.state).toBe("working");
    expect(r.modes).toEqual([{ id: s.id, mode: "default" }]);
    expect(r.sent).toEqual([{ id: s.id, text: "Plan approved. Go ahead." }]);
    await expect(r.tasks.act(r.pid, t.id, { action: "approve-plan" })).rejects.toThrow(/no plan waiting/);
    expect(r.sent).toHaveLength(1);
    expect(r.modes).toHaveLength(1);
  });

  it("only the Owner may approve: a Member's call is refused and nothing is sent", async () => {
    const r = rig();
    const s = r.chat("Billing");
    const t = await r.make(BIG);
    await r.tasks.act(r.pid, t.id, { action: "go", sessionId: s.id });
    r.sent.length = 0;
    r.modes.length = 0;
    const refused = await r.tasks.act(r.pid, t.id, { action: "approve-plan", member: "m-1" }).catch((e) => e);
    expect(refused).toBeInstanceOf(TaskError);
    expect((refused as TaskError).status).toBe(403);
    expect(r.sent).toEqual([]);
    expect(r.modes).toEqual([]);
    expect(r.tasks.get(t.id)!.task.plan?.state).toBe("proposed");
  });

  it("a small Task runs straight: no plan, no mode change, today's briefing", async () => {
    const r = rig();
    const s = r.chat("Login");
    const t = await r.make(SMALL);
    expect(t.planMode).toBeUndefined();
    const started = await r.tasks.act(r.pid, t.id, { action: "go", sessionId: s.id });
    expect(started.plan).toBeUndefined();
    expect(r.modes).toEqual([]);
    expect(r.sent[0]!.text).not.toMatch(/plan-first/);
  });

  it("the mode switches before the Task starts, the person's choice stands over the decider, and not after", async () => {
    const r = rig();
    const s = r.chat("Billing");
    const t = await r.make(BIG);
    const straight = await r.tasks.act(r.pid, t.id, { action: "plan-mode", planFirst: false });
    expect(straight.planMode).toMatchObject({ first: false, by: "person" });
    const started = await r.tasks.act(r.pid, t.id, { action: "go", sessionId: s.id });
    expect(started.plan).toBeUndefined();
    expect(r.modes).toEqual([]);
    await expect(r.tasks.act(r.pid, t.id, { action: "plan-mode", planFirst: true })).rejects.toThrow(/already/);

    const q = rig();
    const qs = q.chat("Login");
    const small = await q.make(SMALL);
    const on = await q.tasks.act(q.pid, small.id, { action: "plan-mode", planFirst: true });
    expect(on.planMode).toMatchObject({ first: true, by: "person" });
    const go = await q.tasks.act(q.pid, small.id, { action: "go", sessionId: qs.id });
    expect(go.plan?.state).toBe("proposed");
    await expect(q.tasks.act(q.pid, small.id, { action: "plan-mode" })).rejects.toThrow(/planFirst/);
  });
});
