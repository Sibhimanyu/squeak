// A Duck's thread in Squeak and in Cliq are one conversation (ADR 0010, ADR 0017): the Mac's panel items go out to ONE Cliq
// thread, a reply in that thread is the same thread turn, and the same Cliq history is reconciled both ways.
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DuckThreadPort, DuckThreadSnapshot } from "../mirror/duck-thread-mirror.js";
import { MirrorStore } from "../mirror/mirror-store.js";
import type { MirrorAdapter, MirrorMessage } from "../mirror/mirror-types.js";
import type { MirrorMembersPort } from "../mirror/room-mirror.js";
import { duckThread, personItemNonces } from "../native/duck-thread.js";
import type { NewRoomPost } from "../native/room.js";
import { NativeStore, type RoomPostRow } from "../native/store.js";
import type { TimelineBody, TimelineEvent } from "../native/timeline.js";
import { DEFAULT_POLICY, type PondPolicy } from "../shared/pond-policy.js";
import { CliqInboundJournal } from "./cliq-inbound.js";
import { mirrorHooks } from "./cliq-host.js";
import type { CliqInboxRecord } from "./inbox.js";
import type { HistoryMessage } from "./cliq-bridge.js";
import { CliqReconciler } from "./cliq-reconcile.js";
import { handleMirrorInbound, startCliqMirror, type CliqRoomMessage } from "./cliq-mirror.js";
import { cliqTarget } from "./cliq-mirror-adapter.js";

const OWNER = "9001";
const WEBHOOK = "https://cliq.zoho.in/api/v2/bots/squeakbot/message?zapikey=KEY123";
const SECRET = "s".repeat(64);
const DUCK = "duck-1";
const SESSION = "sess-1";
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "duck-thread-cliq-"));
  dirs.push(d);
  return d;
}

/** The Duck's chat as the timeline log has it: events appended as turns happen, read through the real `duckThread`. */
function fakeThread(pondId: string) {
  const events: TimelineEvent[] = [];
  const listeners = new Set<(sessionId: string) => void>();
  const sent: Array<{ sessionId: string; text: string; clientNonce: string; author?: { id: string; name: string } }> =
    [];
  const state = { threadPostId: null as string | null, answers: [] as string[] };
  let seq = 0;
  const add = (b: TimelineBody): void => {
    events.push({ ...b, seq: ++seq } as TimelineEvent);
  };
  const fire = (): void => listeners.forEach((l) => l(SESSION));
  const snapshot = (): DuckThreadSnapshot => ({
    pondId,
    sessionId: SESSION,
    duckId: DUCK,
    duckName: "Pip",
    colourSeed: "seed-pip",
    threadPostId: state.threadPostId,
    nonces: personItemNonces(events),
    items: duckThread({
      events,
      requests: [],
      posts: new Map(),
      addressed: [],
      quotes: new Map(),
      ownerName: "Sib",
      duckName: "Pip",
    }),
  });
  const port: DuckThreadPort = {
    watch: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    pondOf: () => pondId,
    read: () => snapshot(),
    sessionOf: (id) => (id === DUCK ? SESSION : null),
    send: async (sessionId, text, o) => {
      sent.push({ sessionId, text, ...o });
    },
  };
  let turn = 0;
  /** The person types in the Mac's panel (or a send arrives): the turn starts; fires like the host's event does. */
  const personSays = (
    text: string,
    o: { nonce?: string; author?: { id: string; name: string; initial: string; kind: "person" } } = {},
  ): string => {
    const turnId = `t${++turn}`;
    add({
      type: "turn.started",
      turnId,
      promptMessageId: `m${turn}`,
      text,
      origin: { kind: "thread", duckId: DUCK },
      ...(o.nonce ? { clientNonce: o.nonce } : {}),
      ...(o.author ? { author: o.author } : {}),
      at: new Date().toISOString(),
    });
    fire();
    return turnId;
  };
  const duckAnswers = (turnId: string, text: string): void => {
    add({ type: "reply.done", turnId, messageId: `r-${turnId}`, text, at: new Date().toISOString() });
    add({ type: "turn.ended", turnId, outcome: "done", at: new Date().toISOString() });
    fire();
  };
  return { port, state, sent, personSays, duckAnswers, fire };
}

