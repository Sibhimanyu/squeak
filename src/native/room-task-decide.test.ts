// Room v3: what a person decides on a work card (answer, allow, deny, ship, changes, retry), by the Owner and by a Member.
// Temp in-memory store and a temp dir only; the host's `respond` and the merge are fakes. No live host, no network.
import { reconcile as reconcileTask } from "./work-test-support.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { Room } from "./room.js";
import { RoomTasks, type RoomTask } from "./room-tasks.js";
import type { DecidePorts, TaskActor } from "./room-task-decide.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import { TimelineLog } from "./timeline-log.js";
import type { MessageAuthor, SessionRow } from "./types.js";

const dev: TaskActor = { id: "dev-device", name: "Dev", kind: "person" };

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-decide-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const chat = (title: string): SessionRow =>
    store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
  const room = new Room({ store, ownerName: () => "Sam" });
  const sent: Array<{ id: string; text: string; author?: MessageAuthor }> = [];
  const responded: Array<{ requestId: string; input: Record<string, unknown> }> = [];
  const merged: string[] = [];
  const clock = { at: Date.now() };
  // What the cards read of git and what a decision calls: the ports every RoomTasks of this rig is built over.
  const ports: DecidePorts = {};
  const prRef: {
    fn: ((sessionId: string) => { number: number; url: string; state: "open" | "merged" | "closed" } | null) | null;
  } = { fn: null };
  const make = () =>
    new RoomTasks({
      now: () => clock.at,
      store,
      room,
      send: async (id, text, o) => void sent.push({ id, text, ...(o?.author ? { author: o.author } : {}) }),
      newThread: async (_p, _text, title) => chat(title),
      settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
      call: async () => '{"task":false,"title":"","text":"","carries":[]}',
      pullRequest: (sessionId) => prRef.fn?.(sessionId) ?? null,
      decisionPorts: () => ports,
    });
  const wire = (t: RoomTasks) => {
    t.attach(room as never);
    Object.assign<DecidePorts, DecidePorts>(ports, {
      respond: (requestId, input) => {
        responded.push({ requestId, input: input as Record<string, unknown> });
        store.resolveRequest(requestId, input as never);
        return null;
      },
      merge: async (sessionId) => {
        merged.push(sessionId);
        return { pr: { number: 214 } };
      },
    });
  };
  const tasks = make();
  wire(tasks);
  const log = new TimelineLog(rawDbForTests(store));
  let n = 0;
  const turn = (s: SessionRow, outcome: "done" | "failed" | "stopped") => {
    const turnId = `u${++n}`;
    clock.at += 60_000;
    const at = new Date(clock.at).toISOString();
    log.append(s.id, {
      type: "turn.started",
      turnId,
      promptMessageId: "m",
      text: "fix the layout builder spacing",
      at,
    } as never);
    log.append(s.id, { type: "turn.ended", turnId, outcome, at } as never);
    clock.at += 60_000;
  };
  const reconcile = (id: string, t = tasks): RoomTask => reconcileTask(t, store, t.get(id)!.task);
  const question = (s: SessionRow) =>
    store.createRequest(s.id, "question", {
      input: {
        questions: [{ question: "Wait for #214?", options: [{ label: "Wait for #214" }, { label: "Ship now" }] }],
      },
    });
  const approval = (s: SessionRow, command = "swift test") =>
    store.createRequest(s.id, "tool", { toolName: "Bash", input: { command } });
  return {
    store,
    project,
    chat,
    room,
    tasks,
    make,
    wire,
    ports,
    prRef,
    sent,
    responded,
    merged,
    clock,
    turn,
    reconcile,
    question,
    approval,
    pid: project.id,
  };
}

/** A Task handed to a Duck's chat, working. */
async function working(r: ReturnType<typeof rig>) {
  const s = r.chat("Layout builder");
  const t = r.tasks.fromMessage(r.pid, r.room.personPost(r.pid, "fix the layout builder spacing").id);
  await r.tasks.act(r.pid, t.id, { action: "go" });
  r.sent.length = 0;
  return { s, id: t.id };
}

