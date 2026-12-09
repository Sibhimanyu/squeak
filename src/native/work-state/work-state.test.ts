// WorkState's invariants (design 3.2), each through `apply` + `read` only: literal facts in, views out. No sqlite, no timers.

import { describe, expect, it } from "vitest";
import { createWorkState, memoryWorkStore, type WorkFact, type WorkReader } from "./index.js";
import { productionSink } from "./sink.js";
import { TASK_UNBOUND_MS } from "../room-task-types.js";

const POND = "pond-1";
const S = "chat-1";
const DUCK = "duck-1";

function setup() {
  const store = memoryWorkStore({
    ducks: { [S]: { pond: POND, duckId: DUCK }, "chat-2": { pond: POND, duckId: "duck-2" } },
  });
  const ws = createWorkState({ store });
  const seq: Record<string, number> = {};
  let t = 1000;
  const next = (session: string) => (seq[session] = (seq[session] ?? 0) + 1);
  const f = {
    start: (
      origin: Extract<WorkFact, { t: "turn.started" }>["origin"],
      turnId: string,
      o: Partial<Extract<WorkFact, { t: "turn.started" }>> = {},
      session = S,
    ) =>
      ws.apply({ t: "turn.started", session, seq: next(session), turnId, origin, text: "do the thing", at: ++t, ...o }),
    end: (turnId: string, o: Partial<Extract<WorkFact, { t: "turn.ended" }>> = {}, session = S) =>
      ws.apply({ t: "turn.ended", session, seq: next(session), turnId, outcome: "done", at: ++t, ...o }),
    made: (id: string) =>
      ws.apply({ t: "task.made", pond: POND, task: id, spec: { text: "fix it", title: "fix it" }, at: ++t }),
    act: (
      task: string,
      action: Extract<WorkFact, { t: "act" }>["action"],
      args?: Extract<WorkFact, { t: "act" }>["args"],
    ) => ws.apply({ t: "act", task, action, by: { id: "owner", name: "Owner" }, ...(args ? { args } : {}), at: ++t }),
    hand: (task: string) =>
      ws.apply({
        t: "act",
        task,
        action: "go",
        by: { id: "owner", name: "Owner" },
        args: { to: { sessionId: S, duckId: DUCK, title: "Duck", newThread: false } },
        at: ++t,
      }),
    ducklings: (items: { id: string; name: string; status: "running" | "done" | "failed" }[], session = S) =>
      ws.apply({ t: "ducklings", session, items, at: ++t }),
    tick: (at: number) => ws.apply({ t: "tick", at }),
  };
  const task = (id: string) => ws.read({ task: id }).tasks[0];
  const duck = () => ws.read({ duck: DUCK }).ducks[0];
  return { ws, store, f, task, duck };
}

describe("done needs the turn ended and no running Duckling", () => {
  it("a ducklings snapshot ending the last one flips working to done with no turn event, effects once", () => {
    const { f, task } = setup();
    f.made("t1");
    f.hand("t1");
    f.start({ kind: "task", taskId: "t1" }, "u1");
    f.ducklings([{ id: "d1", name: "Scout", status: "running" }]);
    const ended = f.end("u1", { reply: "All fixed. Details follow." });
    expect(task("t1")!.status.k).toBe("working");
    expect(ended.effects.some((e) => e.type === "react")).toBe(false);
    const done = f.ducklings([{ id: "d1", name: "Scout", status: "done" }]);
    const v = task("t1")!;
    expect(v.status).toMatchObject({ k: "done", outcome: { sentence: "All fixed." } });
    expect(done.effects.filter((e) => e.type === "react")).toHaveLength(1);
    expect(done.effects.filter((e) => e.type === "writeOutcome")).toHaveLength(1);
    const again = f.ducklings([{ id: "d1", name: "Scout", status: "done" }]);
    expect(again.effects).toEqual([]);
    expect(again.changes).toEqual([]);
  });
});

describe("one working rule", () => {
  it("DuckView.working is an open turn OR a running Duckling, whatever the origin", () => {
    const { f, duck } = setup();
    f.start({ kind: "thread", duckId: DUCK }, "u1");
    expect(duck()!.working).toBe(true);
    f.ducklings([{ id: "d1", name: "Scout", status: "running" }]);
    f.end("u1");
    expect(duck()!.working).toBe(true);
    f.ducklings([]);
    expect(duck()!.working).toBe(false);
    f.start({ kind: "mention", postId: "p1" }, "u2");
    expect(duck()!.working).toBe(true);
  });

  it("WorkReader reflects the rule and offers no write", () => {
    const { ws, f } = setup();
    const reader: WorkReader = ws;
    const seen: string[] = [];
    const off = reader.watch((c) => seen.push(`${c.kind}:${c.id}`));
    expect(reader.duck(DUCK)).toBeNull();
    f.start({ kind: "auto", by: "squeak" }, "u1");
    expect(reader.duck(DUCK)?.working).toBe(true);
    expect(reader.ducksOf(POND).map((d) => d.id)).toEqual([DUCK]);
    f.end("u1");
    expect(reader.duck(DUCK)?.working).toBe(false);
    f.ducklings([{ id: "d1", name: "Scout", status: "running" }]);
    expect(reader.duck(DUCK)?.working).toBe(true);
    expect(reader.ducksOf("nope")).toEqual([]);
    expect(seen).toContain(`duck:${DUCK}`);
    off();
    const n = seen.length;
    f.ducklings([]);
    expect(seen).toHaveLength(n);
  });
});

