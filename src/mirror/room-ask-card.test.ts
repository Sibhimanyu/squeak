// The question card and the Allow / Deny card in a mirrored chat: the Duck's own line stays a plain line, one Squeak card
// under it carries the buttons, a tap decides through RoomTasks as the person who tapped, and a card whose request is over
// says who decided and loses its buttons.

import { EventEmitter } from "node:events";

import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import { handleMirrorTap } from "../cliq/cliq-mirror.js";
import { NativeStore, type RoomPostRow } from "../native/store.js";
import type { TaskActor } from "../native/room-task-decide.js";
import { TaskError, type RoomTask } from "../native/room-task-types.js";
import type { WorkCard } from "../native/room-work-card.js";
import type { Change } from "../native/work-state/index.js";
import { DEFAULT_POLICY } from "../shared/pond-policy.js";
import { askButtons, askFamily, parseAskPostId } from "./ask-card.js";
import { asksPort } from "./ask-port.js";
import { DuckThreadMirror } from "./duck-thread-mirror.js";
import { MirrorStore } from "./mirror-store.js";
import type { MirrorAdapter, MirrorMessage } from "./mirror-types.js";
import { CARD_CHANGED, encodeCardKey, parseCardKey, RoomCardTaps, type CardTap } from "./room-card-taps.js";
import { RoomMirror } from "./room-mirror.js";

class FakeAdapter implements MirrorAdapter {
  readonly platform = "cliq";
  capabilities = { edit: true, customSender: true, threads: true };
  posts: MirrorMessage[] = [];
  edits: { id: string; msg: MirrorMessage }[] = [];
  n = 100;
  async post(_t: string, msg: MirrorMessage) {
    this.posts.push(msg);
    return `${++this.n}`;
  }
  async edit(_t: string, id: string, msg: MirrorMessage) {
    this.edits.push({ id, msg });
    return true;
  }
}

const POND = "pond-1";
const OWNER_ZUID = "z-owner";

type Open =
  | { id: string; kind: "question"; question: string; options: string[] }
  | { id: string; kind: "approval"; why: string; command: string };

const QUESTION: Open = { id: "rq1", kind: "question", question: "Which branch?", options: ["main", "dev"] };
const APPROVAL: Open = { id: "rq2", kind: "approval", why: "Run the migration", command: "npm run migrate" };

/** A RoomTasks with one Task whose Duck waits on one request; deciding it resolves it and stamps who, as the real one does. */
function fakeTasks(open: Open, taskId: string) {
  const calls: Array<{ body: Record<string, unknown>; actor: TaskActor | undefined }> = [];
  const row = {
    id: taskId,
    messageId: "p1",
    text: "Fix the footer cutoff",
    title: "Fix the footer cutoff",
    state: "blocked",
    discussion: [],
    handedTo: { sessionId: "s1", duckId: "duck-1", title: "Pip", newThread: false },
  } as unknown as RoomTask;
  const state = { open: open as Open | null, refuse: null as TaskError | null };
  const card = (): WorkCard =>
    ({
      taskId,
      postId: "p1",
      title: row.title,
      duck: { duckId: "duck-1", name: "Pip", sessionId: "s1", colourSeed: "seed-pip" },
      status: state.open ? "asking" : "working",
      ...(state.open
        ? {
            need:
              state.open.kind === "question"
                ? { kind: "question", requestId: state.open.id, text: state.open.question, options: state.open.options }
                : {
                    kind: "approval",
                    requestId: state.open.id,
                    command: state.open.command,
                    why: state.open.why,
                  },
          }
        : {}),
      // The card's own stamp of who decided (`moment.answered`), what the Mac draws; the mirror reads it from here.
      ...(row.asked
        ? {
            moment: {
              kind: row.asked.kind,
              requestId: row.asked.requestId,
              text: "",
              options: [],
              freeText: true,
              answered: row.asked.answered,
            },
          }
        : {}),
    }) as unknown as WorkCard;
  const tasks = {
    get: (id: string) => (id === taskId ? { task: row, projectId: POND } : null),
    cardOf: (id: string) => (id === taskId ? card() : undefined),
    act: async (_p: string, _id: string, body: Record<string, unknown>, actor?: TaskActor) => {
      calls.push({ body, actor });
      if (state.refuse) throw state.refuse;
      if (!state.open || body.requestId !== state.open.id) throw new TaskError("No such question for this task.", 404);
      const kind = body.action as "answer" | "allow" | "deny";
      row.asked = {
        kind: state.open.kind,
        requestId: state.open.id,
        text: "",
        answered: {
          kind,
          choice: String(body.choice ?? body.text ?? ""),
          by: { id: actor?.id ?? "owner", name: actor?.name ?? "?" },
          at: 1,
        },
      };
      state.open = null;
      row.state = "working";
      return row;
    },
  };
  return { tasks, row, calls, state, card };
}