const cardOf = (r: ReturnType<typeof rig>, id: string, tasks = r.tasks) =>
  tasks.list(r.pid).find((i) => i.id === id)!.card!;

describe("answer", () => {
  it("resolves the question like the chat does, stamps the Owner, and the answered card survives a restart", async () => {
    const r = rig();
    const { s, id } = await working(r);
    const q = r.question(s);
    expect(cardOf(r, id).moment).toMatchObject({ kind: "question", text: "Wait for #214?" });
    await r.tasks.act(r.pid, id, { action: "answer", requestId: q.id, choice: "Wait for #214" });
    expect(r.responded).toEqual([
      expect.objectContaining({
        requestId: q.id,
        input: expect.objectContaining({
          decision: "allow",
          answers: { "Wait for #214?": "Wait for #214" },
          approver: { id: "owner", name: "Sam", kind: "owner" },
        }),
      }),
    ]);
    const card = cardOf(r, id);
    expect(card.decisions).toEqual([
      expect.objectContaining({ kind: "answer", choice: "Wait for #214", by: { id: "owner", name: "Sam" } }),
    ]);
    expect(card.moment).toMatchObject({
      kind: "question",
      text: "Wait for #214?",
      options: ["Wait for #214", "Ship now"],
      answered: { kind: "answer", choice: "Wait for #214", by: { name: "Sam" } },
    });
    // A restart: a new RoomTasks over the same store reads the same answered card.
    const again = r.make();
    r.wire(again);
    expect(cardOf(r, id, again).moment).toEqual(card.moment);
  });

  it("a Member's answer is stamped with the Member; a free-text answer goes as the answer text", async () => {
    const r = rig();
    const { s, id } = await working(r);
    const q = r.question(s);
    await r.tasks.act(r.pid, id, { action: "answer", requestId: q.id, text: "Neither, rebase first" }, dev);
    expect(r.responded[0]!.input).toMatchObject({
      answers: { "Wait for #214?": "Neither, rebase first" },
      approver: { id: "dev-device", name: "Dev", kind: "person" },
    });
    expect(cardOf(r, id).decisions[0]).toMatchObject({
      kind: "answer",
      choice: "Neither, rebase first",
      by: { id: "dev-device", name: "Dev" },
    });
  });

  it("refuses an answer with nothing in it, a request of another chat, and one already answered", async () => {
    const r = rig();
    const { s, id } = await working(r);
    const q = r.question(s);
    await expect(r.tasks.act(r.pid, id, { action: "answer", requestId: q.id })).rejects.toThrow(/choice or text/);
    const other = r.question(r.chat("Elsewhere"));
    await expect(r.tasks.act(r.pid, id, { action: "answer", requestId: other.id, choice: "x" })).rejects.toMatchObject({
      status: 404,
    });
    await r.tasks.act(r.pid, id, { action: "answer", requestId: q.id, choice: "Ship now" });
    await expect(
      r.tasks.act(r.pid, id, { action: "answer", requestId: q.id, choice: "Ship now" }),
    ).rejects.toMatchObject({ status: 409 });
    expect(r.responded).toHaveLength(1);
    expect(cardOf(r, id).decisions).toHaveLength(1);
  });
});