describe("needs-you", () => {
  it("entered by a request with a Need, left by the request resolving", () => {
    const { ws, f, duck, task } = setup();
    f.made("t1");
    f.hand("t1");
    f.start({ kind: "task", taskId: "t1" }, "u1");
    const need = { kind: "approval" as const, requestId: "r1", command: "rm -rf x", why: "clean" };
    const r = ws.apply({ t: "request", session: S, id: "r1", need, at: 5000 });
    expect(r.effects).toContainEqual(expect.objectContaining({ type: "wake" }));
    expect(duck()!.need).toEqual(need);
    expect(task("t1")!.status).toMatchObject({ k: "needsYou", need });
    ws.apply({ t: "request", session: S, id: "r1", need: null, at: 5001 });
    expect(duck()!.need).toBeUndefined();
    expect(task("t1")!.status.k).toBe("working");
  });

  it("entered by a numbered question in the reply, left by act answer", () => {
    const { f, task, duck } = setup();
    f.made("t1");
    f.hand("t1");
    f.start({ kind: "task", taskId: "t1" }, "u1");
    f.end("u1", { reply: "Which one do you want?\n1. Fast\n2. Safe" });
    const v = task("t1")!;
    expect(v.status).toMatchObject({ k: "needsYou", need: { kind: "question", options: ["Fast", "Safe"] } });
    f.act("t1", "answer");
    expect(duck()!.need).toBeUndefined();
    expect(task("t1")!.status.k).toBe("working");
  });

  it("a request's Need is left when the turn ends", () => {
    const { ws, f, duck } = setup();
    f.start({ kind: "thread", duckId: DUCK }, "u1");
    ws.apply({
      t: "request",
      session: S,
      id: "r1",
      need: { kind: "approval", requestId: "r1", command: "ls", why: "look" },
      at: 5000,
    });
    expect(duck()!.need).toBeDefined();
    f.end("u1", { outcome: "stopped" });
    expect(duck()!.need).toBeUndefined();
  });
});

describe("origin binds the turn", () => {
  it("by taskId, never by text", () => {
    const { f, task } = setup();
    f.made("a");
    f.made("b");
    f.hand("a");
    f.act("b", "go", { to: { sessionId: "chat-2", duckId: "duck-2", title: "Duck", newThread: false } });
    // the text names task a, the origin names b on chat-2: b is bound
    f.start({ kind: "task", taskId: "b" }, "u1", { text: "fix it" }, "chat-2");
    f.end("u1", { reply: "Done it." }, "chat-2");
    expect(task("b")!.status.k).toBe("done");
    expect(task("a")!.status.k).toBe("working");
  });
});