interface Rig {
  store: NativeStore;
  project: { id: string };
  mstore: MirrorStore;
  room: EventEmitter & { post(i: NewRoomPost): RoomPostRow };
  posted: NewRoomPost[];
  running: NonNullable<ReturnType<typeof startCliqMirror>>;
  thread: ReturnType<typeof fakeThread>;
  sent: MirrorMessage[];
  ids: string[];
}

function setup(
  opts: { members?: MirrorMembersPort; mstore?: MirrorStore; store?: NativeStore; editFails?: boolean } = {},
): Rig {
  const store = opts.store ?? new NativeStore(":memory:");
  const project =
    store.listProjects()[0] ??
    store.createProject({ name: "app", rootPath: tmp(), defaultBranch: "main", kind: "folder" });
  const mstore = opts.mstore ?? new MirrorStore(new Database(":memory:"));
  mstore.setBinding({ pondId: project.id, platform: "cliq", target: cliqTarget("squeakpond", "CT_1"), enabled: true });
  const posted: NewRoomPost[] = [];
  const room = Object.assign(new EventEmitter(), {
    post(input: NewRoomPost): RoomPostRow {
      posted.push(input);
      const row = store.addRoomPost({
        ...(input.id ? { id: input.id } : {}),
        projectId: input.projectId,
        authorKind: input.author.kind,
        authorId: input.author.id ?? null,
        authorName: input.author.name,
        sessionId: null,
        kind: input.kind,
        level: input.level ?? "room",
        text: input.text,
        toSessionId: null,
        ...(input.threadOf ? { threadOf: input.threadOf } : {}),
        at: input.at ?? Date.now(),
      });
      room.emit("post", row);
      return row;
    },
    replyRef: (_projectId: string, id: string) => ({ threadOf: id }),
    editPost: (id: string, actor: { id: string }, text: unknown) => {
      if (opts.editFails) throw new Error("That post can no longer be changed.");
      const r = store.roomPostById(id)!;
      if ((r.authorId ?? "owner") !== actor.id) throw new Error("You can only change your own posts.");
      store.editRoomPost(id, String(text), Date.now());
      return store.roomPostById(id)!;
    },
    deletePost: (id: string, actor: { id: string }) => {
      const r = store.roomPostById(id)!;
      if ((r.authorId ?? "owner") !== actor.id) throw new Error("You can only change your own posts.");
      store.tombstoneRoomPost(id, Date.now());
      return store.roomPostById(id)!;
    },
    senderName: (r: RoomPostRow) => r.authorName,
    colourSeedOf: (r: RoomPostRow) => (r.authorKind === "agent" ? "seed-pip" : null),
  });
  const sent: MirrorMessage[] = [];
  const ids: string[] = [];
  let n = 0;
  const adapter: MirrorAdapter = {
    platform: "cliq",
    capabilities: { edit: true, customSender: true, threads: true },
    post: async (_t, msg) => {
      sent.push(msg);
      const id = `${1000 + ++n}_1`;
      ids.push(id);
      return id;
    },
    edit: async () => true,
  };
  const thread = fakeThread(project.id);
  const running = startCliqMirror({
    env: { webhookUrl: WEBHOOK, secret: SECRET, ownerId: OWNER },
    store: mstore,
    room,
    feed: { store, turnsOf: () => [] },
    postById: (id) => store.roomPostById(id),
    adapter,
    duckThreads: thread.port,
    ...(opts.members ? { members: opts.members } : {}),
  })!;
  return { store, project, mstore, room, posted, running, thread, sent, ids };
}

