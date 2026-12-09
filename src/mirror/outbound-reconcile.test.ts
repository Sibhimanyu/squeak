import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CliqReconciler } from "../cliq/cliq-reconcile.js";
import type { DuckThreadItem } from "../native/duck-thread.js";
import type { NewRoomPost } from "../native/room.js";
import type { RoomTask } from "../native/room-task-types.js";
import { buildWorkCard, type WorkCard } from "../native/room-work-card.js";
import { NativeStore, type RoomPostRow } from "../native/store.js";
import { createWorkState, memoryWorkStore } from "../native/work-state/index.js";
import { duckImageUrl } from "../shared/duck-colour.js";
import { DEFAULT_POLICY } from "../shared/pond-policy.js";
import { startRoomMirrors, type MirrorLink } from "../squeak/room-mirrors.js";
import { logger } from "../utils/logger.js";
import { askPostId, type AskFacts, type AskResolution } from "./ask-card.js";
import type { DuckThreadPort, DuckThreadSnapshot } from "./duck-thread-mirror.js";
import { MirrorStore } from "./mirror-store.js";
import type { MirrorAdapter, MirrorMessage } from "./mirror-types.js";
import { OUTBOUND_RECONCILE_WINDOW_MS, reconcileOutbound } from "./outbound-reconcile.js";
import { RoomMirror } from "./room-mirror.js";
import { REPLACED_TEXT, type SuggestionFacts, type SuggestionOutcome } from "./suggestion-card.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

class FakeAdapter implements MirrorAdapter {
  readonly platform = "cliq";
  capabilities = { edit: true, customSender: true, threads: true };
  posts: { target: string; msg: MirrorMessage }[] = [];
  edits: { id: string; msg: MirrorMessage }[] = [];
  failPosts = 0;
  gate: Promise<void> | null = null;
  n = 0;

  async post(target: string, msg: MirrorMessage) {
    if (this.gate) await this.gate;
    if (this.failPosts > 0) {
      this.failPosts -= 1;
      throw new Error("network down");
    }
    this.posts.push({ target, msg });
    return `ext${++this.n}`;
  }

  async edit(_target: string, id: string, msg: MirrorMessage) {
    this.edits.push({ id, msg });
    return true;
  }
}

function setupRig(
  opts: {
    adapter?: FakeAdapter;
    now?: () => number;
    suggestion?: (taskId: string) => SuggestionFacts | null;
    suggestionOutcome?: (taskId: string) => SuggestionOutcome | null;
    ask?: (taskId: string) => AskFacts | null;
    askResolved?: (taskId: string, requestId: string) => AskResolution | null;
    card?: (taskId: string) => WorkCard | null;
    duckThreads?: DuckThreadPort;
  } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "outbound-reconcile-"));
  dirs.push(dir);
  const store = new NativeStore(":memory:");
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const mstore = new MirrorStore(new Database(":memory:"));
  const adapter = opts.adapter ?? new FakeAdapter();
  const ws = createWorkState({ store: memoryWorkStore({ ducks: { s1: { pond: project.id, duckId: "duck-1" } } }) });

  let emitLivePosts = true;
  const room = Object.assign(new EventEmitter(), {
    post(input: NewRoomPost): RoomPostRow {
      const row = store.addRoomPost({
        ...(input.id ? { id: input.id } : {}),
        projectId: input.projectId,
        authorKind: input.author.kind,
        authorId: input.author.id ?? null,
        authorName: input.author.name,
        sessionId: input.sessionId ?? null,
        kind: input.kind,
        level: input.level ?? "room",
        text: input.text,
        toSessionId: null,
        ...(input.threadOf ? { threadOf: input.threadOf } : {}),
        at: input.at ?? Date.now(),
      });
      if (emitLivePosts) room.emit("post", row);
      return row;
    },
    replyRef: (_p: string, id: string) => ({ threadOf: id }),
    editPost: (id: string, _actor: { id: string }, text: unknown) => {
      store.editRoomPost(id, String(text), Date.now());
      return store.roomPostById(id)!;
    },
    deletePost: (id: string) => {
      store.tombstoneRoomPost(id, Date.now());
      return store.roomPostById(id)!;
    },
    senderName: (r: RoomPostRow) => r.authorName,
    colourSeedOf: (r: RoomPostRow) => (r.authorKind === "agent" ? "seed-pip" : null),
  });

  const mirror = new RoomMirror({
    room,
    feed: { store, turnsOf: () => [] },
    store: mstore,
    adapters: [adapter],
    accounts: { accountOf: (_p, _o, u) => (u === "z-owner" ? "owner" : null) },
    members: {
      memberOf: (_p, a) => (a === "owner" ? { memberId: "owner", role: "owner" } : null),
      policyOf: () => DEFAULT_POLICY,
    },
    postById: (id) => store.roomPostById(id),
    duckImageUrl,
    taskCards: {
      watch: (fn) => ws.watch(fn),
      card: opts.card ?? (() => null),
      ...(opts.suggestion ? { suggestion: opts.suggestion } : {}),
      ...(opts.suggestionOutcome ? { suggestionOutcome: opts.suggestionOutcome } : {}),
      ...(opts.ask ? { ask: opts.ask } : {}),
      ...(opts.askResolved ? { askResolved: opts.askResolved } : {}),
    },
    sleep: async () => {},
    ...(opts.now ? { now: opts.now } : {}),
  });
  mirror.start();
  mstore.setBinding({ pondId: project.id, platform: "cliq", target: "chan|CT_1", enabled: true });

  return {
    dir,
    store,
    project,
    mstore,
    adapter,
    ws,
    room,
    mirror,
    setEmitLivePosts(v: boolean) {
      emitLivePosts = v;
    },
  };
}

