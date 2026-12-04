import { describe, expect, it } from "vitest";
import {
  apply,
  claimRefusal,
  lineable,
  newTask,
  offerable,
  refusal,
  TASK_MOVES,
  unboundDue,
  whoMay,
  type TaskAction,
  type TaskEvent,
} from "./room-task-lifecycle.js";
import { TASK_UNBOUND_MS, type RoomTask } from "./room-task-types.js";
import type { TaskState } from "../shared/room-documents.js";

const STATES: TaskState[] = ["waiting", "working", "blocked", "done", "dropped"];

const task = (state: TaskState, extra: Partial<RoomTask> = {}): RoomTask => ({
  id: "task:1",
  messageId: "m1",
  text: "fix it",
  title: "fix it",
  state,
  discussion: [],
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});
const handed = { sessionId: "s1", duckId: "d1", title: "Pip", turnId: "s1:t1", newThread: false };

describe("newTask", () => {
  it("is a waiting Task, with the optional parts only when given", () => {
    const t = newTask({ id: "a", messageId: "m", text: "x", title: "x", discussion: [], createdAt: 5, at: 6 });
    expect(t).toEqual({
      id: "a",
      messageId: "m",
      text: "x",
      title: "x",
      state: "waiting",
      discussion: [],
      createdAt: 5,
      updatedAt: 6,
    });
    const p = newTask({
      id: "a",
      messageId: "m",
      text: "x",
      title: "x",
      discussion: [],
      createdAt: 5,
      at: 6,
      proposed: true,
      parentTaskId: "p",
    });
    expect(p).toMatchObject({ proposed: true, parentTaskId: "p" });
  });
});

describe("TASK_MOVES", () => {
  it("is the table of legal moves", () => {
    expect(TASK_MOVES).toEqual({
      waiting: ["working", "dropped"],
      working: ["waiting", "blocked", "done", "dropped"],
      blocked: ["working", "dropped"],
      done: [],
      dropped: [],
    });
  });
});

