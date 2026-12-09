// Exercise the projected Task controls through the mirror and the Cliq tap entry point.

import { EventEmitter } from "node:events";

import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import { handleMirrorTap } from "../cliq/cliq-mirror.js";
import { NativeStore, type RoomPostRow } from "../native/store.js";
import type { TaskActor } from "../native/room-task-decide.js";
import { taskActionsOf, type TaskAction, type TaskActionId } from "../native/task-actions.js";
import { TaskError, type RoomTask } from "../native/room-task-types.js";
import type { WorkCard } from "../native/room-work-card.js";
import type { Change } from "../native/work-state/index.js";
import { DEFAULT_POLICY } from "../shared/pond-policy.js";
import { MirrorStore } from "./mirror-store.js";
import type { MirrorAdapter, MirrorMessage } from "./mirror-types.js";
import { CARD_CHANGED, encodeCardKey, parseCardKey, RoomCardTaps, type CardTap } from "./room-card-taps.js";
import { RoomMirror } from "./room-mirror.js";
import { controlFamily } from "./task-control-card.js";
import { controlsPort } from "./task-control-port.js";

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
const OWNER = { userId: OWNER_ZUID, name: "Sibhi" };
const RAVI = { userId: "z-ravi", accountId: "acct-ravi", name: "Ravi" };
const VEE = { userId: "z-vee", accountId: "acct-vee", name: "Vee" };

type Moment = NonNullable<WorkCard["moment"]> | null;
const RESULT: Moment = {
  kind: "result",
  pr: { number: 214, url: "https://example.test/pull/214", state: "open" },
};
const FAILURE: Moment = { kind: "failure", title: "Publishing the appcast", detail: "exit 1" };

/** A RoomTasks with one Task whose work card carries `moment`; its card version bumps with every change, as the real one's. */
function fakeTasks(moment: Moment, actions?: TaskAction[]) {
  const calls: Array<{
    projectId: string;
    taskId: string;
    body: Record<string, unknown>;
    actor: TaskActor | undefined;
  }> = [];
  const state = { moment, version: 3, refuse: null as TaskError | null, decisions: [] as WorkCard["decisions"] };
  const row = { id: "t1", title: "Fix the footer cutoff", state: "done" } as unknown as RoomTask;
  const card = (): WorkCard =>
    ({
      id: "t1",
      postId: "p1",
      title: row.title,
      duck: { duckId: "duck-1", name: "Pip", sessionId: "s1", colourSeed: "seed-pip" },
      status: "done",
      version: state.version,
      decisions: state.decisions,
      actions: actions ?? taskActionsOf(row, row.state, state.moment),
      ...(state.moment ? { moment: state.moment } : {}),
    }) as unknown as WorkCard;
  const tasks = {
    get: (id: string) =>
      id === "t1" || id === state.moment?.taskId ? { task: { ...row, id }, projectId: POND } : null,
    cardOf: (id: string) => (id === "t1" ? card() : undefined),
    act: async (projectId: string, taskId: string, body: Record<string, unknown>, actor?: TaskActor) => {
      calls.push({ projectId, taskId, body, actor });
      if (state.refuse) throw state.refuse;
      // What the real one does: stamps the decision, so the card has no controls any more.
      state.decisions = [
        ...state.decisions,
        { kind: body.action, choice: "", by: { id: actor?.id ?? "owner", name: actor?.name ?? "?" }, at: 1 },
      ] as WorkCard["decisions"];
      state.moment = body.action === "retry" ? null : state.moment;
      if (body.action === "ship" && state.moment?.kind === "result") {
        state.moment = { ...state.moment, shipped: state.decisions.at(-1)! };
      }
      state.version += 1;
      return row;
    },
  };
  return { tasks, calls, state, card };
}