describe("version and replay", () => {
  it("moves only on drawn changes: a no-op returns no change", () => {
    const { ws, f, task } = setup();
    f.made("t1");
    const v1 = task("t1")!.version;
    const r = ws.apply({
      t: "routed",
      task: "t1",
      route: { duck: "new", duckId: "duck-1", reason: "r", by: "decider" },
      at: 9,
    });
    expect(r.changes).toHaveLength(1);
    expect(task("t1")!.version).toBe(v1 + 1);
    const again = ws.apply({
      t: "routed",
      task: "t1",
      route: { duck: "new", duckId: "duck-1", reason: "r", by: "decider" },
      at: 10,
    });
    expect(again.changes).toEqual([]);
    expect(task("t1")!.version).toBe(v1 + 1);
    expect(f.tick(11).changes).toEqual([]);
  });

  it("a replayed (session, seq) is a no-op", () => {
    const { ws, duck } = setup();
    const fact: WorkFact = {
      t: "turn.started",
      session: S,
      seq: 1,
      turnId: "u1",
      origin: { kind: "thread", duckId: DUCK },
      text: "Hi",
      at: 1,
    };
    expect(ws.apply(fact).changes).toHaveLength(1);
    const v = duck()!.version;
    expect(ws.apply(fact)).toEqual({ changes: [], effects: [] });
    expect(duck()!.version).toBe(v);
    // an older seq after a newer one is also ignored
    ws.apply({ t: "turn.ended", session: S, seq: 2, turnId: "u1", outcome: "done", at: 2 });
    ws.apply({
      t: "turn.started",
      session: S,
      seq: 1,
      turnId: "u9",
      origin: { kind: "thread", duckId: DUCK },
      text: "x",
      at: 3,
    });
    expect(duck()!.working).toBe(false);
  });

  it("a persistence failure keeps nothing, so the same fact applies on retry", () => {
    const { ws, store, duck } = setup();
    const fact: WorkFact = {
      t: "turn.started",
      session: S,
      seq: 1,
      turnId: "u1",
      origin: { kind: "thread", duckId: DUCK },
      text: "Hi",
      at: 1,
    };
    store.failNextCommit();
    expect(ws.apply(fact)).toEqual({ changes: [], effects: [] });
    expect(duck()).toBeUndefined();
    expect(ws.apply(fact).changes).toHaveLength(1);
    expect(duck()!.working).toBe(true);
  });

  it("an unknown session or a turn.ended with no start is ignored, never thrown", () => {
    const { ws, f, duck } = setup();
    expect(ws.apply({ t: "turn.ended", session: "ghost", seq: 1, turnId: "u", outcome: "done", at: 1 })).toEqual({
      changes: [],
      effects: [],
    });
    expect(f.end("never-started").changes).toEqual([]);
    expect(duck()?.working ?? false).toBe(false);
  });
});

describe("outcome", () => {
  it("falls back to the reply's first sentence, then is replaced once by an outcome fact", () => {
    const { ws, f, task } = setup();
    f.made("t1");
    f.hand("t1");
    f.start({ kind: "task", taskId: "t1" }, "u1");
    f.end("u1", { reply: "Fixed the bug. More words." });
    expect(task("t1")!.status).toMatchObject({ k: "done", outcome: { sentence: "Fixed the bug." } });
    ws.apply({
      t: "outcome",
      task: "t1",
      outcome: { sentence: "Fixed the login bug.", bullets: ["a", "b", "c", "d", "e"], chips: [] },
      at: 50,
    });
    expect(task("t1")!.status).toMatchObject({
      k: "done",
      outcome: { sentence: "Fixed the login bug.", bullets: ["a", "b", "c", "d"] },
    });
    ws.apply({ t: "outcome", task: "t1", outcome: { sentence: "Second try.", bullets: [], chips: [] }, at: 51 });
    expect((task("t1")!.status as { outcome: { sentence: string } }).outcome.sentence).toBe("Fixed the login bug.");
  });
});

describe("thread and outside turns", () => {
  it("a thread origin turn produces no Task, no card change, no moment (the Hi case)", () => {
    const { ws, f, duck } = setup();
    const r = f.start({ kind: "thread", duckId: DUCK }, "u1", { text: "Hi" });
    f.end("u1", { reply: "Hello! How can I help?" });
    expect(ws.read({ pond: POND }).tasks).toEqual([]);
    expect(r.changes.every((c) => c.kind === "duck")).toBe(true);
    expect(r.effects).toEqual([]);
    expect(duck()).toMatchObject({ working: false });
  });

  it("an outside turn opens one Task only if the Duck holds no unsettled Task, and admitOutside allows it", () => {
    const { ws, f, task } = setup();
    f.start({ kind: "outside" }, "u1", { admitOutside: false });
    f.end("u1");
    expect(ws.read({ pond: POND }).tasks).toEqual([]);
    f.start({ kind: "outside" }, "u2", { text: "Refactor the parser. Carefully." });
    const tasks = ws.read({ pond: POND }).tasks;
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ origin: "outside", status: { k: "working" } });
    // a second outside turn on the unsettled Task adds none
    f.end("u2", { outcome: "stopped" });
    f.start({ kind: "outside" }, "u3");
    expect(ws.read({ pond: POND }).tasks).toHaveLength(1);
    expect(task(tasks[0]!.id)).toBeDefined();
    // once it is settled, the next outside turn opens a new one
    f.end("u3", { reply: "Done." });
    f.start({ kind: "outside" }, "u4");
    expect(ws.read({ pond: POND }).tasks.length).toBeGreaterThanOrEqual(1);
  });

  it("settled Task: a later outside turn opens a new one", () => {
    const { ws, f } = setup();
    f.start({ kind: "outside" }, "u1");
    f.end("u1", { reply: "Done." });
    expect(ws.read({ pond: POND }).tasks[0]!.status.k).toBe("done");
    f.start({ kind: "outside" }, "u2");
    expect(ws.read({ pond: POND }).tasks).toHaveLength(2);
  });
});