// [state, extra flags] to the refusal (message, status) or null, per action.
type Row = [TaskState, Partial<RoomTask>, [string, number] | null];
const R = (m: string, s = 409): [string, number] => [m, s];
const WAIT_ONLY = (act: TaskAction, extra: Partial<RoomTask> = {}): Row[] => [
  ["waiting", extra, null],
  ["working", {}, R("That task has already been taken up by a Duck.")],
  ["blocked", {}, R("That task has already been taken up by a Duck.")],
  ["done", {}, R("That task has already been taken up by a Duck.")],
  ["dropped", {}, R("That task was dropped.")],
];
const TABLE: Record<string, Row[]> = {
  go: WAIT_ONLY("go"),
  new: WAIT_ONLY("new"),
  reroute: WAIT_ONLY("reroute"),
  allow: [
    ["waiting", { claim: { sessionId: "s", title: "t", at: 1, status: "asking" } }, null],
    ["waiting", {}, R("No Duck is asking to take this task.")],
    [
      "waiting",
      { claim: { sessionId: "s", title: "t", at: 1, status: "denied" } },
      R("No Duck is asking to take this task."),
    ],
    ["working", {}, R("That task has already been taken up by a Duck.")],
    ["dropped", {}, R("That task was dropped.")],
  ],
  deny: [
    ["waiting", { claim: { sessionId: "s", title: "t", at: 1, status: "asking" } }, null],
    ["waiting", {}, R("No Duck is asking to take this task.")],
    ["done", {}, R("That task has already been taken up by a Duck.")],
    ["dropped", {}, R("That task was dropped.")],
  ],
  approve: [
    ["waiting", { approval: { by: "m", name: "M" } }, null],
    ["waiting", {}, R("That task is not waiting for approval.")],
    ["working", { approval: { by: "m", name: "M" } }, R("That task has already been taken up by a Duck.")],
    ["dropped", {}, R("That task was dropped.")],
  ],
  drop: [
    ["waiting", {}, null],
    ["working", {}, null],
    ["blocked", {}, null],
    ["done", {}, R("That task is done.")],
    ["dropped", {}, R("That task was already dropped.")],
  ],
  pause: [
    ["waiting", {}, null],
    ["working", {}, null],
    ["waiting", { paused: { at: 1 } }, R("That task is already paused.")],
    ["blocked", {}, R("That task cannot be paused.")],
    ["done", {}, R("That task cannot be paused.")],
    ["dropped", {}, R("That task cannot be paused.")],
  ],
  resume: [
    ["waiting", { paused: { at: 1 } }, null],
    ["working", { paused: { at: 1 }, handedTo: handed }, null],
    ["blocked", { handedTo: handed }, null],
    ["blocked", { paused: { at: 1 } }, null],
    ["blocked", {}, R("That task is not paused.")],
    ["waiting", {}, R("That task is not paused.")],
    ["working", {}, R("That task is not paused.")],
    ["done", { paused: { at: 1 } }, R("That task is not paused.")],
    ["dropped", {}, R("That task is not paused.")],
  ],
  continue: [
    ["working", { stopped: { by: "me", at: 1 }, handedTo: handed }, null],
    ["working", { stopped: { by: "me", at: 1 } }, R("That task is not stopped.")],
    ["working", { handedTo: handed }, R("That task is not stopped.")],
    [
      "working",
      { stopped: { by: "me", at: 1 }, paused: { at: 1 }, handedTo: handed },
      R("That task is paused; resume it."),
    ],
    ["waiting", { stopped: { by: "me", at: 1 } }, R("That task is not stopped.")],
    ["blocked", { stopped: { by: "me", at: 1 } }, R("That task is not stopped.")],
    ["done", {}, R("That task is not stopped.")],
  ],
  "approve-plan": [
    ["working", { plan: { state: "proposed" }, handedTo: handed }, null],
    ["working", { plan: { state: "approved" }, handedTo: handed }, R("That task has no plan waiting for approval.")],
    ["working", { handedTo: handed }, R("That task has no plan waiting for approval.")],
    ["working", { plan: { state: "proposed" } }, R("That task has no plan waiting for approval.")],
    ["waiting", { plan: { state: "proposed" }, handedTo: handed }, R("That task has no plan waiting for approval.")],
    ["done", { plan: { state: "proposed" } }, R("That task has no plan waiting for approval.")],
  ],
  "plan-mode": [
    ["waiting", {}, null],
    ["working", {}, R("That task has already started.")],
    ["blocked", {}, R("That task has already started.")],
    ["done", {}, R("That task has already started.")],
    ["dropped", {}, R("That task has already started.")],
  ],
};

describe("refusal", () => {
  for (const [action, rows] of Object.entries(TABLE)) {
    describe(action, () => {
      for (const [state, extra, want] of rows) {
        const flags = Object.keys(extra).join("+") || "plain";
        it(`${state} (${flags}): ${want ? `${want[1]} ${want[0]}` : "allowed"}`, () => {
          const t = task(state, extra);
          // Allow and deny check for an asking Duck after the body's place and trim (claimRefusal).
          const got =
            refusal(t, action as TaskAction) ?? (action === "allow" || action === "deny" ? claimRefusal(t) : null);
          if (!want) expect(got).toBeNull();
          else expect([got?.message, got?.status]).toEqual(want);
        });
      }
    });
  }

  describe("claim", () => {
    const asking = (sessionId: string, status: "asking" | "allowed" | "denied") => ({
      claim: { sessionId, title: "t", at: 1, status },
    });
    const cases: Array<[string, TaskState, Partial<RoomTask>, [string, number] | null]> = [
      ["open", "waiting", {}, null],
      ["another denied", "waiting", asking("other", "denied"), null],
      ["working", "working", {}, R("That task is no longer open.")],
      ["dropped", "dropped", {}, R("That task is no longer open.")],
      [
        "awaiting approval",
        "waiting",
        { approval: { by: "m", name: "M" } },
        R("That task is waiting for the Owner's approval."),
      ],
      ["paused", "waiting", { paused: { at: 1 } }, R("That task is paused.")],
      ["asked already", "waiting", asking("me", "asking"), R("You have already asked to take this job.")],
      ["allowed already", "waiting", asking("me", "allowed"), R("You have already asked to take this job.")],
      ["denied me", "waiting", asking("me", "denied"), R("The person said no to you taking this job.")],
      ["another asking", "waiting", asking("other", "asking"), R("Another chat has already asked to take this job.")],
    ];
    for (const [name, state, extra, want] of cases) {
      it(name, () => {
        const got = refusal(task(state, extra), "claim", { sessionId: "me" });
        if (!want) expect(got).toBeNull();
        else expect([got?.message, got?.status]).toEqual(want);
      });
    }
  });
});