describe("outbound reconcile", () => {
  it("enqueues a missed Room post once (and skips non-mirrorable or pre-window posts); a second pass enqueues nothing", async () => {
    const t = setupRig();
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    const now = Date.now();
    // Simulate posts missed by the live listener.
    t.setEmitLivePosts(false);
    t.room.post({
      id: "p-missed",
      projectId: t.project.id,
      author: { kind: "person", id: "owner", name: "Sibhi" },
      kind: "message",
      text: "missed secret words",
      at: now + 1000,
    });
    // Already mirrored post: must not be re-enqueued.
    t.room.post({
      id: "p-already",
      projectId: t.project.id,
      author: { kind: "person", id: "owner", name: "Sibhi" },
      kind: "message",
      text: "already there",
      at: now + 1000,
    });
    t.mstore.setMessage("cliq", t.project.id, "p-already", "ext99", "line");
    // Inbound mirror post (`mx:`): must not be echoed back out.
    t.room.post({
      id: "mx:cliq:500_1",
      projectId: t.project.id,
      author: { kind: "person", id: "owner", name: "Sibhi" },
      kind: "message",
      text: "from outside",
      at: now + 1000,
    });
    // Non-room level / working / deleted / before-bind posts: must not mirror.
    t.room.post({
      id: "p-working",
      projectId: t.project.id,
      author: { kind: "agent", id: "s1", name: "Pip" },
      kind: "working",
      text: "Taking it",
      at: now + 1000,
    });
    t.room.post({
      id: "p-old",
      projectId: t.project.id,
      author: { kind: "person", id: "owner", name: "Sibhi" },
      kind: "message",
      text: "before bind",
      at: now - OUTBOUND_RECONCILE_WINDOW_MS - 10_000,
    });

    const first = reconcileOutbound({
      platform: "cliq",
      store: t.mstore,
      mirror: t.mirror,
      postsInPond: (pondId) => t.store.roomPosts(pondId, { since: 0, limit: 1000 }),
      now: () => now + 2000,
    });
    expect(first).toEqual({ posts: 1, threadEntries: 0, cards: 0 });
    await t.mirror.idle();
    expect(t.adapter.posts.map((p) => p.msg.postId)).toEqual(["p-missed"]);
    expect(t.adapter.posts[0]!.msg.text).toBe("missed secret words");

    // Logs one line per pass with counts only, never text or ids.
    const logCall = info.mock.calls.find(([msg]) => msg === "mirror outbound reconcile");
    expect(logCall).toBeDefined();
    expect(logCall![1]).toEqual({ posts: 1, threadEntries: 0, cards: 0 });
    expect(JSON.stringify(logCall)).not.toContain("missed secret words");
    expect(JSON.stringify(logCall)).not.toContain("p-missed");
    expect(JSON.stringify(logCall)).not.toContain(t.project.id);

    const second = reconcileOutbound({
      platform: "cliq",
      store: t.mstore,
      mirror: t.mirror,
      postsInPond: (pondId) => t.store.roomPosts(pondId, { since: 0, limit: 1000 }),
      now: () => now + 3000,
    });
    expect(second).toEqual({ posts: 0, threadEntries: 0, cards: 0 });
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(1);
  });

  it("enqueues a missed Room thread reply into its thread (including when root and reply were both missed)", async () => {
    const t = setupRig();
    const now = Date.now();
    // Root 1 already mirrored; its reply was missed.
    t.room.post({
      id: "r1",
      projectId: t.project.id,
      author: { kind: "person", id: "owner", name: "Sibhi" },
      kind: "message",
      text: "root one",
      at: now + 1000,
    });
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(1);

    t.setEmitLivePosts(false);
    t.room.post({
      id: "r1-reply",
      projectId: t.project.id,
      author: { kind: "agent", id: "s1", name: "Pip" },
      kind: "message",
      text: "missed reply to root one",
      threadOf: "r1",
      at: now + 2000,
    });
    // Root 2 AND its reply were both missed in the same window.
    t.room.post({
      id: "r2",
      projectId: t.project.id,
      author: { kind: "person", id: "owner", name: "Sibhi" },
      kind: "message",
      text: "missed root two",
      at: now + 3000,
    });
    t.room.post({
      id: "r2-reply",
      projectId: t.project.id,
      author: { kind: "person", id: "owner", name: "Sibhi" },
      kind: "message",
      text: "missed reply to root two",
      threadOf: "r2",
      at: now + 4000,
    });

    const report = reconcileOutbound({
      platform: "cliq",
      store: t.mstore,
      mirror: t.mirror,
      postsInPond: (pondId) => t.store.roomPosts(pondId, { since: 0, limit: 1000 }),
      now: () => now + 5000,
    });
    expect(report).toEqual({ posts: 1, threadEntries: 2, cards: 0 });
    await t.mirror.idle();

    const r1Reply = t.adapter.posts.find((p) => p.msg.postId === "r1-reply")!;
    expect(r1Reply.msg.thread).toEqual({ rootExternalId: "ext1", chatId: null });

    const r2Root = t.adapter.posts.find((p) => p.msg.postId === "r2")!;
    const r2Reply = t.adapter.posts.find((p) => p.msg.postId === "r2-reply")!;
    expect(r2Root.msg.thread).toBeUndefined();
    expect(r2Reply.msg.thread).toEqual({ rootExternalId: "ext2", chatId: null });
  });

  it("enqueues missed Duck-thread items into their thread, once", async () => {
    const t = setupRig();
    const now = Date.now();
    const items: DuckThreadItem[] = [
      {
        id: "i1",
        kind: "person",
        at: new Date(now + 1000).toISOString(),
        text: "ping in duck thread",
        author: { kind: "person", name: "Sibhi", me: true },
      },
      {
        id: "i2",
        kind: "duck",
        at: new Date(now + 2000).toISOString(),
        text: "pong from duck",
        author: { kind: "duck", name: "Pip" },
      },
    ];
    const duckPort: DuckThreadPort = {
      watch: () => () => {},
      pondOf: (sid) => (sid === "s1" ? t.project.id : null),
      sessionOf: (did) => (did === "duck-1" ? "s1" : null),
      send: async () => undefined,
      read: (sid): DuckThreadSnapshot | null =>
        sid === "s1"
          ? {
              pondId: t.project.id,
              sessionId: "s1",
              duckId: "duck-1",
              duckName: "Pip",
              colourSeed: "seed-pip",
              items,
              nonces: new Map(),
              threadPostId: null,
            }
          : null,
    };

    const first = reconcileOutbound({
      platform: "cliq",
      store: t.mstore,
      mirror: t.mirror,
      postsInPond: () => [],
      duckSessionsInPond: () => ["s1"],
      duckThreads: duckPort,
      now: () => now + 5000,
    });
    // Root line ("Thread with You") + 2 thread entries = 3 entries.
    expect(first).toEqual({ posts: 0, threadEntries: 3, cards: 0 });
    await t.mirror.idle();
    expect(t.adapter.posts.map((p) => p.msg.text)).toEqual([
      "Thread with You",
      "ping in duck thread",
      "pong from duck",
    ]);
    expect(t.adapter.posts[1]!.msg.thread).toEqual({ rootExternalId: "ext1", chatId: null });
    expect(t.adapter.posts[2]!.msg.thread).toEqual({ rootExternalId: "ext1", chatId: null });

    const second = reconcileOutbound({
      platform: "cliq",
      store: t.mstore,
      mirror: t.mirror,
      postsInPond: () => [],
      duckSessionsInPond: () => ["s1"],
      duckThreads: duckPort,
      now: () => now + 6000,
    });
    expect(second).toEqual({ posts: 0, threadEntries: 0, cards: 0 });
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(3);
  });

  it("enqueues card updates when Task, Suggested, or ask card versions/states move on, and skips up-to-date cards", async () => {
    const now = Date.now();
    let cardState: WorkCard = buildWorkCard({
      task: {
        id: "t1",
        messageId: "p1",
        text: "Fix footer",
        title: "Fix footer",
        state: "working",
        discussion: [],
        createdAt: now + 1000,
        updatedAt: now + 1000,
        handedTo: { sessionId: "s1", duckId: "duck-1", title: "Pip", newThread: false },
      } as RoomTask,
      askedBy: { kind: "person", id: "owner", name: "Sibhi" },
      duck: { duckId: "duck-1", name: "Pip", sessionId: "s1", colourSeed: "seed-pip" },
      steps: { stepCount: 1, files: [] },
      view: {
        id: "t1",
        pond: "p",
        title: "Fix footer",
        status: { k: "working" },
        holder: { sessionId: "s1", duckId: "duck-1", name: "Pip" },
        steps: 1,
        version: 1,
        startedAt: now + 1000,
      } as never,
      version: 1,
    });

    let liveSuggestion: SuggestionFacts | null = {
      taskId: "t-sug",
      pondId: "unused",
      version: 1,
      title: "Clean logs",
      carries: { count: 2, from: [{ name: "Sibhi", kind: "owner" }] },
      goesTo: "Pip",
      actions: [
        { id: "go", label: "Go", order: 10, who: "owner" },
        { id: "new-duck", label: "New Duck", order: 20, who: "owner" },
        { id: "drop", label: "Drop", order: 100, who: "anyone" },
      ],
    };
    let sugOutcome: SuggestionOutcome | null = null;
    let liveAsk: AskFacts | null = {
      taskId: "t1",
      pondId: "unused",
      requestId: "rq1",
      kind: "question",
      text: "Which branch?",
      options: ["main", "dev"],
    };
    let resolvedAsk: AskResolution | null = null;

    const t = setupRig({
      card: (id) => (id === "t1" ? cardState : null),
      suggestion: (id) =>
        id === "t-sug" ? (liveSuggestion ? { ...liveSuggestion, pondId: t.project.id } : null) : null,
      suggestionOutcome: () => sugOutcome,
      ask: (id) => (id === "t1" ? (liveAsk ? { ...liveAsk, pondId: t.project.id } : null) : null),
      askResolved: (id, rid) => (id === "t1" && rid === "rq1" ? resolvedAsk : null),
    });

    // Mirror initial states: Task started + ask rq1 open; Suggestion v1 live.
    t.ws.apply({
      t: "task.made",
      pond: t.project.id,
      task: "t1",
      spec: { text: "Fix footer", title: "Fix footer" },
      at: now + 1000,
    });
    t.ws.apply({
      t: "act",
      task: "t1",
      action: "go",
      by: { id: "owner", name: "Sibhi" },
      args: { to: { sessionId: "s1", duckId: "duck-1", title: "Pip", newThread: false } },
      at: now + 1100,
    });
    t.mirror.reconcileTask("cliq", t.project.id, "t-sug");
    await t.mirror.idle();
    const initialPosts = t.adapter.posts.length;
    expect(initialPosts).toBeGreaterThanOrEqual(3); // On it, ask card, suggestion v1

    // Nothing moved -> reconcile enqueues nothing.
    expect(
      reconcileOutbound({
        platform: "cliq",
        store: t.mstore,
        mirror: t.mirror,
        postsInPond: () => [],
        tasksInPond: () => [
          { id: "t1", at: now + 1000 },
          { id: "t-sug", at: now + 1000 },
        ],
        now: () => now + 5000,
      }),
    ).toEqual({ posts: 0, threadEntries: 0, cards: 0 });

    // Now simulate missed transitions:
    // 1. Suggestion bumps from v1 -> v2
    liveSuggestion = { ...liveSuggestion!, version: 2, title: "Clean logs and metrics" };
    // 2. Ask rq1 answered on Mac
    liveAsk = null;
    resolvedAsk = { kind: "answer", by: "Sibhi" };
    // 3. Task t1 moves to done
    cardState = {
      ...cardState,
      status: "done",
      endedAt: now + 4000,
      settled: true,
      outcome: "Done",
      outcomeText: "All clean.",
      version: 2,
    };

    const moved = reconcileOutbound({
      platform: "cliq",
      store: t.mstore,
      mirror: t.mirror,
      postsInPond: () => [],
      tasksInPond: () => [
        { id: "t1", at: now + 1000 },
        { id: "t-sug", at: now + 1000 },
      ],
      now: () => now + 6000,
    });
    // Expect: Task done + done-line (2) + ask edit (1) + suggestion v2 post (1) + suggestion v1 Replaced edit (1) = 5.
    expect(moved).toEqual({ posts: 0, threadEntries: 0, cards: 5 });
    await t.mirror.idle();

    expect(t.adapter.posts.some((p) => p.msg.postId === "suggest:t-sug:v2")).toBe(true);
    expect(t.adapter.posts.some((p) => p.msg.postId === "task:t1#done")).toBe(true);
    expect(t.adapter.posts.some((p) => p.msg.postId === "task:t1#done-line")).toBe(true);
    expect(t.adapter.edits.some((e) => e.msg.postId === "suggest:t-sug:v1" && e.msg.text === REPLACED_TEXT)).toBe(true);
    expect(
      t.adapter.edits.some(
        (e) =>
          e.msg.postId === askPostId("t1", "rq1") && e.msg.text === "Answered by Sibhi" && e.msg.buttons?.length === 0,
      ),
    ).toBe(true);

    // Second pass: everything up-to-date, nothing enqueued.
    expect(
      reconcileOutbound({
        platform: "cliq",
        store: t.mstore,
        mirror: t.mirror,
        postsInPond: () => [],
        tasksInPond: () => [
          { id: "t1", at: now + 1000 },
          { id: "t-sug", at: now + 1000 },
        ],
        now: () => now + 7000,
      }),
    ).toEqual({ posts: 0, threadEntries: 0, cards: 0 });

    // 4. Suggestion v2 dropped on the Mac without mirror hearing -> edited to Dropped, buttons off.
    liveSuggestion = null;
    sugOutcome = { title: "Clean logs and metrics", kind: "dropped" };
    expect(
      reconcileOutbound({
        platform: "cliq",
        store: t.mstore,
        mirror: t.mirror,
        postsInPond: () => [],
        tasksInPond: () => [{ id: "t-sug", at: now + 1000 }],
        now: () => now + 8000,
      }),
    ).toEqual({ posts: 0, threadEntries: 0, cards: 1 });
    await t.mirror.idle();
    expect(
      t.adapter.edits.some(
        (e) =>
          e.msg.postId === "suggest:t-sug:v2" &&
          e.msg.text === "**Clean logs and metrics**\nDropped" &&
          e.msg.buttons?.length === 0,
      ),
    ).toBe(true);
  });

  it("does not enqueue a post that is already waiting or in flight in the outbox", async () => {
    const adapter = new FakeAdapter();
    let release!: () => void;
    adapter.gate = new Promise<void>((r) => {
      release = r;
    });
    const t = setupRig({ adapter });
    const now = Date.now();

    // Live post goes into outbox and blocks in flight on `adapter.gate`.
    t.room.post({
      id: "p-inflight",
      projectId: t.project.id,
      author: { kind: "person", id: "owner", name: "Sibhi" },
      kind: "message",
      text: "in flight",
      at: now + 1000,
    });
    // Second live post queues behind it in `mirror_outbox`.
    t.room.post({
      id: "p-queued",
      projectId: t.project.id,
      author: { kind: "person", id: "owner", name: "Sibhi" },
      kind: "message",
      text: "queued behind",
      at: now + 1100,
    });
    expect(t.mstore.outboxCount()).toBe(2);

    const report = reconcileOutbound({
      platform: "cliq",
      store: t.mstore,
      mirror: t.mirror,
      postsInPond: (pondId) => t.store.roomPosts(pondId, { since: 0, limit: 1000 }),
      now: () => now + 2000,
    });
    expect(report).toEqual({ posts: 0, threadEntries: 0, cards: 0 });
    expect(t.mstore.outboxCount()).toBe(2);

    release();
    await t.mirror.idle();
    expect(t.adapter.posts.map((p) => p.msg.postId)).toEqual(["p-inflight", "p-queued"]);
  });

  it("runs outbound reconcile from CliqReconciler's onReconcile hook (direct and startRoomMirrors wiring)", async () => {
    const t = setupRig();
    const now = Date.now();
    t.setEmitLivePosts(false);
    t.room.post({
      id: "p-hook",
      projectId: t.project.id,
      author: { kind: "person", id: "owner", name: "Sibhi" },
      kind: "message",
      text: "caught by hook",
      at: now + 1000,
    });

    const reconciler = new CliqReconciler({
      bridge: { run: vi.fn(async () => ({ ok: true, history: [] })) } as never,
      store: t.mstore,
      service: { receive: vi.fn(() => ({ ok: true, postId: "x", duplicate: true })) } as never,
      ownerId: "z-owner",
    });
    reconciler.onReconcile(() => {
      reconcileOutbound({
        platform: "cliq",
        store: t.mstore,
        mirror: t.mirror,
        postsInPond: (pondId) => t.store.roomPosts(pondId, { since: 0, limit: 1000 }),
        now: () => now + 2000,
      });
    });

    await reconciler.trigger("manual");
    await t.mirror.idle();
    expect(t.adapter.posts.map((p) => p.msg.postId)).toEqual(["p-hook"]);

    // Also verify the production wiring in startRoomMirrors registers onReconcile.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-mirrors-reconcile-"));
    dirs.push(dir);
    const nativeStore = new NativeStore(path.join(dir, "native.db"));
    const pond = nativeStore.createProject({ name: "p", rootPath: dir, defaultBranch: "main", kind: "folder" });
    const mirrorStore = new MirrorStore(nativeStore.sharedDb());
    mirrorStore.setBinding({ pondId: pond.id, platform: "cliq", target: "chan|CT_9", enabled: true });

    const room = Object.assign(new EventEmitter(), {
      post: () => ({}) as RoomPostRow,
      replyRef: (_p: string, id: string) => ({ threadOf: id }),
      editPost: () => ({}) as RoomPostRow,
      deletePost: () => ({}) as RoomPostRow,
      senderName: (r: RoomPostRow) => r.authorName,
      ownerName: () => "Sibhi",
      turnsOf: () => [],
    });
    const link: MirrorLink = { inbound: null };
    const fetchMock = vi.fn(async () => new Response("offline", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const running = startRoomMirrors({
      store: nativeStore,
      room: room as never,
      link,
      settings: {
        cliqWebhookUrl: "https://cliq.zoho.in/api/v2/bots/squeakbot/message?zapikey=FAKE",
        cliqTwoWay: { relaySecret: "a".repeat(64), ownerId: "z-owner", ownerEmail: "owner@example.com" },
      },
    });
    expect(running).not.toBeNull();
    nativeStore.addRoomPost({
      id: "p-wired",
      projectId: pond.id,
      authorKind: "person",
      authorId: "owner",
      authorName: "Sibhi",
      sessionId: null,
      kind: "message",
      level: "room",
      text: "missed before reconcile",
      toSessionId: null,
      at: Date.now() + 1000,
    });
    await running!.reconciler.trigger("manual");
    expect(mirrorStore.outboxPending("cliq", pond.id, "p-wired")).toBe(true);
    running!.stop();
    vi.unstubAllGlobals();
  });
});