describe("failures and the unbound timeout", () => {
  it("an unbound handed Task fails on tick after TASK_UNBOUND_MS", () => {
    const { f, task } = setup();
    f.made("t1");
    f.hand("t1");
    const at = task("t1")!.changedAt;
    expect(f.tick(at + 1).changes).toEqual([]);
    const r = f.tick(at + TASK_UNBOUND_MS + 10_000);
    expect(r.changes.length).toBeGreaterThan(0);
    expect(task("t1")!.status.k).toBe("failed");
  });

  it("three failed turns in a row need you", () => {
    const { f, task } = setup();
    f.made("t1");
    f.hand("t1");
    for (let i = 1; i <= 3; i++) {
      f.start({ kind: "task", taskId: "t1" }, `u${i}`);
      f.end(`u${i}`, { outcome: "failed", reply: "It broke." });
      if (i < 3) {
        expect(task("t1")!.status.k).toBe("failed");
        f.act("t1", "resume");
      }
    }
    expect(task("t1")!.status).toMatchObject({ k: "needsYou", need: { kind: "failures", count: 3 } });
  });
});

describe("routing", () => {
  it("is stamped on routed with duck new/existing, lastWorkedAt and reason", () => {
    const { ws, f, task } = setup();
    f.made("t1");
    const route = {
      duck: "existing" as const,
      duckId: DUCK,
      lastWorkedAt: 123,
      reason: "worked on the icon",
      by: "decider" as const,
    };
    ws.apply({ t: "routed", task: "t1", route, at: 5 });
    expect(task("t1")!.routing).toEqual(route);
  });
});

describe("L4d: wake and the Duck's own post", () => {
  it("a running Duckling that reports in emits one duckling wake for its chat; a first sighting or a still-running one does not", () => {
    const { f } = setup();
    expect(f.ducklings([{ id: "d1", name: "Scout", status: "running" }]).effects).toEqual([]);
    expect(f.ducklings([{ id: "d1", name: "Scout", status: "running" }]).effects).toEqual([]);
    const r = f.ducklings([{ id: "d1", name: "Scout", status: "done" }]);
    expect(r.effects.filter((e) => e.type === "wake")).toEqual([{ type: "wake", reason: "duckling", session: S }]);
    expect(f.ducklings([{ id: "d1", name: "Scout", status: "done" }]).effects).toEqual([]);
    // one that vanishes from the list ended too
    f.ducklings([{ id: "d2", name: "Scout", status: "running" }]);
    expect(f.ducklings([]).effects).toContainEqual({ type: "wake", reason: "duckling", session: S });
  });

  it("the Duck's own Room post is the outcome, with no writer effect; without one the writer runs", () => {
    const { f, task, ws } = setup();
    f.made("t1");
    f.hand("t1");
    f.start({ kind: "task", taskId: "t1" }, "u1");
    const r = f.end("u1", { reply: "Long reply. More.", ownPost: "I fixed rounding. Tests pass." });
    expect(task("t1")!.status).toMatchObject({ k: "done", outcome: { sentence: "I fixed rounding. Tests pass." } });
    expect(r.effects.some((e) => e.type === "writeOutcome")).toBe(false);
    // a late writer fact changes nothing: the outcome is final
    ws.apply({ t: "outcome", task: "t1", outcome: { sentence: "other", bullets: [], chips: [] }, at: 9999 });
    expect(task("t1")!.status).toMatchObject({ outcome: { sentence: "I fixed rounding. Tests pass." } });
    f.made("t2");
    f.hand("t2");
    f.start({ kind: "task", taskId: "t2" }, "u2");
    const none = f.end("u2", { reply: "Done it. Yes." });
    expect(none.effects.filter((e) => e.type === "writeOutcome")).toHaveLength(1);
  });

  it("an own post survives a Duckling still running at the turn's end", () => {
    const { f, task } = setup();
    f.made("t1");
    f.hand("t1");
    f.start({ kind: "task", taskId: "t1" }, "u1");
    f.ducklings([{ id: "d1", name: "Scout", status: "running" }]);
    f.end("u1", { reply: "ok", ownPost: "Own words." });
    const r = f.ducklings([{ id: "d1", name: "Scout", status: "done" }]);
    expect(task("t1")!.status).toMatchObject({ k: "done", outcome: { sentence: "Own words." } });
    expect(r.effects.some((e) => e.type === "writeOutcome")).toBe(false);
  });
});

describe("productionSink wake", () => {
  it("a needsYou wake wakes no Duck", () => {
    const calls: string[] = [];
    productionSink({
      taskOf: () => null,
      startWaiting: () => {},
      startSoon: () => {},
      tell: async () => {},
      react: () => {},
      wake: (s) => calls.push(s),
      apply: () => {},
      now: () => 0,
    }).run([{ type: "wake", reason: "needsYou", session: "chat-1" }]);
    expect(calls).toEqual([]);
  });
});