describe("whoMay", () => {
  it("only the Owner approves a plan", () => {
    expect(whoMay("approve-plan", { id: "m" })).toMatchObject({
      message: "Only the Owner can approve a plan.",
      status: 403,
    });
    expect(whoMay("approve-plan", undefined)).toBeNull();
    expect(whoMay("go", { id: "m" })).toBeNull();
  });
});

describe("line predicates", () => {
  it("offerable: waiting, no approval, not paused, claim rules", () => {
    expect(offerable(task("waiting"), "me")).toBe(true);
    expect(offerable(task("working"), "me")).toBe(false);
    expect(offerable(task("waiting", { approval: { by: "m", name: "M" } }), "me")).toBe(false);
    expect(offerable(task("waiting", { paused: { at: 1 } }), "me")).toBe(false);
    const claim = (sessionId: string, status: "asking" | "allowed" | "denied") => ({
      claim: { sessionId, title: "t", at: 1, status },
    });
    expect(offerable(task("waiting", claim("other", "asking")), "me")).toBe(false);
    expect(offerable(task("waiting", claim("other", "denied")), "me")).toBe(true);
    expect(offerable(task("waiting", claim("me", "denied")), "me")).toBe(false);
    expect(offerable(task("waiting", claim("me", "asking")), "me")).toBe(true);
  });

  it("lineable: in line, waiting, not paused, not proposed, nobody asking", () => {
    expect(lineable(task("waiting", { inLine: true }))).toBe(true);
    expect(lineable(task("waiting"))).toBe(false);
    expect(lineable(task("working", { inLine: true }))).toBe(false);
    expect(lineable(task("waiting", { inLine: true, paused: { at: 1 } }))).toBe(false);
    expect(lineable(task("waiting", { inLine: true, proposed: true }))).toBe(false);
    expect(
      lineable(task("waiting", { inLine: true, claim: { sessionId: "s", title: "t", at: 1, status: "asking" } })),
    ).toBe(false);
    expect(
      lineable(task("waiting", { inLine: true, claim: { sessionId: "s", title: "t", at: 1, status: "denied" } })),
    ).toBe(true);
  });

  it("unboundDue: a working, handed, free Task idle long enough", () => {
    const t = task("working", { handedTo: handed, updatedAt: 1000 });
    expect(unboundDue(t, 1000 + TASK_UNBOUND_MS)).toBe(true);
    expect(unboundDue(t, 1000 + TASK_UNBOUND_MS - 1)).toBe(false);
    expect(unboundDue({ ...t, stopped: { by: "x", at: 1 } }, 1e9)).toBe(false);
    expect(unboundDue({ ...t, paused: { at: 1 } }, 1e9)).toBe(false);
    expect(unboundDue(task("waiting", { handedTo: handed }), 1e9)).toBe(false);
    expect(unboundDue(task("working"), 1e9)).toBe(false);
  });
});

