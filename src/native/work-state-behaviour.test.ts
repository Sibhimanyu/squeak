// Work state, behaviour through the interfaces (design 9, lane L8). Each test is a short story told to a composed daemon
// graph (composeForTest: the real Room, Tasks, WorkState, Attention and server) through what the outside world uses: host
// events (the timeline, Duckling status, requests) in, HTTP routes and frames out. Nothing reads or writes a module's
// insides. Temp store and dirs, ephemeral loopback port, the model call stubbed, no host process, no live machine.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { composeForTest } from "../test-support/compose.js";
import type { HostEvent } from "./host.js";
import { streamDuckWires } from "./stream-ducks.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads whatever shape the route sent
type Json = any;

const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const f of open.splice(0)) await f();
});

async function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "work-behaviour-"));
  const tokenPath = path.join(dir, "hook-token");
  const g = composeForTest({
    dir,
    tokenPath,
    heartbeatMs: 40,
    workspaces: { squeakRoot: path.join(dir, "ws") },
    room: { ownerName: () => "Sam" },
    tasks: {
      send: async () => undefined,
      newThread: async (_p, _t, title) =>
        g.store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title }),
      settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
      call: async () => '{"task":false,"title":"","text":"","carries":[]}',
    },
  });
  g.tasks.attach(g.room as never);
  const port = await g.server.start();
  const streams: AbortController[] = [];
  open.push(async () => {
    for (const s of streams) s.abort();
    await g.server.stop();
    await g.host.stop();
    g.workShell.dispose();
  });
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: {
        "x-squeak-token": token,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Json };
  };
  const project = g.store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const base = `/native/projects/${project.id}`;
  const log = g.store.timelineLog();
  const at = () => new Date().toISOString();
  const emit = (session: string, body: Parameters<typeof log.append>[1]) =>
    g.host.emit("event", {
      type: "timeline",
      sessionId: session,
      event: log.append(session, body),
    } satisfies HostEvent);

  // the last thread frame per Duck (what the Mac's Room thread row draws)
  const threadFrames = new Map<string, string>();
  g.room.on("thread", (f: { thread: { duckId?: string; state?: string } }) => {
    if (f.thread.duckId) threadFrames.set(f.thread.duckId, f.thread.state ?? "");
  });

  /** A Duck with a chat. */
  const duck = (title: string) => {
    const chat = g.store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
    const d = g.store.duckForSession(chat.id, project.id)!;
    return { session: chat.id, duckId: d.id };
  };
  /** A Task made from a person's post and handed to `chat` by the person pressing Go. */
  const handOver = async (chat: { session: string }, text = "fix the layout builder spacing") => {
    const post = g.room.personPost(project.id, text);
    const made = await call("POST", `${base}/room/tasks`, { messageId: post.id });
    const taskId = made.body.task.id as string;
    const go = await call("POST", `${base}/room/tasks/${encodeURIComponent(taskId)}`, {
      action: "go",
      sessionId: chat.session,
    });
    expect(go.status).toBe(200);
    return { taskId, postId: post.id };
  };
  const turnStarted = (session: string, turnId: string, origin: unknown, text = "go") =>
    emit(session, { type: "turn.started", turnId, promptMessageId: `m-${turnId}`, text, at: at(), origin } as never);
  const turnEnded = (session: string, turnId: string, outcome: "done" | "failed" = "done") =>
    emit(session, { type: "turn.ended", turnId, outcome, at: at() } as never);
  const ducklings = (session: string, items: Array<[string, "running" | "done"]>) =>
    g.host.emit("event", {
      type: "status",
      sessionId: session,
      status: "idle",
      ducklings: {
        running: items.filter(([, s]) => s === "running").length,
        items: items.map(([title, status]) => ({ id: title, kind: "agent", title, status, startedAt: at() })),
      },
    } satisfies HostEvent);

  const cards = async (): Promise<Json[]> => (await call("GET", `${base}/room`)).body.tasks;
  const card = async (taskId: string): Promise<Json> => (await cards()).find((t) => t.id === taskId)!.card;
  const lanes = async (): Promise<Json> => (await call("GET", `${base}/tasks`)).body.tasksView;
  const reacted = (postId: string, emoji = "✅") => g.store.postReactions([postId]).get(postId)?.[emoji] ?? [];

  /** Every place the app says "this Duck is working", read the way each surface reads it. */
  const indicators = async (d: { session: string; duckId: string }, taskId?: string) => {
    const view = g.work.duck(d.duckId);
    const thread = await call("GET", `${base}/room/ducks/${d.session}/thread`);
    const wire = streamDuckWires({ store: g.store, work: g.work, pondId: project.id, now: Date.now() }).get(d.duckId);
    const strip = (await lanes()).ducks.some((x: Json) => x.sessionId === d.session && x.state === "working");
    return {
      ...(taskId ? { card: (await card(taskId)).status === "working" } : {}),
      duckView: view?.working === true,
      threadFrame: threadFrames.get(d.duckId) === "working",
      threadGet: thread.body.chatStatus.activity === "working",
      streamDucks: wire?.state === "working",
      tasksStrip: strip,
    };
  };
  const rollup = () => g.attention.header(project.id).working;
  const allAre = (o: Record<string, boolean>, expected: boolean) =>
    expect(o).toEqual(Object.fromEntries(Object.keys(o).map((k) => [k, expected])));

  const screen = (conn: string, shown: Array<{ scope: string; through: number; atBottom: boolean }>) =>
    call("PUT", "/native/attention/screen", { shown }, { "x-squeak-conn": conn });
  const pondScope = `pond:${project.id}` as const;
  const say = (text: string, name = "Asha") =>
    g.room.post({ projectId: project.id, author: { kind: "person", id: "asha", name }, kind: "message", text });
  const seen = () => g.attention.read([pondScope])[pondScope]!;

  const openStream = async (url = "/native/repo-events/stream") => {
    const ctl = new AbortController();
    streams.push(ctl);
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      headers: { "x-squeak-token": token },
      signal: ctl.signal,
    });
    const reader = res.body!.getReader();
    let text = "";
    const until = async (done: () => boolean, what: string): Promise<void> => {
      for (let i = 0; i < 400 && !done(); i++) {
        const next = await reader.read();
        if (next.done) throw new Error(`closed before ${what}`);
        text += new TextDecoder().decode(next.value);
      }
      if (!done()) throw new Error(`never saw ${what}`);
    };
    const frames = (event: string): Json[] =>
      text
        .split("\n\n")
        .filter((f) => f.startsWith(`event: ${event}\n`))
        .map((f) => JSON.parse(f.split("\ndata: ")[1]!));
    return { until, frames };
  };

  return {
    g,
    dir,
    project,
    base,
    call,
    duck,
    handOver,
    turnStarted,
    turnEnded,
    ducklings,
    emit,
    at,
    card,
    cards,
    lanes,
    reacted,
    indicators,
    rollup,
    allAre,
    screen,
    pondScope,
    say,
    seen,
    openStream,
  };
}