const msg = (over: Partial<CliqRoomMessage> = {}): CliqRoomMessage => ({
  chatId: "CT_1",
  messageId: "1796628054042_22806560652",
  orgId: "org1",
  userId: OWNER,
  name: "Sib",
  text: "hello Room",
  ...over,
});
const inThread = (parentMessageId: string, over: Partial<CliqRoomMessage> = {}): CliqRoomMessage => ({
  ...msg({ chatId: "CT_1-T-77", messageId: "2000_5" }),
  thread: { parentChatId: "CT_1", title: "", parentMessageId },
  ...over,
});

/** A Member's policy where the Room is the way to a Duck (the default): `message-duck` is refused. */
const memberPort = (policy: PondPolicy = DEFAULT_POLICY): MirrorMembersPort => ({
  memberOf: (_pond, account) =>
    account === "owner" ? { memberId: "owner", role: "owner" } : { memberId: `m-${account}`, role: "member" },
  policyOf: () => policy,
});

describe("a Duck's thread goes out to one Cliq thread", () => {
  it("posts the Owner's line as themselves and the Duck's as the Duck, in order, under ONE 'Thread with You' root", async () => {
    const t = setup();
    const turn = t.thread.personSays("hi");
    t.thread.duckAnswers(turn, "Hello Sib");
    await vi.waitFor(() => expect(t.sent).toHaveLength(3));
    const [root, owner, duck] = t.sent as [MirrorMessage, MirrorMessage, MirrorMessage];
    expect(root).toMatchObject({ text: "Thread with You", sender: { kind: "duck", name: "Pip" } });
    expect(root.thread).toBeUndefined();
    expect(owner).toMatchObject({
      postId: `dt:p-${turn}`,
      text: "hi",
      sender: { kind: "person", name: "Sib", self: true },
    });
    expect(duck).toMatchObject({ postId: `dt:d-r-${turn}`, text: "Hello Sib", sender: { kind: "duck", name: "Pip" } });
    // Both entries went under the root's message, in the one thread.
    expect(owner.threadUnder).toBe(root.postId);
    expect(duck.threadUnder).toBe(root.postId);
    expect(t.mstore.threadByRoot("cliq", t.project.id, root.postId)).toMatchObject({ externalRootId: t.ids[0] });
    // Nothing of this is a Room post.
    expect(t.posted).toHaveLength(0);
  });

  it("hangs the thread from the Room message it belongs to, and then posts no root line of its own", async () => {
    const t = setup();
    const roomPost = t.store.addRoomPost({
      projectId: t.project.id,
      authorKind: "person",
      authorId: "owner",
      authorName: "Sib",
      sessionId: null,
      kind: "message",
      level: "room",
      text: "look at the login bug",
      toSessionId: null,
      at: Date.now(),
    });
    t.room.emit("post", roomPost);
    await vi.waitFor(() => expect(t.sent).toHaveLength(1));
    t.thread.state.threadPostId = roomPost.id;
    const turn = t.thread.personSays("any news?");
    t.thread.duckAnswers(turn, "Looking now");
    await vi.waitFor(() => expect(t.sent).toHaveLength(3));
    expect(t.sent.some((m) => m.text.startsWith("Thread with"))).toBe(false);
    expect(t.sent[1]!.threadUnder).toBe(roomPost.id);
    expect(t.sent[2]!.threadUnder).toBe(roomPost.id);
    expect(t.mstore.duckThreadRoot("cliq", t.project.id, DUCK, "owner")).toBe(roomPost.id);
  });

  it("posts a Member's line as '<Name> · via Squeak' in a thread of their own", async () => {
    const t = setup();
    const turn = t.thread.personSays("can you check the build?", {
      author: { id: "m1", name: "Asha", initial: "A", kind: "person" },
    });
    t.thread.duckAnswers(turn, "On it");
    await vi.waitFor(() => expect(t.sent).toHaveLength(3));
    expect(t.sent[0]).toMatchObject({ text: "Thread with Asha" });
    expect(t.sent[1]).toMatchObject({ text: "can you check the build?", sender: { name: "Asha · via Squeak" } });
    expect(t.sent[1]!.sender.self).toBeUndefined();
  });

  it("running it again posts nothing new, including after a restart", async () => {
    const mstore = new MirrorStore(new Database(":memory:"));
    const store = new NativeStore(":memory:");
    const t = setup({ mstore, store });
    const turn = t.thread.personSays("hi");
    t.thread.duckAnswers(turn, "Hello");
    await vi.waitFor(() => expect(t.sent).toHaveLength(3));
    t.thread.fire();
    t.thread.fire();
    await new Promise((r) => setTimeout(r, 30));
    expect(t.sent).toHaveLength(3);
    // The same conversation seen by a mirror that has just started (the host restarted): still nothing.
    t.running.stop();
    const again = setup({ mstore, store });
    again.thread.personSays("hi");
    again.thread.fire();
    await new Promise((r) => setTimeout(r, 30));
    // The turn has the same item id as before: it is known, so nothing is posted, root line included.
    expect(again.sent).toHaveLength(0);
  });

  it("leaves out tool runs", async () => {
    const t = setup();
    const turn = t.thread.personSays("run it");
    t.thread.duckAnswers(turn, "done");
    await vi.waitFor(() => expect(t.sent).toHaveLength(3));
    expect(t.sent.map((m) => m.text)).toEqual(["Thread with You", "run it", "done"]);
  });
});