const OWNER = { userId: OWNER_ZUID, name: "Sibhi" };
const RAVI = { userId: "z-ravi", accountId: "acct-ravi", name: "Ravi" };
const VEE = { userId: "z-vee", accountId: "acct-vee", name: "Vee" };

function setup(open: Open = QUESTION, taskId = "t1") {
  const store = new NativeStore(":memory:");
  const mstore = new MirrorStore(new Database(":memory:"));
  const adapter = new FakeAdapter();
  const t = fakeTasks(open, taskId);
  store.saveRoomTask({
    id: taskId,
    projectId: POND,
    messageId: "p1",
    data: JSON.stringify(t.row),
    updatedAt: Date.now(),
  });
  const port = asksPort(t.tasks, { ownerName: () => "Sibhi" });
  const listeners = new Set<(c: Change) => void>();
  const room = Object.assign(new EventEmitter(), {
    post: () => ({}) as RoomPostRow,
    replyRef: (_p: string, id: string) => ({ threadOf: id }),
    editPost: () => ({}) as RoomPostRow,
    deletePost: () => ({}) as RoomPostRow,
    senderName: () => "Owner",
  });
  const members = {
    memberOf: (_pond: string, account: string) =>
      account === "owner"
        ? { memberId: "owner", role: "owner" as const }
        : account === "acct-ravi"
          ? { memberId: "m-ravi", role: "member" as const }
          : account === "acct-vee"
            ? { memberId: "m-vee", role: "viewer" as const }
            : null,
    policyOf: () => DEFAULT_POLICY,
  };
  const accounts = {
    accountOf: (_p: string, _org: string, user: string) => (user === OWNER_ZUID ? "owner" : null),
  };
  const mirror = new RoomMirror({
    room,
    feed: { store, turnsOf: () => [] },
    store: mstore,
    adapters: [adapter],
    accounts,
    members,
    postById: (id) => store.roomPostById(id),
    taskCards: {
      watch: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      card: () => t.card(),
      ask: (id) => port.live(id),
      askResolved: (id, rid) => port.resolved(id, rid),
    },
    sleep: async () => {},
  });
  mirror.start();
  mstore.setBinding({ pondId: POND, platform: "cliq", target: "chan", enabled: true });
  const taps = new RoomCardTaps({
    families: { q: askFamily(port) },
    accounts,
    members,
    ownerName: () => "Sibhi",
    bound: (pond, platform) => mstore.getBinding(pond, platform)?.enabled === true,
    say: (to) => mirror.say(to),
  });
  const changed = () => {
    for (const fn of listeners) fn({ kind: "task", pond: POND, id: taskId, version: 1 });
  };
  let n = 0;
  const tap = (
    action: string,
    who: { userId: string; accountId?: string; name?: string },
    over: Partial<CardTap> & { ref?: string } = {},
  ): CardTap => {
    const { ref, ...rest } = over;
    return {
      platform: "cliq",
      recordId: `rec${++n}`,
      key: encodeCardKey({ family: "q", action, taskId, ref: ref ?? t.state.open?.id ?? "rq1" }),
      messageId: cardMessageId(),
      user: { orgId: "org", ...who },
      ...rest,
    };
  };
  /** The platform's message id of the ask card (the one with buttons). */
  const cardMessageId = (): string | null => {
    const i = adapter.posts.findIndex((p) => p.buttons && p.buttons.length > 0);
    return i < 0 ? null : String(101 + i);
  };
  return { adapter, mirror, mstore, taps, t, changed, tap, cardMessageId };
}

const cardOf = (s: ReturnType<typeof setup>) => s.adapter.posts.find((p) => p.buttons && p.buttons.length > 0)!;