type Rig = Awaited<ReturnType<typeof rig>>;

/** A question the Duck asks (AskUserQuestion), as the host raises it: a stored request and its event. */
function ask(r: Rig, session: string, question: string, options: string[]) {
  const req = r.g.store.createRequest(session, "question", {
    toolName: "AskUserQuestion",
    input: { questions: [{ question, options: options.map((label) => ({ label })) }] },
  });
  r.g.host.emit("event", { type: "request", sessionId: session, request: req } satisfies HostEvent);
  return req;
}

/** What `host.respond` does for a request waiting in the runner: resolve it and say so. */
function hostAnswers(r: Rig, answered: string[] = []) {
  (r.g.host as unknown as { respond: (id: string, input: object) => null }).respond = (id, input) => {
    const req = r.g.store.getRequest(id)!;
    r.g.store.resolveRequest(id, input as never);
    answered.push(id);
    r.g.host.emit("event", { type: "request-resolved", sessionId: req.sessionId, requestId: id } satisfies HostEvent);
    return null;
  };
  return answered;
}

describe("story (a): a turn ends while two Ducklings run", () => {
  it("stays working on the card, the thread, the rollup and the Tasks lane until the last Duckling ends, then is done once", async () => {
    const r = await rig();
    const pip = r.duck("Pip");
    const { taskId, postId } = await r.handOver(pip);
    const calls: unknown[][] = [];
    const react = r.g.room.react.bind(r.g.room);
    r.g.room.react = (...a: Parameters<typeof react>) => (calls.push(a), react(...a));

    r.turnStarted(pip.session, "t1", { kind: "task", taskId });
    r.ducklings(pip.session, [
      ["Scout", "running"],
      ["Mapper", "running"],
    ]);
    r.turnEnded(pip.session, "t1");

    // the turn is over, two Ducklings run: every surface still says working, none says done
    const during = await r.card(taskId);
    expect(during).toMatchObject({ status: "working", settled: false, ducklingsDone: 0, ducklingsTotal: 2 });
    r.allAre(await r.indicators(pip, taskId), true);
    expect(r.rollup()).toBe(1);
    expect((await r.lanes()).lanes.working.map((i: Json) => i.taskId)).toEqual([taskId]);
    expect((await r.lanes()).lanes.done).toEqual([]);
    expect(calls).toEqual([]);

    // one Duckling ends: still working
    r.ducklings(pip.session, [
      ["Scout", "done"],
      ["Mapper", "running"],
    ]);
    expect(await r.card(taskId)).toMatchObject({ status: "working", ducklingsDone: 1, ducklingsTotal: 2 });
    r.allAre(await r.indicators(pip, taskId), true);
    expect(calls).toEqual([]);

    // the last one ends: done, on every surface, with exactly one ✅
    r.ducklings(pip.session, [
      ["Scout", "done"],
      ["Mapper", "done"],
    ]);
    expect(await r.card(taskId)).toMatchObject({ status: "done", settled: true });
    r.allAre(await r.indicators(pip, taskId), false);
    expect(r.rollup()).toBe(0);
    const after = await r.lanes();
    expect(after.lanes.working).toEqual([]);
    expect(after.lanes.done.map((i: Json) => i.taskId)).toEqual([taskId]);
    expect(calls).toHaveLength(1);
    expect(r.reacted(postId)).toHaveLength(1);

    // the same snapshot again (a heartbeat) changes nothing
    r.ducklings(pip.session, [
      ["Scout", "done"],
      ["Mapper", "done"],
    ]);
    expect(calls).toHaveLength(1);
    expect(r.reacted(postId)).toHaveLength(1);
  });
});