describe("a reply in a Duck's Cliq thread", () => {
  async function opened() {
    const t = setup();
    const turn = t.thread.personSays("hi");
    t.thread.duckAnswers(turn, "Hello");
    await vi.waitFor(() => expect(t.sent).toHaveLength(3));
    return { t, rootExternal: t.ids[0]! };
  }

  it("reaches the Duck as a thread turn, is not a Room post, and does not come back out as a second line", async () => {
    const { t, rootExternal } = await opened();
    const heard = await t.running.service.receive(inThread(rootExternal, { text: "and the tests?" }));
    expect(heard).toMatchObject({ ok: true, duplicate: false });
    await vi.waitFor(() => expect(t.thread.sent).toHaveLength(1));
    expect(t.thread.sent[0]).toMatchObject({ sessionId: SESSION, text: "and the tests?" });
    expect(t.thread.sent[0]!.author).toBeUndefined();
    expect(t.thread.sent[0]!.clientNonce).toBe("cliq:2000_5");
    expect(t.posted).toHaveLength(0);
    // The thread's chat is learned from this first reply.
    expect(t.mstore.threadByChat("cliq", t.project.id, "CT_1-T-77")?.rootPostId).toContain("dt-root:");
    // The turn starts: its item carries the nonce, so it is mapped to the Cliq message, not posted again.
    const before = t.sent.length;
    t.thread.personSays("and the tests?", { nonce: "cliq:2000_5" });
    await new Promise((r) => setTimeout(r, 30));
    expect(t.sent).toHaveLength(before);
    expect(t.mstore.postIdOf("cliq", t.project.id, "2000_5")).toBeTruthy();
  });

  it("a quote of a Duck entry from the channel reaches that Duck as a thread turn", async () => {
    const { t } = await opened();
    // The address still works after the visible Duck-thread slice has rolled over.
    t.thread.port.read = () => null;
    const quote = t.ids[t.sent.findIndex((post) => post.postId.startsWith("dt:d-"))]!;
    expect(await t.running.service.receive(msg({ replyToId: quote, text: "quote this line" }))).toMatchObject({
      ok: true,
    });
    expect(t.thread.sent).toMatchObject([{ sessionId: SESSION, text: "quote this line" }]);
    expect(t.posted).toHaveLength(0);
    // A legacy Duck-thread entry outside both the index and the projection dead-letters with a reason.
    t.mstore.setMessage("cliq", t.project.id, "dt:legacy-1", "9999_1", "line");
    expect(await t.running.service.receive(msg({ replyToId: "9999_1", messageId: "2000_6", text: "too old" }))).toEqual(
      {
        ok: false,
        reason: "rejected",
        message: "That Duck thread entry is no longer available.",
      },
    );
  });

  it("delivers concurrent copies of the same Duck-thread message single-flight", async () => {
    const { t, rootExternal } = await opened();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: string[] = [];
    const baseSend = t.thread.port.send;
    t.thread.port.send = async (sessionId, text, o) => {
      calls.push(text);
      await gate;
      return baseSend(sessionId, text, o);
    };
    const first = t.running.service.receive(inThread(rootExternal, { messageId: "2000_8", text: "once only" }));
    const second = t.running.service.receive(inThread(rootExternal, { messageId: "2000_8", text: "once only" }));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    release();
    expect(await first).toMatchObject({ ok: true, duplicate: false });
    expect(await second).toMatchObject({ ok: true, duplicate: true });
    expect(calls).toHaveLength(1);
  });

  it("keeps the journal entry through a rejected Duck delivery and clears it after acceptance", async () => {
    const { t, rootExternal } = await opened();
    let clock = Date.now();
    const journal = new CliqInboundJournal(new Database(":memory:"), { now: () => clock });
    const { onRoom } = mirrorHooks((body) => handleMirrorInbound(t.running, body));
    const record: CliqInboxRecord = {
      id: "delivery",
      kind: "room",
      arg: "",
      msgid: null,
      body: "try again",
      userId: OWNER,
      sentAt: clock,
      room: {
        chatId: "CT_1-T-77",
        channelId: "P1",
        orgId: "org1",
        name: "Sib",
        messageId: "2000_5",
        replyToId: null,
        chatType: "thread",
        parentChatId: "CT_1",
        parentMessageId: rootExternal,
      },
    };
    let attempted = false;
    let rejectSend!: (reason: Error) => void;
    const failure = new Promise<never>((_resolve, reject) => {
      rejectSend = reject;
    });
    const accepted = t.thread.port.send;
    t.thread.port.send = () => {
      attempted = true;
      return failure;
    };
    let listed = true;
    const handling = journal.drain(
      {
        list: async () => (listed ? [record] : []),
        delete: async () => {
          listed = false;
        },
      },
      onRoom,
    );
    await vi.waitFor(() => expect(attempted).toBe(true));
    expect(journal.pending()).toBe(1);
    rejectSend(new Error("temporary runner failure"));
    await handling;
    expect(journal.pending()).toBe(1);
    expect(t.thread.sent).toHaveLength(0);
    t.thread.port.send = accepted;
    clock += 5_000;
    await journal.run(onRoom);
    expect(journal.pending()).toBe(0);
    expect(journal.deadLetters().count).toBe(0);
    expect(t.thread.sent).toMatchObject([{ sessionId: SESSION, text: "try again" }]);
  });

  it("dead-letters a Duck's permanent refusal with its reason", async () => {
    const { t, rootExternal } = await opened();
    const journal = new CliqInboundJournal(new Database(":memory:"));
    const { onRoom } = mirrorHooks((body) => handleMirrorInbound(t.running, body));
    t.thread.port.send = async () => ({ refused: "That Duck has closed." });
    await journal.drain(
      {
        list: async () => [
          {
            id: "refusal",
            kind: "room",
            arg: "",
            msgid: null,
            body: "hello",
            userId: OWNER,
            sentAt: Date.now(),
            room: {
              chatId: "CT_1-T-77",
              channelId: "P1",
              orgId: "org1",
              name: "Sib",
              messageId: "2000_5",
              replyToId: null,
              chatType: "thread",
              parentChatId: "CT_1",
              parentMessageId: rootExternal,
            },
          },
        ],
        delete: async () => {},
      },
      onRoom,
    );
    expect(journal.pending()).toBe(0);
    expect(journal.deadLetters().reasons).toEqual([{ reason: "That Duck has closed.", count: 1 }]);
    expect(t.thread.sent).toHaveLength(0);
  });

  it("a redelivery of the same Cliq message reaches the Duck once", async () => {
    const { t, rootExternal } = await opened();
    await t.running.service.receive(inThread(rootExternal, { text: "once" }));
    const again = await t.running.service.receive(inThread(rootExternal, { text: "once" }));
    expect(again.ok === false ? again.reason : "ok").toBe("ignored");
    await vi.waitFor(() => expect(t.thread.sent).toHaveLength(1));
  });

  it("is refused for a Member whose Pond policy does not let them message a Duck, with the reason", async () => {
    const t = setup({ members: memberPort() });
    const turn = t.thread.personSays("hi");
    t.thread.duckAnswers(turn, "Hello");
    await vi.waitFor(() => expect(t.sent).toHaveLength(3));
    const heard = await t.running.service.receive(
      inThread(t.ids[0]!, { userId: "777", accountId: "acct-asha", text: "psst" }),
    );
    expect(heard.ok).toBe(false);
    if (!heard.ok) {
      expect(heard.reason).toBe("refused");
      expect(heard.message.length).toBeGreaterThan(0);
    }
    expect(t.thread.sent).toHaveLength(0);
    expect(t.posted).toHaveLength(0);
  });

  it("goes through for a Member when the Pond lets Members message Ducks, named as themselves", async () => {
    const t = setup({ members: memberPort({ ...DEFAULT_POLICY, reachDucks: "direct" }) });
    const turn = t.thread.personSays("hi");
    t.thread.duckAnswers(turn, "Hello");
    await vi.waitFor(() => expect(t.sent).toHaveLength(3));
    const heard = await t.running.service.receive(
      inThread(t.ids[0]!, { userId: "777", accountId: "acct-asha", name: "Asha", text: "me too" }),
    );
    expect(heard).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(t.thread.sent).toHaveLength(1));
    expect(t.thread.sent[0]!.author).toMatchObject({ name: "Asha" });
  });

  it("reaches the Duck through the host's inbound handler, carrying the parent message id", async () => {
    const { t, rootExternal } = await opened();
    const result = await handleMirrorInbound(t.running, {
      kind: "room",
      chatId: "CT_1-T-77",
      messageId: "2000_9",
      orgId: "org1",
      userId: OWNER,
      name: "Sib",
      text: "via the handler",
      sentAt: Date.now(),
      chatType: "thread",
      parentChatId: "CT_1",
      title: "",
      parentMessageId: rootExternal,
    });
    expect(result).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(t.thread.sent).toHaveLength(1));
    expect(t.thread.sent[0]!.text).toBe("via the handler");
  });
});