describe("allow and deny", () => {
  it("allow resolves the approval and stamps it; the card keeps the approval, answered", async () => {
    const r = rig();
    const { s, id } = await working(r);
    const a = r.approval(s);
    await r.tasks.act(r.pid, id, { action: "allow", requestId: a.id }, dev);
    expect(r.responded[0]).toMatchObject({ requestId: a.id, input: { decision: "allow" } });
    expect(cardOf(r, id)).toMatchObject({
      status: "working",
      decisions: [{ kind: "allow", choice: "Allow", by: { name: "Dev" } }],
      moment: { kind: "approval", command: "swift test", answered: { kind: "allow" } },
    });
  });

  it("allow and deny without a requestId are still the claim's (no Duck asking: refused as before)", async () => {
    const r = rig();
    const { id } = await working(r);
    await expect(r.tasks.act(r.pid, id, { action: "allow" })).rejects.toMatchObject({ status: 409 });
  });

  it("deny tells the Duck in neutral words, turns the card into a failure and offers Retry; Retry asks the Duck again and clears it", async () => {
    const r = rig();
    const { s, id } = await working(r);
    const a = r.approval(s, "rm -rf build");
    await r.tasks.act(r.pid, id, { action: "deny", requestId: a.id }, dev);
    const input = r.responded[0]!.input as { decision: string; message: string };
    expect(input.decision).toBe("deny");
    expect(input.message).toBe("Dev denied running rm -rf build. Don't run it; stop and say what you need instead.");
    expect(input.message).not.toMatch(/squeak|room|duck/i);
    const failed = cardOf(r, id);
    expect(failed.status).toBe("failed");
    expect(failed.moment).toMatchObject({ kind: "failure", title: "Denied: rm -rf build" });
    expect(failed.outcome).toBe("Failed: Denied: rm -rf build");
    expect(failed.decisions[0]).toMatchObject({ kind: "deny", by: { name: "Dev" } });
    // The Duck's turn ends after the denial; the card stays failed, not done.
    r.turn(s, "done");
    r.reconcile(id);
    expect(cardOf(r, id).status).toBe("failed");

    const back = await r.tasks.act(r.pid, id, { action: "retry" });
    expect(back.state).toBe("working");
    expect(back.denied).toBeUndefined();
    expect(r.sent.at(-1)).toMatchObject({ id: s.id, text: expect.stringMatching(/^Retry from /) });
    expect(r.sent.at(-1)!.text).not.toMatch(/squeak|room|duck/i);
    const card = cardOf(r, id);
    expect(card.status).toBe("working");
    expect(card.decisions.map((d) => d.kind)).toEqual(["deny", "retry"]);
  });

  it("allow on a question and answer on an approval are refused in words", async () => {
    const r = rig();
    const { s, id } = await working(r);
    const q = r.question(s);
    await expect(r.tasks.act(r.pid, id, { action: "allow", requestId: q.id })).rejects.toThrow(/question/);
    const a = r.approval(s);
    await expect(r.tasks.act(r.pid, id, { action: "answer", requestId: a.id, choice: "x" })).rejects.toThrow(
      /approval/,
    );
  });
});

describe("ship", () => {
  const open = { number: 214, url: "https://example.test/pull/214", state: "open" as const };

  it("merges an open pull request, stamps the decision, and the card says it is shipped", async () => {
    const r = rig();
    const { s, id } = await working(r);
    r.prRef.fn = () => open;
    r.turn(s, "done");
    r.reconcile(id);
    expect(cardOf(r, id).moment).toMatchObject({ kind: "result", pr: { number: 214, state: "open" } });
    await r.tasks.act(r.pid, id, { action: "ship" }, dev);
    expect(r.merged).toEqual([s.id]);
    const card = cardOf(r, id);
    expect(card.decisions).toEqual([
      expect.objectContaining({ kind: "ship", choice: "Merged PR #214", by: { id: "dev-device", name: "Dev" } }),
    ]);
    expect(card.moment).toMatchObject({
      kind: "result",
      pr: { number: 214, state: "merged" },
      shipped: { kind: "ship", by: { name: "Dev" } },
    });
    expect(card.outcome).toBe("PR #214 merged");
  });

  it("refuses, in words, when there is no open pull request, and never merges", async () => {
    const r = rig();
    const { s, id } = await working(r);
    r.turn(s, "done");
    r.reconcile(id);
    await expect(r.tasks.act(r.pid, id, { action: "ship" })).rejects.toThrow("There is no open pull request to ship.");
    r.prRef.fn = () => ({ ...open, state: "merged" });
    await expect(r.tasks.act(r.pid, id, { action: "ship" })).rejects.toThrow("already merged");
    expect(r.merged).toEqual([]);
    expect(cardOf(r, id).decisions).toEqual([]);
  });

  it("refuses a Task that is not finished", async () => {
    const r = rig();
    const { id } = await working(r);
    r.prRef.fn = () => open;
    await expect(r.tasks.act(r.pid, id, { action: "ship" })).rejects.toThrow(/not finished/);
    expect(r.merged).toEqual([]);
  });

  it("a refused merge stamps nothing", async () => {
    const r = rig();
    const { s, id } = await working(r);
    r.prRef.fn = () => open;
    r.turn(s, "done");
    r.reconcile(id);
    Object.assign<DecidePorts, DecidePorts>(r.ports, {
      merge: async () => {
        throw Object.assign(new Error("This pull request has conflicts. Ask the chat to resolve them first."), {
          status: 409,
        });
      },
    });
    await expect(r.tasks.act(r.pid, id, { action: "ship" })).rejects.toMatchObject({ status: 409 });
    expect(cardOf(r, id).decisions).toEqual([]);
  });
});