describe("story (b): a Duck's question on a Task", () => {
  it("reaches the card with its options and the recommended one; answering through the card's act route resumes the work and stamps the decision", async () => {
    const r = await rig();
    const answered = hostAnswers(r);
    const pip = r.duck("Pip");
    const { taskId } = await r.handOver(pip);
    r.turnStarted(pip.session, "t1", { kind: "task", taskId });
    const q = ask(r, pip.session, "Wait for #214?", ["Wait for #214 (Recommended)", "Ship now"]);

    const asking = await r.card(taskId);
    expect(asking.status).toBe("asking");
    expect(asking.moment).toMatchObject({ kind: "question", requestId: q.id, text: "Wait for #214?" });
    expect(asking.moment.options).toEqual(["Wait for #214", "Ship now"]);
    expect(asking.need).toMatchObject({ kind: "question", requestId: q.id, options: ["Wait for #214", "Ship now"] });
    expect(asking.need.recommended).toBe(0);
    // the Tasks lane and the Pond's attention say the same thing: needs you
    const lane = (await r.lanes()).lanes.needsYou;
    expect(lane).toHaveLength(1);
    expect(lane[0].ask.options).toEqual([
      { key: "A", label: "Wait for #214", recommended: true },
      { key: "B", label: "Ship now" },
    ]);
    expect(r.g.attention.header(r.project.id).needsYou).toBe(1);
    expect(r.seen().mark).toBe("waiting");

    // the person answers on the card
    const url = `${r.base}/room/tasks/${encodeURIComponent(taskId)}`;
    const body = { action: "answer", requestId: q.id, choice: "Ship now", key: "answer-key-0001" };
    expect((await r.call("POST", url, body)).status).toBe(200);
    expect(answered).toEqual([q.id]);

    // the work resumes (the turn is still open), the Need is gone, the card shows what was chosen, the decision is stamped
    const resumed = await r.card(taskId);
    expect(resumed.status).toBe("working");
    expect(resumed.need).toBeUndefined();
    expect(resumed.routing).toMatchObject({ chose: "Ship now" });
    expect(resumed.moment.answered).toMatchObject({
      kind: "answer",
      choice: "Ship now",
      by: { id: "owner", name: "Sam" },
    });
    expect(resumed.decisions).toHaveLength(1);
    expect(resumed.decisions[0]).toMatchObject({ kind: "answer", choice: "Ship now", by: { name: "Sam" } });
    expect((await r.lanes()).lanes.needsYou).toEqual([]);
    expect(r.g.attention.header(r.project.id)).toEqual({ working: 1, needsYou: 0 });
    expect(r.seen().mark).toBe("working");

    // a retry with the same key answers and stamps nothing twice
    await r.call("POST", url, body);
    expect(answered).toEqual([q.id]);
    expect((await r.card(taskId)).decisions).toHaveLength(1);
  });
});