describe("a Cliq thread is matched to its root by the parent message id", () => {
  it("uses the parent id, not the title", async () => {
    const t = setup();
    const post = (text: string) =>
      t.store.addRoomPost({
        projectId: t.project.id,
        authorKind: "person",
        authorId: "owner",
        authorName: "Sib",
        sessionId: null,
        kind: "message",
        level: "room",
        text,
        toSessionId: null,
        at: Date.now(),
      });
    const alpha = post("alpha plan");
    const beta = post("beta plan");
    t.room.emit("post", alpha);
    t.room.emit("post", beta);
    await vi.waitFor(() => expect(t.sent).toHaveLength(2));
    const alphaExternal = t.mstore.externalIdOf("cliq", t.project.id, alpha.id)!;
    // The title says "beta plan", the parent message is alpha's: alpha wins.
    const heard = await t.running.service.receive({
      ...msg({ chatId: "CT_1-T-5", messageId: "3000_1", text: "in the thread" }),
      thread: { parentChatId: "CT_1", title: "beta plan", parentMessageId: alphaExternal },
    });
    expect(heard).toMatchObject({ ok: true });
    expect(t.posted.at(-1)).toMatchObject({ threadOf: alpha.id });
    expect(t.mstore.threadByChat("cliq", t.project.id, "CT_1-T-5")?.rootPostId).toBe(alpha.id);
  });

  it("a parent the Room never saw is a main-Room line, even when the title would match something", async () => {
    const t = setup();
    const post = t.store.addRoomPost({
      projectId: t.project.id,
      authorKind: "person",
      authorId: "owner",
      authorName: "Sib",
      sessionId: null,
      kind: "message",
      level: "room",
      text: "kick off the plan",
      toSessionId: null,
      at: Date.now(),
    });
    t.room.emit("post", post);
    await vi.waitFor(() => expect(t.sent).toHaveLength(1));
    await t.running.service.receive({
      ...msg({ chatId: "CT_1-T-6", messageId: "3000_2" }),
      thread: { parentChatId: "CT_1", title: "kick off the plan", parentMessageId: "999_999" },
    });
    expect(t.posted.at(-1)).not.toHaveProperty("threadOf");
  });
});