describe("apply", () => {
  const held = (): Partial<RoomTask> => ({
    stopped: { by: "me", at: 1 },
    paused: { at: 1 },
    failures: 2,
    needsYou: { reason: "r", at: 1 },
    inLine: true,
    approval: { by: "m", name: "M" },
  });

  it("an illegal move throws", () => {
    const illegal: Array<[TaskState, TaskEvent]> = [
      ["done", { type: "drop" }],
      ["dropped", { type: "drop" }],
      ["done", { type: "hand", to: handed }],
      ["dropped", { type: "hand", to: handed }],
      ["waiting", { type: "unbound" }],
      ["waiting", { type: "turn-ended", outcome: "finished", taskPause: false, now: 1 }],
      ["blocked", { type: "turn-ended", outcome: "finished", taskPause: false, now: 1 }],
      ["dropped", { type: "resume", now: 1 }],
      ["done", { type: "resume", now: 1 }],
    ];
    for (const [state, event] of illegal) {
      expect(() => apply(task(state, { handedTo: { ...handed } }), event), `${state} ${event.type}`).toThrow(
        /illegal task move/,
      );
    }
  });

  it("every state pair outside TASK_MOVES is refused by the applier", () => {
    const into: Record<TaskState, TaskEvent> = {
      waiting: { type: "hand-failed" },
      working: { type: "hand", to: handed },
      blocked: { type: "unbound" },
      done: { type: "turn-ended", outcome: "finished", taskPause: false, now: 1 },
      dropped: { type: "drop" },
    };
    for (const from of STATES) {
      for (const to of STATES) {
        if (from === to) continue;
        const legal = TASK_MOVES[from].includes(to);
        const t = task(from, { handedTo: { ...handed } });
        // `blocked` is also reached by a failed turn; the unbound event is the plain way.
        if (legal) expect(() => apply(t, into[to]), `${from} to ${to}`).not.toThrow();
        else expect(() => apply(t, into[to]), `${from} to ${to}`).toThrow();
      }
    }
  });

  it("take-up clears proposed and approval only", () => {
    const t = task("waiting", { ...held(), proposed: true });
    expect(apply(t, { type: "take-up" })).toEqual([]);
    expect(t.proposed).toBeUndefined();
    expect(t.approval).toBeUndefined();
    expect(t.inLine).toBe(true);
    expect(t.state).toBe("waiting");
  });

  it("approve clears approval; line joins the line and asks to start it", () => {
    const t = task("waiting", { approval: { by: "m", name: "M" } });
    expect(apply(t, { type: "approve", line: false })).toEqual([]);
    expect(t.approval).toBeUndefined();
    expect(t.inLine).toBeUndefined();
    const u = task("waiting", { approval: { by: "m", name: "M" } });
    expect(apply(u, { type: "approve", line: true })).toEqual([{ type: "start-soon" }]);
    expect(u.inLine).toBe(true);
    expect(apply(task("waiting", { inLine: true }), { type: "approve", line: false })).toEqual([
      { type: "start-soon" },
    ]);
  });

  it("hand: waiting to working with the Duck; place and plan only when given", () => {
    const a = task("waiting");
    expect(apply(a, { type: "hand", to: handed })).toEqual([]);
    expect(a).toMatchObject({ state: "working", handedTo: handed });
    expect(a.plan).toBeUndefined();
    expect(a.place).toBeUndefined();
    const b = task("waiting");
    apply(b, {
      type: "hand",
      to: handed,
      place: { kind: "new", branch: "x" },
      plan: { priorMode: "bypassPermissions" },
    });
    expect(b).toMatchObject({
      state: "working",
      place: { kind: "new", branch: "x" },
      plan: { state: "proposed", priorMode: "bypassPermissions" },
    });
  });

  it("plan-proposed sets the plan without a state change", () => {
    const t = task("working", { handedTo: handed });
    apply(t, { type: "plan-proposed", priorMode: "default" });
    expect(t).toMatchObject({ state: "working", plan: { state: "proposed", priorMode: "default" } });
  });

  it("hand-failed: back to waiting, the Duck forgotten", () => {
    const t = task("waiting");
    apply(t, { type: "hand", to: { ...handed } });
    expect(apply(t, { type: "hand-failed" })).toEqual([]);
    expect(t.state).toBe("waiting");
    expect(t.handedTo).toBeUndefined();
  });

  it("claim, deny and allow only touch the claim", () => {
    const t = task("waiting");
    apply(t, { type: "claim", claim: { sessionId: "s", title: "t", at: 1, status: "asking" } });
    expect(t.claim?.status).toBe("asking");
    apply(t, { type: "deny" });
    expect(t.claim?.status).toBe("denied");
    apply(t, { type: "claim-allowed" });
    expect(t.claim?.status).toBe("allowed");
    expect(t.state).toBe("waiting");
  });

  describe("drop", () => {
    for (const from of ["waiting", "blocked"] as const) {
      it(`${from}: dropped, held flags cleared, line asked, nobody told`, () => {
        const t = task(from, {
          ...held(),
          plan: { state: "proposed" },
          ...(from === "blocked" ? { handedTo: { ...handed } } : {}),
        });
        expect(apply(t, { type: "drop" })).toEqual([{ type: "start-waiting" }]);
        expect(t.state).toBe("dropped");
        for (const k of ["stopped", "paused", "needsYou", "inLine", "approval"] as const) expect(t[k]).toBeUndefined();
        expect(t.failures).toBe(2);
        expect(t.plan).toEqual({ state: "proposed" });
      });
    }
    it("working with a Duck: the Duck is told", () => {
      const t = task("working", { handedTo: { ...handed }, title: "Ship it" });
      expect(apply(t, { type: "drop" })).toEqual([
        { type: "start-waiting" },
        {
          type: "tell",
          sessionId: "s1",
          text: '[Room] The task "Ship it" was dropped. Stop work on it unless you are asked to continue.',
        },
      ]);
      expect(t.state).toBe("dropped");
    });
  });

  it("pause: holds, keeps the state, interrupts a working Task's chat", () => {
    const w = task("working", { handedTo: handed });
    expect(apply(w, { type: "pause", at: 9 })).toEqual([{ type: "interrupt", sessionId: "s1" }]);
    expect(w).toMatchObject({ state: "working", paused: { at: 9 } });
    const q = task("waiting");
    expect(apply(q, { type: "pause", at: 9 })).toEqual([]);
    expect(q).toMatchObject({ state: "waiting", paused: { at: 9 } });
  });

  it("stop marks the Task stopped by name and keeps its state", () => {
    const t = task("working", { handedTo: handed });
    expect(apply(t, { type: "stop", by: "Sam", at: 5 })).toEqual([]);
    expect(t).toMatchObject({ state: "working", stopped: { by: "Sam", at: 5 } });
  });

  describe("resume", () => {
    it("a paused waiting Task re-enters the line", () => {
      const t = task("waiting", { paused: { at: 1 }, inLine: true });
      expect(apply(t, { type: "resume", now: 7 })).toEqual([{ type: "start-soon" }]);
      expect(t.paused).toBeUndefined();
      expect(t.state).toBe("waiting");
      expect(apply(task("waiting", { paused: { at: 1 } }), { type: "resume", now: 7 })).toEqual([]);
    });
    it("a held or blocked Task with a Duck works again; the failure count stays", () => {
      for (const from of ["working", "blocked"] as const) {
        const t = task(from, { ...held(), handedTo: { ...handed } });
        expect(apply(t, { type: "resume", now: 7 })).toEqual([]);
        expect(t).toMatchObject({ state: "working", resumedAt: 7, updatedAt: 7, failures: 2, inLine: true });
        for (const k of ["paused", "stopped", "needsYou"] as const) expect(t[k]).toBeUndefined();
        expect(t.handedTo?.turnId).toBeUndefined();
      }
    });
  });

  it("continue: clears stopped, failures, needsYou and the bound turn; stays working", () => {
    const t = task("working", { ...held(), handedTo: { ...handed } });
    expect(apply(t, { type: "continue", now: 8 })).toEqual([]);
    expect(t).toMatchObject({ state: "working", resumedAt: 8, updatedAt: 8, paused: { at: 1 }, inLine: true });
    for (const k of ["stopped", "failures", "needsYou"] as const) expect(t[k]).toBeUndefined();
    expect(t.handedTo?.turnId).toBeUndefined();
  });

  it("approve-plan: the plan is approved, the bound turn is released", () => {
    const t = task("working", { plan: { state: "proposed", priorMode: "m" }, handedTo: { ...handed } });
    expect(apply(t, { type: "approve-plan", now: 3 })).toEqual([]);
    expect(t).toMatchObject({
      state: "working",
      plan: { state: "approved", priorMode: "m" },
      resumedAt: 3,
      updatedAt: 3,
    });
    expect(t.handedTo?.turnId).toBeUndefined();
  });

  it("unbound: working to blocked, flags kept", () => {
    const t = task("working", { handedTo: handed, failures: 1 });
    expect(apply(t, { type: "unbound" })).toEqual([]);
    expect(t).toMatchObject({ state: "blocked", failures: 1 });
  });

  describe("turn-ended", () => {
    const end = (
      t: RoomTask,
      outcome: "finished" | "stopped" | "error" | undefined,
      taskPause = true,
      reply?: string,
    ) => apply(t, { type: "turn-ended", outcome, taskPause, now: 50, ...(reply ? { reply } : {}) });
    const working = (extra: Partial<RoomTask> = {}) => task("working", { handedTo: { ...handed }, ...extra });

    it("finished: done, stopped cleared, failures/needsYou/paused cleared with the flag, result and effects", () => {
      const t = working({ ...held() });
      expect(end(t, "finished", true, "All done. More text.")).toEqual([
        { type: "done-now" },
        { type: "settle-finish" },
      ]);
      expect(t.state).toBe("done");
      expect(t.result).toBe("All done.");
      for (const k of ["stopped", "failures", "needsYou", "paused"] as const) expect(t[k]).toBeUndefined();
      expect(t.inLine).toBe(true);
    });
    it("finished with the flag off keeps paused and the failure count", () => {
      const t = working({ paused: { at: 1 }, failures: 2 });
      end(t, "finished", false);
      expect(t).toMatchObject({ state: "done", paused: { at: 1 }, failures: 2 });
    });
    it("error: blocked, a failure counted", () => {
      const t = working();
      expect(end(t, "error")).toEqual([]);
      expect(t).toMatchObject({ state: "blocked", failures: 1 });
      expect(t.needsYou).toBeUndefined();
    });
    it("the third failure in a row is needs-you, named for the Duck", () => {
      const t = working({ failures: 2 });
      end(t, "error");
      expect(t).toMatchObject({
        state: "blocked",
        failures: 3,
        needsYou: { reason: "Pip failed 3 times on this Task", at: 50 },
      });
    });
    it("failures are not counted with the flag off", () => {
      const t = working();
      end(t, "error", false);
      expect(t).toMatchObject({ state: "blocked" });
      expect(t.failures).toBeUndefined();
    });
    it("a stopped turn leaves a stopped Task working and counts nothing", () => {
      const t = working({ stopped: { by: "me", at: 1 }, failures: 1 });
      expect(end(t, "stopped")).toEqual([]);
      expect(t).toMatchObject({ state: "working", stopped: { by: "me", at: 1 }, failures: 1 });
    });
    it("a stopped turn on a paused Task is held with the flag, blocked without", () => {
      const a = working({ paused: { at: 1 } });
      end(a, "stopped", true);
      expect(a.state).toBe("working");
      const b = working({ paused: { at: 1 } });
      end(b, "stopped", false);
      expect(b.state).toBe("blocked");
    });
    it("a stopped turn nobody asked for is blocked; so is one with no outcome", () => {
      const a = working();
      end(a, "stopped");
      expect(a.state).toBe("blocked");
      const b = working();
      end(b, undefined);
      expect(b.state).toBe("blocked");
    });
    it("a blocked result still records the Duck's first sentence", () => {
      const t = working();
      end(t, "error", true, "It broke. Details.");
      expect(t.result).toBe("It broke.");
    });
    it("a plan turn ending changes nothing: the Task stays held for approval", () => {
      const t = working({ plan: { state: "proposed" } });
      const before = JSON.stringify(t);
      expect(end(t, "finished", true, "Here is the plan.")).toEqual([]);
      expect(JSON.stringify(t)).toBe(before);
    });
    it("an approved plan finishes like any Task", () => {
      const t = working({ plan: { state: "approved" } });
      expect(end(t, "finished")).toEqual([{ type: "done-now" }, { type: "settle-finish" }]);
    });
  });
});