describe("a question the Duck asks", () => {
  it("keeps the Duck's line plain and posts one Squeak card under it with a button per option and Reply", async () => {
    const s = setup();
    s.changed();
    s.changed(); // the same request again is not a second card
    await s.mirror.idle();
    const duckLine = s.adapter.posts.find((p) => p.text.startsWith("Needs you:"))!;
    expect(duckLine.sender.kind).toBe("duck");
    expect(duckLine.buttons).toBeUndefined();
    const card = cardOf(s);
    expect(s.adapter.posts.filter((p) => p.buttons)).toHaveLength(1);
    expect(card.sender).toEqual({ kind: "room", name: "Squeak" });
    expect(card.text).toBe("**Which branch?**");
    expect(card.buttons!.map((b) => b.label)).toEqual(["main", "dev", "Reply"]);
    for (const b of card.buttons!) expect(parseCardKey(b.key)).toMatchObject({ family: "q", taskId: "t1", ref: "rq1" });
    // It lands in the Task's thread, the same one the Duck's own lines go into.
    expect(card.threadUnder).toBe("task:t1");
    expect(s.adapter.posts.indexOf(duckLine)).toBeLessThan(s.adapter.posts.indexOf(card));
  });

  it("the Task owns a Need even when the Duck thread sees it first", async () => {
    const s = setup();
    const requests = [QUESTION, { ...QUESTION, id: "independent", question: "What should I look at next?" }];
    const threads = new DuckThreadMirror({
      sink: s.mirror.sink(),
      store: s.mstore,
      port: {
        watch: () => () => {},
        pondOf: () => POND,
        sessionOf: () => "s1",
        send: async () => {},
        read: () => ({
          pondId: POND,
          sessionId: "s1",
          duckId: "duck-1",
          duckName: "Pip",
          colourSeed: null,
          nonces: new Map(),
          threadPostId: null,
          items: requests.map((request) => ({
            id: request.id,
            kind: "ask",
            at: new Date().toISOString(),
            author: { kind: "duck", name: "Pip" },
            ask: {
              requestId: request.id,
              kind: "question",
              question: request.question,
              format: "choices",
              options: [],
              open: true,
            },
          })),
        }),
      },
    });
    threads.sync("s1");
    s.changed();
    await s.mirror.idle();
    expect(s.adapter.posts.filter((p) => p.buttons && p.text.includes(QUESTION.question))).toEqual([
      expect.objectContaining({ sender: { kind: "room", name: "Squeak" }, threadUnder: "task:t1" }),
    ]);
    expect(
      s.adapter.posts.some((p) => p.threadUnder?.startsWith("dt-root:") && p.text.includes(QUESTION.question)),
    ).toBe(false);
    expect(s.adapter.posts.find((p) => p.text.includes(requests[1]!.question))?.threadUnder).toBe(
      "dt-root:duck-1:owner",
    );
  });

  it("an option tap answers the request through RoomTasks as the tapper, once, even when the record arrives twice", async () => {
    const s = setup();
    s.changed();
    await s.mirror.idle();
    const first = s.tap("o1", OWNER);
    expect(await s.taps.handle(first)).toEqual({ status: "acted", reply: "Answered by Sibhi" });
    expect(await s.taps.handle(first)).toEqual({ status: "duplicate" });
    await s.mirror.idle();
    expect(s.t.calls).toHaveLength(1);
    expect(s.t.calls[0]!.body).toEqual({ action: "answer", requestId: "rq1", choice: "dev" });
    expect(s.t.calls[0]!.actor).toEqual({ id: "owner", name: "Sibhi", kind: "owner" });
    // Squeak says it under the card.
    expect(s.adapter.posts.at(-1)!.text).toBe("Answered by Sibhi");
    expect(s.adapter.posts.at(-1)!.thread).toEqual({ rootExternalId: s.cardMessageId(), chatId: null });
  });

  it("a Member's tap answers as that Member", async () => {
    const s = setup();
    s.changed();
    await s.mirror.idle();
    expect(await s.taps.handle(s.tap("o0", RAVI))).toEqual({ status: "acted", reply: "Answered by Ravi" });
    expect(s.t.calls[0]!.actor).toEqual({ id: "m-ravi", name: "Ravi", kind: "person" });
  });

  it("typed Reply resolves the question by the Cliq card for a real Task id", async () => {
    const s = setup(QUESTION, "task:1cfa1846-7306-4bd5-a85c-fa3ec64cda32");
    s.changed();
    await s.mirror.idle();
    const running = { taps: s.taps, cardOf: (id: string) => s.mstore.cardOfMessage("cliq", id) };
    const answer = await handleMirrorTap(running, {
      kind: "card-reply",
      recordId: "form1",
      messageId: s.cardMessageId(),
      text: "  use the release branch  ",
      orgId: "org",
      userId: OWNER_ZUID,
      name: "Sibhi",
    });
    expect(answer).toEqual({ ok: true, status: "acted" });
    expect(s.t.row.asked).toMatchObject({
      requestId: "rq1",
      answered: { kind: "answer", choice: "use the release branch" },
    });
  });

  it("a reply form on a message that is no Room card is not taken", async () => {
    const s = setup();
    s.changed();
    await s.mirror.idle();
    const running = { taps: s.taps, cardOf: (id: string) => s.mstore.cardOfMessage("cliq", id) };
    const answer = await handleMirrorTap(running, {
      kind: "card-reply",
      recordId: "form2",
      messageId: "999",
      text: "hello",
      orgId: "org",
      userId: OWNER_ZUID,
    });
    expect(answer).toEqual({ ok: false, reason: "not-a-card" });
    expect(s.t.calls).toHaveLength(0);
  });

  it("a tap after the question was answered elsewhere says it changed and answers nothing", async () => {
    const s = setup();
    s.changed();
    await s.mirror.idle();
    const stale = s.tap("o0", OWNER);
    s.t.state.open = null; // answered on the Mac
    expect(await s.taps.handle(stale)).toEqual({ status: "refused", reply: CARD_CHANGED });
    expect(s.t.calls).toHaveLength(0);
  });

  it("a tap on the card of an earlier request says it changed once the Duck asks a new one", async () => {
    const s = setup();
    s.changed();
    await s.mirror.idle();
    const stale = s.tap("o0", OWNER);
    s.t.state.open = { ...QUESTION, id: "rq9" };
    expect(await s.taps.handle(stale)).toEqual({ status: "refused", reply: CARD_CHANGED });
    expect(s.t.calls).toHaveLength(0);
  });

  it("a Member refused by RoomTasks gets its words (already answered by someone else)", async () => {
    const s = setup();
    s.changed();
    await s.mirror.idle();
    s.t.row.decisions = [{ kind: "answer", choice: "main", by: { id: "owner", name: "Sibhi" }, at: 5 }];
    s.t.state.refuse = new TaskError("That was already answered.", 409);
    const r = await s.taps.handle(s.tap("o0", RAVI));
    expect(r).toEqual({ status: "refused", reply: "Already answered by Sibhi" });
  });

  it("answered from the Mac: the card is edited to who answered, without buttons", async () => {
    const s = setup();
    s.changed();
    await s.mirror.idle();
    // The Mac answers: the request resolves and the Task stamps who.
    await s.t.tasks.act(
      POND,
      "t1",
      { action: "answer", requestId: "rq1", choice: "main" },
      { id: "m-ravi", name: "Ravi", kind: "person" },
    );
    s.changed();
    await s.mirror.idle();
    expect(s.adapter.edits).toHaveLength(1);
    expect(s.adapter.edits[0]!.id).toBe(s.cardMessageId());
    expect(s.adapter.edits[0]!.msg.text).toBe("Answered by Ravi");
    expect(s.adapter.edits[0]!.msg.buttons).toEqual([]);
    expect(s.adapter.edits[0]!.msg.sender).toEqual({ kind: "room", name: "Squeak" });
    s.changed();
    await s.mirror.idle();
    expect(s.adapter.edits).toHaveLength(1);
  });

  it("a question with more options than the platform shows buttons for keeps Reply and cuts the options", () => {
    const buttons = askButtons({
      taskId: "t1",
      pondId: POND,
      requestId: "rq1",
      kind: "question",
      text: "Pick",
      options: ["a", "b", "c", "d", "e", "f"],
    });
    expect(buttons.map((b) => b.label)).toEqual(["a", "b", "c", "d", "Reply"]);
  });

  it("a Viewer's tap is refused and nothing is answered", async () => {
    const s = setup();
    s.changed();
    await s.mirror.idle();
    const r = await s.taps.handle(s.tap("o0", VEE));
    expect(r.status).toBe("refused");
    expect(s.t.calls).toHaveLength(0);
    expect(s.t.state.open).not.toBeNull();
  });
});