describe("an Owner's edit or delete in Cliq of a post the Room sent as them", () => {
  async function ownerPost(t: Rig) {
    const post = t.store.addRoomPost({
      projectId: t.project.id,
      authorKind: "person",
      authorId: "owner",
      authorName: "Sib",
      sessionId: null,
      kind: "message",
      level: "room",
      text: "first draft",
      toSessionId: null,
      at: Date.now(),
    });
    t.room.emit("post", post);
    await vi.waitFor(() => expect(t.sent).toHaveLength(1));
    return { post, external: t.mstore.externalIdOf("cliq", t.project.id, post.id)! };
  }

  it("edits the Room post", async () => {
    const t = setup();
    const { post, external } = await ownerPost(t);
    const out = await t.running.service.receive(msg({ messageId: external, action: "edited", text: "final draft" }));
    expect(out).toMatchObject({ ok: true, postId: post.id });
    expect(t.store.roomPostById(post.id)!.text).toBe("final draft");
  });

  it("deletes the Room post (a tombstone)", async () => {
    const t = setup();
    const { post, external } = await ownerPost(t);
    expect(await t.running.service.receive(msg({ messageId: external, action: "deleted", text: "" }))).toMatchObject({
      ok: true,
    });
    expect(t.store.roomPostById(post.id)!.deletedAt).not.toBeNull();
  });

  it("is a dead letter with the Room's reason when the Room refuses", async () => {
    const t = setup({ editFails: true });
    const { post, external } = await ownerPost(t);
    const out = await t.running.service.receive(msg({ messageId: external, action: "edited", text: "nope" }));
    expect(out).toMatchObject({ ok: false, reason: "rejected", message: "That post can no longer be changed." });
    expect(t.store.roomPostById(post.id)!.text).toBe("first draft");
  });

  it("leaves a Duck's line alone (the Owner did not write it)", async () => {
    const t = setup();
    const duckLine = t.store.addRoomPost({
      projectId: t.project.id,
      authorKind: "agent",
      authorId: "s1",
      authorName: "Pip",
      sessionId: null,
      kind: "message",
      level: "room",
      text: "done",
      toSessionId: null,
      at: Date.now(),
    });
    t.room.emit("post", duckLine);
    await vi.waitFor(() => expect(t.sent).toHaveLength(1));
    const external = t.mstore.externalIdOf("cliq", t.project.id, duckLine.id)!;
    expect(
      await t.running.service.receive(msg({ messageId: external, action: "edited", text: "mine now" })),
    ).toMatchObject({
      ok: false,
      reason: "ignored",
    });
    expect(t.store.roomPostById(duckLine.id)!.text).toBe("done");
  });
});