describe("changes and retry", () => {
  it("changes sends the person's words to the Duck as their own turn and puts a finished card back to work", async () => {
    const r = rig();
    const { s, id } = await working(r);
    r.turn(s, "done");
    expect(r.reconcile(id).state).toBe("done");
    const task = await r.tasks.act(r.pid, id, { action: "changes", text: "Also cover the narrow window" }, dev);
    expect(r.sent).toEqual([
      { id: s.id, text: "Also cover the narrow window", author: { id: "dev-device", name: "Dev", kind: "person" } },
    ]);
    expect(task.state).toBe("working");
    const card = cardOf(r, id);
    expect(card.status).toBe("working");
    expect(card.decisions).toEqual([
      expect.objectContaining({
        kind: "changes",
        choice: "Also cover the narrow window",
        by: { name: "Dev", id: "dev-device" },
      }),
    ]);
    // The next turn is followed as the Task's again.
    r.turn(s, "done");
    expect(r.reconcile(id).state).toBe("done");
  });

  it("the Owner's changes carry no author (it is the Owner's own turn); empty text is refused", async () => {
    const r = rig();
    const { id } = await working(r);
    await expect(r.tasks.act(r.pid, id, { action: "changes", text: "  " })).rejects.toThrow(/text/);
    await r.tasks.act(r.pid, id, { action: "changes", text: "Use the smaller font" });
    expect(r.sent[0]).toEqual({ id: expect.any(String), text: "Use the smaller font" });
  });

  it("retry on a blocked Task asks the Duck to carry on and clears the failure; a Task that has not failed refuses it", async () => {
    const r = rig();
    const { s, id } = await working(r);
    await expect(r.tasks.act(r.pid, id, { action: "retry" })).rejects.toThrow(/not failed/);
    r.turn(s, "failed");
    expect(r.reconcile(id).state).toBe("blocked");
    expect(cardOf(r, id).status).toBe("failed");
    const back = await r.tasks.act(r.pid, id, { action: "retry" }, dev);
    expect(back.state).toBe("working");
    expect(r.sent.at(-1)!.text).toMatch(/^Retry from /);
    expect(cardOf(r, id).decisions[0]).toMatchObject({ kind: "retry", by: { name: "Dev" } });
  });

  it("a dropped Task takes no decision", async () => {
    const r = rig();
    const { id } = await working(r);
    await r.tasks.act(r.pid, id, { action: "drop" });
    await expect(r.tasks.act(r.pid, id, { action: "changes", text: "x" })).rejects.toThrow(/dropped/);
    await expect(r.tasks.act(r.pid, id, { action: "retry" })).rejects.toThrow(/dropped/);
  });
});