describe("a permission request the Duck makes", () => {
  it("is one Squeak card with Allow and Deny", async () => {
    const s = setup(APPROVAL);
    s.changed();
    await s.mirror.idle();
    const card = cardOf(s);
    expect(card.sender).toEqual({ kind: "room", name: "Squeak" });
    expect(card.text).toBe("**Allow this?**\nRun the migration\n`npm run migrate`");
    expect(card.buttons!.map((b) => b.label)).toEqual(["Allow", "Deny"]);
    expect(parseAskPostId(`ask:t1:rq2`)).toEqual({ taskId: "t1", requestId: "rq2" });
  });

  it("Allow resolves the request as allow", async () => {
    const s = setup(APPROVAL);
    s.changed();
    await s.mirror.idle();
    expect(await s.taps.handle(s.tap("a", OWNER))).toEqual({ status: "acted", reply: "Allowed by Sibhi" });
    expect(s.t.calls).toEqual([
      { body: { action: "allow", requestId: "rq2" }, actor: expect.objectContaining({ id: "owner" }) },
    ]);
  });

  it("Deny resolves the request as deny", async () => {
    const s = setup(APPROVAL);
    s.changed();
    await s.mirror.idle();
    expect(await s.taps.handle(s.tap("d", RAVI))).toEqual({ status: "acted", reply: "Denied by Ravi" });
    expect(s.t.calls[0]!.body).toEqual({ action: "deny", requestId: "rq2" });
    expect(s.t.calls[0]!.actor).toEqual({ id: "m-ravi", name: "Ravi", kind: "person" });
  });

  it("a Member the Pond does not let decide is refused and nothing resolves", async () => {
    const s = setup(APPROVAL);
    s.changed();
    await s.mirror.idle();
    const r = await s.taps.handle(s.tap("a", VEE));
    expect(r).toEqual({ status: "refused", reply: "The Pond's policy does not let you do that." });
    expect(s.t.calls).toHaveLength(0);
    expect(s.t.state.open).not.toBeNull();
  });

  it("an Allow tap on a question's card, or an option tap on an approval, changes nothing", async () => {
    const s = setup(APPROVAL);
    s.changed();
    await s.mirror.idle();
    expect((await s.taps.handle(s.tap("o0", OWNER))).status).toBe("refused");
    expect(s.t.calls).toHaveLength(0);
  });

  it("once resolved, the card is edited to 'Allowed by X' without buttons", async () => {
    const s = setup(APPROVAL);
    s.changed();
    await s.mirror.idle();
    await s.taps.handle(s.tap("a", RAVI));
    s.changed();
    await s.mirror.idle();
    const last = s.adapter.edits.at(-1)!;
    expect(last.msg.text).toBe("Allowed by Ravi");
    expect(last.msg.buttons).toEqual([]);
    expect(last.id).toBe(s.cardMessageId());
  });

  it("once denied, the card says 'Denied by X'", async () => {
    const s = setup(APPROVAL);
    s.changed();
    await s.mirror.idle();
    await s.taps.handle(s.tap("d", OWNER));
    s.changed();
    await s.mirror.idle();
    expect(s.adapter.edits.at(-1)!.msg.text).toBe("Denied by Sibhi");
  });

  it("a request that ended with nobody stamped is a plain ending, named later when the Task stamps it", async () => {
    const s = setup(APPROVAL);
    s.changed();
    await s.mirror.idle();
    s.t.state.open = null; // resolved in the chat; no stamp yet
    s.changed();
    await s.mirror.idle();
    expect(s.adapter.edits.map((e) => e.msg.text)).toEqual(["Resolved"]);
    expect(s.adapter.edits[0]!.msg.buttons).toEqual([]);
    s.t.row.asked = {
      kind: "approval",
      requestId: "rq2",
      text: "",
      answered: { kind: "allow", choice: "Allow", by: { id: "owner", name: "Sibhi" }, at: 2 },
    };
    s.changed();
    await s.mirror.idle();
    expect(s.adapter.edits.map((e) => e.msg.text)).toEqual(["Resolved", "Allowed by Sibhi"]);
  });
});