describe("a quote-reply to a thread-reply post", () => {
  it("lands in that reply's own thread (its root)", async () => {
    const t = setup();
    const root = t.store.addRoomPost({
      projectId: t.project.id,
      authorKind: "person",
      authorId: "owner",
      authorName: "Sib",
      sessionId: null,
      kind: "message",
      level: "room",
      text: "kick off",
      toSessionId: null,
      at: Date.now(),
    });
    t.room.emit("post", root);
    await vi.waitFor(() => expect(t.sent).toHaveLength(1));
    const reply = t.store.addRoomPost({
      projectId: t.project.id,
      authorKind: "person",
      authorId: "owner",
      authorName: "Sib",
      sessionId: null,
      kind: "message",
      level: "room",
      text: "a reply in the thread",
      toSessionId: null,
      threadOf: root.id,
      at: Date.now(),
    });
    t.room.emit("post", reply);
    await vi.waitFor(() => expect(t.sent).toHaveLength(2));
    const replyExternal = t.mstore.externalIdOf("cliq", t.project.id, reply.id)!;
    const heard = await t.running.service.receive(
      msg({ messageId: "4000_1", replyToId: replyExternal, text: "agreed" }),
    );
    expect(heard).toMatchObject({ ok: true });
    expect(t.posted.at(-1)).toMatchObject({ threadOf: root.id, text: "agreed" });
  });
});