function setup(moment: Moment = RESULT, actions?: TaskAction[]) {
  const store = new NativeStore(":memory:");
  const mstore = new MirrorStore(new Database(":memory:"));
  const adapter = new FakeAdapter();
  const t = fakeTasks(moment, actions);
  const ledger = new Set<string>();
  const port = controlsPort(
    t.tasks,
    { has: (s, k) => ledger.has(`${s}|${k}`), put: (s, k) => void ledger.add(`${s}|${k}`) },
    { ownerName: () => "Sibhi" },
  );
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
  const accounts = { accountOf: (_p: string, _org: string, user: string) => (user === OWNER_ZUID ? "owner" : null) };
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
      controls: (id) => port.view(id),
    },
    sleep: async () => {},
  });
  mirror.start();
  mstore.setBinding({ pondId: POND, platform: "cliq", target: "chan", enabled: true });
  const taps = new RoomCardTaps({
    families: { t: controlFamily(port) },
    accounts,
    members,
    ownerName: () => "Sibhi",
    bound: (pond, platform) => mstore.getBinding(pond, platform)?.enabled === true,
    say: (to) => mirror.say(to),
  });
  const changed = () => {
    for (const fn of listeners) fn({ kind: "task", pond: POND, id: "t1", version: t.state.version });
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
      key: encodeCardKey({ family: "t", action, taskId: "t1", ref: ref ?? String(t.state.version) }),
      messageId: "101",
      user: { orgId: "org", ...who },
      ...rest,
    };
  };
  const cardId = (): string => String(101 + adapter.posts.findIndex((p) => p.postId.startsWith("ctl:")));
  const cards = () => adapter.posts.filter((p) => p.postId.startsWith("ctl:"));
  return { adapter, mirror, mstore, taps, t, changed, tap, cards, cardId, ledger };
}