describe("story (c): one working indicator per Duck", () => {
  it("the card, the DuckView, the thread, the rollup and the stream's Ducks agree at every step of a Task", async () => {
    const r = await rig();
    const pip = r.duck("Pip");
    const { taskId } = await r.handOver(pip);
    const step = async (working: boolean) => {
      r.allAre(await r.indicators(pip, taskId), working);
      expect(r.rollup()).toBe(working ? 1 : 0);
    };

    // (Between Go and the turn's first event the Task already reads working while the Duck is idle: the send is in flight.)
    r.turnStarted(pip.session, "t1", { kind: "task", taskId });
    await step(true);
    r.emit(pip.session, {
      type: "step.added",
      turnId: "t1",
      stepId: "s1",
      kind: "tool",
      label: "Edit layout.ts",
      status: "running",
      at: r.at(),
    } as never);
    await step(true);
    r.ducklings(pip.session, [["Scout", "running"]]);
    await step(true);
    r.turnEnded(pip.session, "t1");
    await step(true); // the Duckling still runs
    r.ducklings(pip.session, [["Scout", "done"]]);
    await step(false);
  });

  it("a thread reply to a Duck with no Task is working on the same surfaces and goes idle with them", async () => {
    const r = await rig();
    const bean = r.duck("Bean");
    r.turnStarted(bean.session, "t1", { kind: "thread", duckId: bean.duckId }, "Hi");
    r.allAre(await r.indicators(bean), true);
    expect(r.rollup()).toBe(1);
    r.turnEnded(bean.session, "t1");
    r.allAre(await r.indicators(bean), false);
    expect(r.rollup()).toBe(0);
    expect(await r.cards()).toEqual([]);
  });
});