describe("history reconcile reads each thread’s own chat", () => {
  const row = (over: Partial<HistoryMessage> = {}): HistoryMessage => ({
    id: "1796628000000 111",
    time: String(Date.now() - 5 * 60_000),
    senderId: OWNER,
    senderName: "Sib",
    senderType: "user",
    text: "missed",
    chatType: "channel",
    parentMessageId: "",
    ...over,
  });

  it("reads each known thread and recovers its missed replies", async () => {
    const t = setup();
    const turn = t.thread.personSays("hi");
    t.thread.duckAnswers(turn, "Hello");
    await vi.waitFor(() => expect(t.sent).toHaveLength(3));
    const rootExternal = t.ids[0]!;
    // The thread's chat becomes known with a first reply.
    await t.running.service.receive(inThread(rootExternal, { messageId: "2000_1", text: "first" }));
    expect(t.mstore.threadsWithChat("cliq", t.project.id)).toHaveLength(1);

    const calls: Array<Record<string, string>> = [];
    const run = vi.fn(async (_op: string, fields: Record<string, string>) => {
      calls.push(fields);
      if (fields.chat === "CT_1-T-77")
        return {
          ok: true,
          history: [
            row({
              id: "2000 2",
              text: "missed in the thread",
              chatType: "thread",
              parentMessageId: rootExternal,
            }),
          ],
        };
      return { ok: true, history: [] };
    });
    const reconciler = new CliqReconciler({
      bridge: { run } as never,
      store: t.mstore,
      service: t.running.service,
      ownerId: OWNER,
    });
    const report = await reconciler.trigger("manual");
    expect(
      calls
        .filter((c) => !c.discover)
        .map((c) => c.chat)
        .sort(),
    ).toEqual(["CT_1", "CT_1-T-77"]);
    // The missed thread reply reached the Duck, once.
    expect(report.imported).toBe(1);
    await vi.waitFor(() => expect(t.thread.sent.map((s) => s.text)).toEqual(["first", "missed in the thread"]));
    expect((await reconciler.trigger("manual")).imported).toBe(0);
    expect(t.thread.sent).toHaveLength(2);
  });

  it("caps the initial scan at seven days when nothing has been reconciled", async () => {
    const t = setup();
    const run = vi.fn(async () => ({ ok: true, history: [] }));
    const reconciler = new CliqReconciler({
      bridge: { run } as never,
      store: t.mstore,
      service: t.running.service,
      ownerId: OWNER,
      now: () => 1_800_000_000_000,
    });
    await reconciler.trigger("manual");
    expect(run).toHaveBeenCalledWith(
      "history",
      expect.objectContaining({ fromtime: String(1_800_000_000_000 - 7 * 86_400_000 - 1) }),
    );
  });
});