describe("an answer given in the chat", () => {
  it("stamps the Task's card once, as the Owner; a deny from the chat is a failure with Retry", async () => {
    const r = rig();
    const { s, id } = await working(r);
    const q = r.question(s);
    r.tasks.noteRequest(q.id, "allow", { "Wait for #214?": "Ship now" });
    r.tasks.noteRequest(q.id, "allow", { "Wait for #214?": "Ship now" });
    expect(cardOf(r, id).decisions).toEqual([
      expect.objectContaining({ kind: "answer", choice: "Ship now", by: { id: "owner", name: "Sam" } }),
    ]);
    const a = r.approval(s, "git push --force");
    r.tasks.noteRequest(a.id, "deny", undefined);
    expect(cardOf(r, id)).toMatchObject({
      status: "failed",
      moment: { kind: "failure", title: "Denied: git push --force" },
    });
    // A request of a chat that holds no Task stamps nothing, and never throws.
    r.tasks.noteRequest(r.question(r.chat("Alone")).id, "allow", {});
  });
});

describe("review fixes", () => {
  const open = { number: 214, url: "https://example.test/pull/214", state: "open" as const };

  /** A finished Task A, then a newer Task B handed to the same chat. */
  async function twoTasks(r: ReturnType<typeof rig>) {
    const { s, id: a } = await working(r);
    r.turn(s, "done");
    r.reconcile(a);
    r.clock.at += 5000;
    const t = r.tasks.fromMessage(r.pid, r.room.personPost(r.pid, "add the second page footer links").id);
    await r.tasks.act(r.pid, t.id, { action: "go", sessionId: s.id });
    return { s, a, b: t.id };
  }

  it("a Member's allow or deny with no requestId is not the claim's: refused, and nothing starts", async () => {
    const r = rig();
    const t = r.tasks.fromMessage(r.pid, r.room.personPost(r.pid, "fix the layout builder spacing").id);
    await expect(r.tasks.act(r.pid, t.id, { action: "allow" }, dev)).rejects.toMatchObject({ status: 403 });
    await expect(r.tasks.act(r.pid, t.id, { action: "deny" }, dev)).rejects.toMatchObject({ status: 403 });
    expect(r.tasks.get(t.id)!.task.state).toBe("waiting");
    expect(r.tasks.get(t.id)!.task.handedTo).toBeUndefined();
    expect(r.sent).toEqual([]);
  });

  it("an older Task's card does not show the newer Task's live pull request, and shipping it refuses", async () => {
    const r = rig();
    const { a } = await twoTasks(r);
    r.prRef.fn = () => open;
    // (Not a substring search of the card: ids and times can hold "214".)
    const old = cardOf(r, a);
    expect(old.outcome ?? "").not.toContain("214");
    expect(old.moment).not.toMatchObject({ pr: expect.anything() });
    await expect(r.tasks.act(r.pid, a, { action: "ship" }, dev)).rejects.toMatchObject({ status: 409 });
    expect(r.merged).toEqual([]);
  });

  it("ship stamps the pull request the merge returned", async () => {
    const r = rig();
    const { s, id } = await working(r);
    r.prRef.fn = () => open;
    r.turn(s, "done");
    r.reconcile(id);
    Object.assign<DecidePorts, DecidePorts>(r.ports, { merge: async () => ({ pr: { number: 215 } }) });
    await r.tasks.act(r.pid, id, { action: "ship" });
    expect(cardOf(r, id).decisions).toEqual([expect.objectContaining({ choice: "Merged PR #215" })]);
  });

  it("answering in the chat stamps the working Task, never the finished one before it", async () => {
    const r = rig();
    const { s, a, b } = await twoTasks(r);
    const q = r.question(s);
    r.tasks.noteRequest(q.id, "allow", { "Wait for #214?": "Ship now" });
    expect(cardOf(r, a).decisions ?? []).toEqual([]);
    expect(cardOf(r, b).decisions).toEqual([expect.objectContaining({ kind: "answer", choice: "Ship now" })]);
    // With no unsettled Task at all there is no stamp.
    await r.tasks.act(r.pid, b, { action: "drop" });
    r.tasks.noteRequest(r.question(s).id, "allow", { x: "y" });
    expect(cardOf(r, b).decisions).toHaveLength(1);
  });

  it("the same decision on the same request is stamped once, however often it is applied", async () => {
    const r = rig();
    const { s, id } = await working(r);
    const q = r.question(s);
    await r.tasks.act(r.pid, id, { action: "answer", requestId: q.id, choice: "Wait for #214" }, dev);
    await r.tasks.act(r.pid, id, { action: "answer", requestId: q.id, choice: "Wait for #214" }, dev).catch(() => 0);
    expect(cardOf(r, id).decisions).toHaveLength(1);
    // The same moment's stamp twice: one.
    const t = r.tasks.get(id)!.task;
    const decisions = (r.tasks as never as { decisions: { stamp: (...a: unknown[]) => unknown } }).decisions;
    decisions.stamp(t, "changes", "Cover the narrow window", dev);
    decisions.stamp(t, "changes", "Cover the narrow window", dev);
    expect(t.decisions!.filter((d) => d.kind === "changes")).toHaveLength(1);
  });

  it("one parse of the Pond's Tasks serves every caption call until a Task changes", async () => {
    const r = rig();
    const { s, id } = await working(r);
    expect(r.tasks.settledCaption(s.id)).toBeUndefined();
    r.turn(s, "done");
    r.reconcile(id);
    const spy = vi.spyOn(r.store, "roomTaskRows");
    const first = r.tasks.settledCaption(s.id);
    expect(first).toBeTruthy();
    const calls = spy.mock.calls.length;
    for (let i = 0; i < 10; i++) expect(r.tasks.settledCaption(s.id)).toBe(first);
    expect(spy.mock.calls.length).toBe(calls);
    // A Task write clears it: a new Task makes the chat not settled.
    r.clock.at += 5000;
    const t = r.tasks.fromMessage(r.pid, r.room.personPost(r.pid, "now the second page too please").id);
    await r.tasks.act(r.pid, t.id, { action: "go", sessionId: s.id });
    expect(r.tasks.settledCaption(s.id)).toBeUndefined();
  });

  it("a settled or dropped Task's ambient throttle and sent version are pruned", async () => {
    const r = rig();
    const { s, id } = await working(r);
    const priv = r.tasks as never as {
      ambient: Map<string, unknown>;
      sentVersions: Map<string, number>;
    };
    r.turn(s, "done");
    priv.ambient.set(s.id, { last: 1 });
    expect(priv.sentVersions.has(id)).toBe(true);
    r.reconcile(id);
    expect(priv.ambient.has(s.id)).toBe(false);
    expect(priv.sentVersions.has(id)).toBe(false);
    const w = await working(r);
    priv.ambient.set(w.s.id, { last: 1 });
    // The router may hand the Task to any Duck's chat: prune is checked on the chat it was really handed to.
    const held = r.tasks.get(w.id)!.task.handedTo!.sessionId;
    priv.ambient.set(held, { last: 1 });
    await r.tasks.act(r.pid, w.id, { action: "drop" });
    expect(priv.ambient.has(held)).toBe(false);
    expect(priv.sentVersions.has(w.id)).toBe(false);
  });

  it("a chat that ends drops its ambient throttle and its Tasks' sent versions", async () => {
    const r = rig();
    const { s, id } = await working(r);
    const priv = r.tasks as never as {
      ambient: Map<string, unknown>;
      sentVersions: Map<string, number>;
      pruneChat: (sessionId: string) => void;
    };
    priv.ambient.set(s.id, { last: 1 });
    expect(priv.sentVersions.has(id)).toBe(true);
    priv.pruneChat(s.id);
    expect(priv.ambient.has(s.id)).toBe(false);
    expect(priv.sentVersions.has(id)).toBe(false);
  });
});