describe("story (d): a Room on screen", () => {
  it("at the bottom: no unread, no mark, no divider as posts arrive; scrolled up: unread counts; the divider is fixed when the Room comes back", async () => {
    const r = await rig();
    const latest = () => r.seen().latestSeq;

    // the Room is shown at the bottom: every arrival is read on arrival
    expect((await r.screen("mac", [{ scope: r.pondScope, through: latest(), atBottom: true }])).status).toBe(200);
    for (const text of ["one", "two", "three"]) {
      r.say(text);
      expect(r.seen()).toMatchObject({ unread: 0, divider: null, mark: null, readUpTo: latest() });
    }

    // scrolled up (still on screen): arrivals count and mark the Pond, the divider is not invented
    await r.screen("mac", [{ scope: r.pondScope, through: latest(), atBottom: false }]);
    const readThen = r.seen().readUpTo;
    r.say("four");
    r.say("five");
    expect(r.seen()).toMatchObject({ unread: 2, divider: null, mark: "unread", readUpTo: readThen });

    // back to the bottom: read through the newest
    await r.screen("mac", [{ scope: r.pondScope, through: latest(), atBottom: true }]);
    expect(r.seen()).toMatchObject({ unread: 0, mark: null });

    // away: two arrive; the Room comes back scrolled up: the divider is fixed after what was read, and stays
    await r.screen("mac", []);
    const readAway = r.seen().readUpTo;
    r.say("six");
    r.say("seven");
    expect(r.seen()).toMatchObject({ unread: 2, mark: "unread", divider: null });
    await r.screen("mac", [{ scope: r.pondScope, through: readAway, atBottom: false }]);
    expect(r.seen()).toMatchObject({ unread: 2, divider: readAway });
    r.say("eight");
    expect(r.seen()).toMatchObject({ unread: 3, divider: readAway });
    await r.screen("mac", [{ scope: r.pondScope, through: latest(), atBottom: true }]);
    expect(r.seen()).toMatchObject({ unread: 0, divider: readAway, mark: null });

    // leaving drops the divider; a closed connection leaves nothing on screen
    await r.screen("mac", []);
    expect(r.seen().divider).toBeNull();
    await r.screen("mac", [{ scope: r.pondScope, through: latest(), atBottom: true }]);
    r.g.attention.apply({ t: "closed", conn: "mac" });
    r.say("nine");
    expect(r.seen()).toMatchObject({ unread: 1, mark: "unread" });
  });
});

describe("story (e): one mark per Pond", () => {
  it("waiting beats unread beats working beats error, and each steps down as its cause clears", async () => {
    const r = await rig();
    const pip = r.duck("Pip");
    const kit = r.duck("Kit");
    const mark = () => r.seen().mark;
    const lookAtTheRoom = async () => {
      await r.screen("mac", [{ scope: r.pondScope, through: r.seen().latestSeq, atBottom: true }]);
      await r.screen("mac", []);
    };
    await lookAtTheRoom();
    expect(mark()).toBeNull();

    // error: a Task's turn fails; nothing else is going on
    const failing = await r.handOver(kit, "make the footer taller please");
    r.turnStarted(kit.session, "k1", { kind: "task", taskId: failing.taskId });
    r.turnEnded(kit.session, "k1", "failed");
    expect(mark()).toBe("error");

    // working beats error
    const { taskId } = await r.handOver(pip);
    r.turnStarted(pip.session, "t1", { kind: "task", taskId });
    expect(mark()).toBe("working");

    // unread beats working
    r.say("a note from Asha");
    expect(mark()).toBe("unread");

    // waiting beats unread
    const q = ask(r, pip.session, "Which one?", ["This", "That"]);
    expect(mark()).toBe("waiting");

    // answered: back to unread; read: working; done: the failure is the only thing left
    hostAnswers(r);
    await r.call("POST", `${r.base}/room/tasks/${encodeURIComponent(taskId)}`, {
      action: "answer",
      requestId: q.id,
      choice: "This",
    });
    expect(mark()).toBe("unread");
    await lookAtTheRoom();
    expect(mark()).toBe("working");

    // the first failure was seen with the Room; this Task fails after it: error again, and looking clears it
    r.turnEnded(pip.session, "t1", "failed");
    expect(mark()).toBe("error");
    await lookAtTheRoom();
    expect(mark()).toBeNull();

    // the Pond row the Mac reads carries that one mark
    const rows = (await r.call("GET", "/native/room/unread")).body.ponds as Json[];
    expect(rows.find((p) => p.projectId === r.project.id).attention.mark).toBeNull();
  });
});