describe("the Task controls card", () => {
  it("a result with an open pull request gets Ship it and Ask for changes, in the Mac's order", async () => {
    const s = setup(RESULT);
    s.changed();
    s.changed(); // the same version again is not a second card
    await s.mirror.idle();
    expect(s.cards()).toHaveLength(1);
    const card = s.cards()[0]!;
    expect(card.sender).toEqual({ kind: "room", name: "Squeak" });
    expect(card.threadUnder).toBe("task:t1");
    expect(card.text).toBe("**Fix the footer cutoff**\nPR #214 is ready");
    expect(card.buttons!.map((b) => b.label)).toEqual(["Ship it", "Ask for changes"]);
    expect(parseCardKey(card.buttons![0]!.key)).toMatchObject({ family: "t", taskId: "t1", ref: "3" });
    // Ask for changes opens the Cliq reply form (the Reply button's key), and never acts by itself.
    expect(card.buttons![1]!.key.startsWith("rc:q:r:")).toBe(true);
  });

  it("a failure gets Retry; a Task whose card offers nothing gets no card", async () => {
    const failed = setup(FAILURE);
    failed.changed();
    await failed.mirror.idle();
    expect(failed.cards()[0]!.buttons!.map((b) => b.label)).toEqual(["Retry"]);

    const plain = setup(RESULT, []);
    plain.changed();
    const shipped = setup({
      ...RESULT!,
      shipped: { kind: "ship", choice: "", by: { id: "owner", name: "Sibhi" }, at: 1 },
    } as Moment);
    shipped.changed();
    const merged = setup({ kind: "result", pr: { number: 9, url: "u", state: "merged" } });
    merged.changed();
    await Promise.all([plain.mirror.idle(), shipped.mirror.idle(), merged.mirror.idle()]);
    expect(plain.cards()).toHaveLength(0);
    expect(shipped.cards()).toHaveLength(0);
    expect(merged.cards()).toHaveLength(0);
  });

  it("a paused Task draws exactly its projected controls, in order and with their labels", async () => {
    const s = setup(null, [
      { id: "go", label: "Start", order: 10, who: "owner" },
      { id: "new-duck", label: "Assign", order: 20, who: "owner" },
      { id: "resume", label: "Resume this Task", order: 50, who: "anyone" },
      { id: "drop", label: "Drop this Task", order: 100, who: "anyone" },
    ]);
    s.changed();
    await s.mirror.idle();
    expect(s.cards()[0]!.buttons).toEqual([
      { label: "Resume this Task", key: "rc:t:r:t1:3" },
      { label: "Drop this Task", key: "rc:t:d:t1:3" },
    ]);
  });

  it("a split parent's Retry uses the failure's sub-Task while Drop uses the parent", async () => {
    const moment = { ...FAILURE, taskId: "sub9" };
    const s = setup(moment, [
      { id: "retry", label: "Retry", order: 90, who: "anyone" },
      { id: "drop", label: "Drop", order: 100, who: "anyone" },
    ]);
    s.changed();
    await s.mirror.idle();
    expect((await s.taps.handle(s.tap("d", OWNER))).status).toBe("acted");
    expect((await s.taps.handle(s.tap("y", OWNER))).status).toBe("acted");
    expect(s.t.calls.map(({ taskId }) => taskId)).toEqual(["t1", "sub9"]);
  });

  it.each<{ id: TaskActionId; letter: string; who: TaskAction["who"] }>([
    { id: "pause", letter: "p", who: "anyone" },
    { id: "resume", letter: "r", who: "anyone" },
    { id: "continue", letter: "c", who: "anyone" },
    { id: "approve-plan", letter: "a", who: "owner" },
    { id: "drop", letter: "d", who: "anyone" },
  ])("$id reaches RoomTasks with the Mac's body and a redelivery acts once", async ({ id, letter, who }) => {
    const s = setup(null, [{ id, label: id, order: 10, who }]);
    s.changed();
    await s.mirror.idle();
    const running = { taps: s.taps, cardOf: (id: string) => s.mstore.cardOfMessage("cliq", id) };
    const tapper = who === "owner" ? OWNER : RAVI;
    const record = {
      kind: "tap",
      key: s.cards()[0]!.buttons![0]!.key,
      recordId: "same-record",
      messageId: s.cardId(),
      orgId: "org",
      ...tapper,
    };
    expect(record.key).toBe(`rc:t:${letter}:t1:3`);
    const [first, redelivery] = await Promise.all([handleMirrorTap(running, record), handleMirrorTap(running, record)]);
    expect(first).toEqual({ ok: true, status: "acted" });
    expect(redelivery).toEqual({ ok: false, status: "duplicate" });
    expect(s.t.calls).toEqual([
      {
        projectId: POND,
        taskId: "t1",
        body: { action: id },
        actor:
          who === "owner"
            ? { id: "owner", name: "Sibhi", kind: "owner" }
            : { id: "m-ravi", name: "Ravi", kind: "person" },
      },
    ]);
    expect([...s.ledger]).toEqual([expect.stringMatching(new RegExp(`^task:t1\\|cliq-${id}-v3-[0-9a-z]+$`))]);
  });

  it("Ship it acts through RoomTasks as the Owner, once, even when the record arrives twice", async () => {
    const s = setup(RESULT);
    s.changed();
    await s.mirror.idle();
    const first = s.tap("s", OWNER);
    expect(await s.taps.handle(first)).toEqual({ status: "acted", reply: "Shipped by Sibhi" });
    expect(await s.taps.handle(first)).toEqual({ status: "duplicate" });
    await s.mirror.idle();
    expect(s.t.calls).toEqual([
      { projectId: POND, taskId: "t1", body: { action: "ship" }, actor: { id: "owner", name: "Sibhi", kind: "owner" } },
    ]);
    expect(s.adapter.posts.at(-1)!.text).toBe("Shipped by Sibhi");
  });

  it("the same person's second tap on the same version (a new record) is one act", async () => {
    const s = setup(RESULT);
    s.changed();
    await s.mirror.idle();
    s.t.tasks.act = (
      (orig) =>
      async (...a: Parameters<typeof orig>) => {
        const r = await orig(...a);
        s.t.state.version = 3; // the card did not move on: only the ledger can stop a second act
        s.t.state.moment = RESULT;
        return r;
      }
    )(s.t.tasks.act);
    const a = await s.taps.handle(s.tap("s", OWNER));
    const b = await s.taps.handle(s.tap("s", OWNER));
    expect(a.status).toBe("acted");
    expect(b).toEqual({ status: "refused", reply: "Already done." });
    expect(s.t.calls).toHaveLength(1);
  });

  it("Retry acts as a retry; the Reply form's words are the changes asked for", async () => {
    const failed = setup(FAILURE);
    failed.changed();
    await failed.mirror.idle();
    expect(await failed.taps.handle(failed.tap("y", RAVI))).toEqual({ status: "acted", reply: "Retried by Ravi" });
    expect(failed.t.calls[0]!.body).toEqual({ action: "retry" });
    expect(failed.t.calls[0]!.actor).toEqual({ id: "m-ravi", name: "Ravi", kind: "person" });

    const s = setup(RESULT);
    s.changed();
    await s.mirror.idle();
    const running = { taps: s.taps, cardOf: (id: string) => s.mstore.cardOfMessage("cliq", id) };
    const answer = await handleMirrorTap(running, {
      kind: "card-reply",
      recordId: "form1",
      messageId: s.cardId(),
      text: "  make the footer sticky  ",
      orgId: "org",
      userId: OWNER_ZUID,
      name: "Sibhi",
    });
    expect(answer).toEqual({ ok: true, status: "acted" });
    expect(s.t.calls[0]!.body).toEqual({ action: "changes", text: "make the footer sticky" });
  });

  it("a tap on an old version is refused and acts nothing", async () => {
    const s = setup(null, [{ id: "resume", label: "Resume", order: 50, who: "anyone" }]);
    s.changed();
    await s.mirror.idle();
    const stale = s.tap("r", OWNER, { key: s.cards()[0]!.buttons![0]!.key, messageId: s.cardId() });
    s.t.state.version = 4; // the card moved on and still offers Resume
    expect(await s.taps.handle(stale)).toEqual({ status: "refused", reply: CARD_CHANGED });
    await s.mirror.idle();
    expect(s.adapter.posts.at(-1)).toMatchObject({ text: CARD_CHANGED, thread: { rootExternalId: s.cardId() } });
    expect(s.t.calls).toHaveLength(0);
  });

  it("a new card version posts a new card and the old one is replaced, buttons off", async () => {
    const s = setup(RESULT);
    s.changed();
    await s.mirror.idle();
    s.t.state.version = 4;
    s.changed();
    await s.mirror.idle();
    expect(s.cards().map((c) => c.postId)).toEqual(["ctl:t1:v3", "ctl:t1:v4"]);
    expect(s.adapter.edits.at(-1)!.msg).toMatchObject({ postId: "ctl:t1:v3", text: "Replaced ↓", buttons: [] });
  });

  it("shipped on the Mac: the card ends with who did it, buttons off", async () => {
    const s = setup(RESULT);
    s.changed();
    await s.mirror.idle();
    await s.t.tasks.act(POND, "t1", { action: "ship" }, { id: "owner", name: "Sibhi", kind: "owner" });
    s.changed();
    await s.mirror.idle();
    expect(s.adapter.edits.at(-1)!.msg).toMatchObject({ postId: "ctl:t1:v3", text: "Shipped by Sibhi", buttons: [] });
  });

  it("a Member without the Pond's right is refused with the reason said in the thread, and nothing acts", async () => {
    const s = setup(FAILURE);
    s.changed();
    await s.mirror.idle();
    const r = await s.taps.handle(s.tap("y", VEE));
    expect(r).toEqual({ status: "refused", reply: "The Pond's policy does not let you do that." });
    await s.mirror.idle();
    expect(s.adapter.posts.at(-1)!.text).toBe("The Pond's policy does not let you do that.");
    expect(s.t.calls).toHaveLength(0);
  });

  it("a Member cannot ship: the Mac offers Ship it to the Owner only", async () => {
    const s = setup(RESULT);
    s.changed();
    await s.mirror.idle();
    expect(await s.taps.handle(s.tap("s", RAVI))).toEqual({
      status: "refused",
      reply: "Only the Pond's owner can ship.",
    });
    expect(s.t.calls).toHaveLength(0);
  });

  it("a Member cannot approve a plan when the projection reserves it for the Owner", async () => {
    const s = setup(null, [{ id: "approve-plan", label: "Approve plan", order: 30, who: "owner" }]);
    s.changed();
    await s.mirror.idle();
    const reply = "Only the Pond's owner can do that.";
    const tap = s.tap("a", RAVI, { key: s.cards()[0]!.buttons![0]!.key, messageId: s.cardId() });
    expect(await s.taps.handle(tap)).toEqual({ status: "refused", reply });
    await s.mirror.idle();
    expect(s.adapter.posts.at(-1)).toMatchObject({ text: reply, thread: { rootExternalId: s.cardId() } });
    expect(s.t.calls).toHaveLength(0);
  });

  it("RoomTasks' own refusal is said in its words", async () => {
    const s = setup(RESULT);
    s.changed();
    await s.mirror.idle();
    s.t.state.refuse = new TaskError("There is no open pull request to ship.", 409);
    expect(await s.taps.handle(s.tap("s", OWNER))).toEqual({
      status: "refused",
      reply: "There is no open pull request to ship",
    });
  });

  it("an action the card does not offer changes nothing (Retry on a result card)", async () => {
    const s = setup(RESULT);
    s.changed();
    await s.mirror.idle();
    expect(await s.taps.handle(s.tap("y", OWNER))).toEqual({ status: "refused", reply: CARD_CHANGED });
    expect(s.t.calls).toHaveLength(0);
  });
});