describe("story (f): the always-on stream", () => {
  it("opens with a snapshot equal to work.read and Attention.read, and each attention frame equals Attention.read after the change", async () => {
    const r = await rig();
    const pip = r.duck("Pip");
    const { taskId } = await r.handOver(pip);
    r.turnStarted(pip.session, "t1", { kind: "task", taskId });
    r.say("first");
    const json = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

    const stream = await r.openStream();
    await stream.until(() => stream.frames("snapshot").length > 0, "the snapshot");
    const snap = stream.frames("snapshot")[0] as { ponds: Array<{ id: string; work: unknown; attention: Json }> };
    const mine = snap.ponds.find((p) => p.id === r.project.id)!;
    expect(mine.work).toEqual(json(r.g.workShell.work.read({ pond: r.project.id })));
    expect((mine.work as { tasks: unknown[]; ducks: unknown[] }).tasks).toHaveLength(1);
    expect(mine.attention[r.pondScope]).toEqual(json(r.seen()));

    // a change: the Duck asks (waiting) and a post lands (unread); the last attention frame for the Pond is Attention.read
    ask(r, pip.session, "Which one?", ["This", "That"]);
    r.say("second");
    const lastOf = (scope: string): Json =>
      stream
        .frames("attention")
        .filter((f) => f.scope === scope)
        .at(-1);
    await stream.until(
      () => lastOf(r.pondScope)?.mark === "waiting" && lastOf(r.pondScope)?.unread === 2,
      "the waiting frame",
    );
    expect(lastOf(r.pondScope)).toEqual({ scope: r.pondScope, ...(json(r.seen()) as object) });

    // the Room stream's work frame for the Duck equals work.read too
    const room = await r.openStream(`${r.base}/room/stream`);
    ask(r, pip.session, "And then?", ["Yes", "No"]);
    await room.until(
      () => room.frames("work").some((f) => f.kind === "duck" && f.view?.need),
      "a work frame with the Need",
    );
    const duckFrame = room
      .frames("work")
      .filter((f) => f.kind === "duck" && f.id === pip.duckId)
      .at(-1);
    expect(duckFrame.view).toEqual(json(r.g.workShell.work.read({ duck: pip.duckId }).ducks[0]));
  });
});

describe("the session stream's work frame", () => {
  it("the session stream sends a work frame with the chat's Duck when its turn starts, and not for another chat", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "work-frame-session-"));
    const tokenPath = path.join(dir, "hook-token");
    const g = composeForTest({ dir, tokenPath, heartbeatMs: 40, workspaces: { squeakRoot: path.join(dir, "ws") } });
    const port = await g.server.start();
    const ctl = new AbortController();
    open.push(async () => {
      ctl.abort();
      await g.server.stop();
      await g.host.stop();
    });
    const project = g.store.createProject({ name: "p", rootPath: dir, defaultBranch: "main", kind: "folder" });
    const chat = g.store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default" });
    const duck = g.store.duckForSession(chat.id, project.id)!;
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const res = await fetch(`http://127.0.0.1:${port}/native/sessions/${chat.id}/stream`, {
      headers: { "x-squeak-token": token },
      signal: ctl.signal,
    });
    const reader = res.body!.getReader();
    let text = "";
    const until = async (needle: string): Promise<void> => {
      for (let i = 0; i < 200 && !text.includes(needle); i++) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
      expect(text).toContain(needle);
    };
    const log = g.store.timelineLog();
    g.host.emit("event", {
      type: "timeline",
      sessionId: chat.id,
      event: log.append(chat.id, {
        type: "turn.started",
        turnId: "t1",
        promptMessageId: "m1",
        text: "hello",
        at: new Date().toISOString(),
        origin: { kind: "outside" },
      } as never),
    } satisfies HostEvent);
    await until('"working":true');
    const frame = /event: work\ndata: (\{"kind":"duck".*)\n/.exec(text)!;
    expect(JSON.parse(frame[1]!)).toMatchObject({ kind: "duck", id: duck.id, view: { working: true } });
  });
});
