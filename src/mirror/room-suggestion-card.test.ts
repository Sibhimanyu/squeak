// The Suggested Task card in a mirrored chat and the one seam its buttons come back through: the card is drawn from the
// daemon's live Suggestion, a new version replaces the old card, and a tap acts through RoomTasks only when it is current.

import { EventEmitter } from "node:events";

import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import { NativeStore, type RoomPostRow } from "../native/store.js";
import type { RoomTask } from "../native/room-task-types.js";
import type { Change } from "../native/work-state/index.js";
import { DEFAULT_POLICY, type PondPolicy } from "../shared/pond-policy.js";
import { MirrorStore } from "./mirror-store.js";
import type { MirrorAdapter, MirrorMessage } from "./mirror-types.js";
import {
  CARD_CHANGED,
  CARD_KEY_MAX,
  encodeCardKey,
  parseCardKey,
  RoomCardTaps,
  type CardTap,
} from "./room-card-taps.js";
import { RoomMirror } from "./room-mirror.js";
import { REPLACED_TEXT, suggestionFamily, suggestionText, type SuggestionFacts } from "./suggestion-card.js";
import { suggestionPort, type SuggestionTasks } from "./suggestion-port.js";
import { taskActionsOf } from "../native/task-actions.js";
import { suggestionCardOf } from "../native/task-suggestion-card.js";

class FakeAdapter implements MirrorAdapter {
  readonly platform = "cliq";
  capabilities = { edit: true, customSender: true, threads: true };
  posts: MirrorMessage[] = [];
  edits: { id: string; msg: MirrorMessage }[] = [];
  n = 0;
  async post(_t: string, msg: MirrorMessage) {
    this.posts.push(msg);
    return `ext${++this.n}`;
  }
  async edit(_t: string, id: string, msg: MirrorMessage) {
    this.edits.push({ id, msg });
    return true;
  }
}

const POND = "pond-1";
const OWNER_ZUID = "z-owner";
const MEMBER_ZUID = "z-member";
const STRANGER_ZUID = "z-stranger";

const facts = (version: number, over: Partial<SuggestionFacts> = {}): SuggestionFacts => ({
  taskId: "task:t1",
  pondId: POND,
  version,
  title: "Fix the footer cutoff",
  carries: {
    count: 3,
    from: [
      { name: "Sibhi", kind: "owner" as const },
      { name: "Ravi", kind: "person" as const },
    ],
  },
  goesTo: "Pixel",
  actions: [],
  ...over,
});

/** A RoomTasks that holds one proposed Task and takes it up the way the real one does (take-up drops `proposed`). */
function fakeTasks() {
  const calls: string[] = [];
  const row = {
    id: "task:t1",
    messageId: "p1",
    text: "Fix the footer cutoff",
    title: "Fix the footer cutoff",
    state: "waiting",
    proposed: true,
    suggestionVersion: 1,
    discussion: [],
    carries: {
      count: 3,
      from: [
        { name: "Sibhi", kind: "owner" as const },
        { name: "Ravi", kind: "person" as const },
      ],
    },
    suggestion: { name: "Pixel", title: "Pixel", sessionId: "s1", reason: "", pitch: "", state: "idle" },
  } as unknown as RoomTask;
  const tasks: SuggestionTasks = {
    item: (task) => {
      const suggestionCard = suggestionCardOf(task);
      return { ...(suggestionCard ? { suggestionCard } : {}), actions: taskActionsOf(task, task.state) };
    },
    get: (id) => (id === "task:t1" ? { task: row, projectId: POND } : null),
    act: async (_p, _id, body) => {
      calls.push(`act:${String(body.action)}`);
      if (body.action === "drop") row.state = "dropped";
      else {
        delete row.proposed;
        row.state = "working";
      }
      return row;
    },
    fromMessage: (_p, _m, _parent, origin) => {
      calls.push(`from:${origin?.memberId ?? "-"}:${origin?.canStart ? "start" : "gated"}`);
      delete row.proposed;
      if (origin && !origin.canStart) row.approval = { by: origin.memberId, name: origin.name };
      return row;
    },
  };
  return { tasks, row, calls };
}

type SuggestionProjection = ReturnType<SuggestionTasks["item"]>;

function setup(
  o: { policy?: PondPolicy; threadsOn?: boolean; project?: (item: SuggestionProjection) => SuggestionProjection } = {},
) {
  const store = new NativeStore(":memory:");
  const mstore = new MirrorStore(new Database(":memory:"));
  const adapter = new FakeAdapter();
  const t = fakeTasks();
  if (o.project) {
    const { project } = o;
    const item = t.tasks.item;
    t.tasks.item = (task) => project(item(task));
  }
  const port = suggestionPort(t.tasks, { ownerName: () => "Sibhi" });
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
          : null,
    policyOf: () => o.policy ?? DEFAULT_POLICY,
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
      card: () => null,
      suggestion: (id) => port.live(id),
      suggestionOutcome: (id) => port.outcome(id),
    },
    ...(o.threadsOn === undefined ? {} : { threadsOn: () => o.threadsOn as boolean }),
    sleep: async () => {},
  });
  mirror.start();
  mstore.setBinding({ pondId: POND, platform: "cliq", target: "chan", enabled: true });
  const taps = new RoomCardTaps({
    families: { s: suggestionFamily(port) },
    accounts,
    members,
    ownerName: () => "Sibhi",
    bound: (pond, platform) => mstore.getBinding(pond, platform)?.enabled === true,
    say: (to) => mirror.say(to),
  });
  const changed = () => {
    for (const fn of listeners) fn({ kind: "task", pond: POND, id: "task:t1", version: 1 });
  };
  /** The Suggestion moves: the Task's fields change and WorkState tells the mirror. */
  const revise = (version: number, over: Partial<RoomTask> = {}) => {
    Object.assign(t.row, { suggestionVersion: version, ...over });
    changed();
  };
  let n = 0;
  const tap = (
    action: "g" | "n" | "d",
    who: { userId: string; accountId?: string; name?: string },
    over: Partial<CardTap> = {},
  ): CardTap => ({
    platform: "cliq",
    recordId: `rec${++n}`,
    key: encodeCardKey({ family: "s", action, taskId: "task:t1", ref: "1" }),
    messageId: "ext1",
    user: { orgId: "org", ...who },
    ...over,
  });
  return { adapter, mirror, mstore, taps, t, changed, revise, tap, port };
}

const OWNER = { userId: OWNER_ZUID, name: "Sibhi" };
const RAVI = { userId: MEMBER_ZUID, accountId: "acct-ravi", name: "Ravi" };

describe("the Suggested Task card", () => {
  it("one live Suggestion is one Squeak card with the three lines and the three buttons", async () => {
    const s = setup();
    s.changed();
    s.changed(); // the same Suggestion again is not a second card
    await s.mirror.idle();
    expect(s.adapter.posts).toHaveLength(1);
    const card = s.adapter.posts[0]!;
    expect(card.sender).toEqual({ kind: "room", name: "Squeak" });
    expect(card.text.split("\n")).toEqual([
      "**Fix the footer cutoff**",
      "Carries 3 messages from Sibhi and Ravi",
      "Goes to: Pixel",
    ]);
    expect(card.buttons?.map((b) => b.label)).toEqual(["Go", "New Duck", "Drop"]);
    for (const b of card.buttons ?? []) {
      expect(b.key.length).toBeLessThanOrEqual(CARD_KEY_MAX);
      expect(parseCardKey(b.key)).toMatchObject({ family: "s", taskId: "task:t1", ref: "1" });
    }
  });

  it("draws only the daemon's projection: its words and its buttons, nothing derived by the mirror", async () => {
    const s = setup({
      project: (item) => ({
        suggestionCard: { ...item.suggestionCard!, title: "Words from the projection", goesTo: "Projected Duck" },
        actions: [
          { id: "go", label: "Hand to Duck", order: 10, who: "owner" },
          { id: "drop", label: "Dismiss suggestion", order: 100, who: "anyone" },
        ],
      }),
    });
    s.changed();
    await s.mirror.idle();
    const card = s.adapter.posts[0]!;
    expect(card.text.split("\n")[0]).toBe("**Words from the projection**");
    expect(card.text).toContain("Goes to: Projected Duck");
    expect(card.buttons?.map((b) => b.label)).toEqual(["Hand to Duck", "Dismiss suggestion"]);
    // A button the projection does not offer does nothing, even if its key is sent.
    expect(await s.taps.handle(s.tap("n", OWNER))).toMatchObject({ status: "refused", reply: CARD_CHANGED });
    expect(s.t.calls).toEqual([]);
  });

  it("offers New Duck only when the projection says Go names a Duck", async () => {
    const s = setup();
    s.t.row.suggestion = undefined as never;
    s.changed();
    await s.mirror.idle();
    expect(s.adapter.posts[0]!.buttons?.map((b) => b.label)).toEqual(["Go", "Drop"]);
  });

  it("says a new Duck when no Duck is picked, and one message in the singular", () => {
    expect(
      suggestionText(
        facts(1, { goesTo: null, carries: { count: 1, from: [{ name: "Ravi", kind: "person" as const }] } }),
      ),
    ).toBe("**Fix the footer cutoff**\nCarries 1 message from Ravi\nGoes to: a new Duck");
  });

  it("a version bump posts a new card and edits the old Squeak card to Replaced, without buttons", async () => {
    const s = setup();
    s.changed();
    await s.mirror.idle();
    s.revise(2, { title: "Fix the footer and the header" });
    await s.mirror.idle();
    expect(s.adapter.posts).toHaveLength(2);
    expect(s.adapter.posts[1]!.text).toContain("Fix the footer and the header");
    expect(parseCardKey(s.adapter.posts[1]!.buttons![0]!.key)?.ref).toBe("2");
    expect(s.adapter.edits).toHaveLength(1);
    expect(s.adapter.edits[0]!.id).toBe("ext1");
    expect(s.adapter.edits[0]!.msg.text).toBe(REPLACED_TEXT);
    expect(s.adapter.edits[0]!.msg.buttons).toEqual([]);
    expect(s.adapter.edits[0]!.msg.sender).toEqual({ kind: "room", name: "Squeak" });
  });

  it("the same version whose Goes to was picked later is an edit in place, not a second card", async () => {
    const s = setup();
    s.t.row.suggestion = undefined as never;
    s.changed();
    await s.mirror.idle();
    expect(s.adapter.posts[0]!.text).toContain("Goes to: a new Duck");
    s.t.row.suggestion = { name: "Pixel", title: "Pixel", sessionId: "s1", reason: "", pitch: "", state: "idle" };
    s.changed();
    await s.mirror.idle();
    expect(s.adapter.posts).toHaveLength(1);
    expect(s.adapter.edits.map((e) => e.msg.text.split("\n")[2])).toEqual(["Goes to: Pixel"]);
  });

  it("a Suggestion taken up on the Mac edits its card to who started it, without buttons", async () => {
    const s = setup();
    s.changed();
    await s.mirror.idle();
    // The Mac's Go: the Task is taken up (no longer proposed) and WorkState tells the mirror.
    delete s.t.row.proposed;
    s.t.row.state = "working";
    s.changed();
    s.changed(); // the same ending again is not a second edit
    await s.mirror.idle();
    expect(s.adapter.posts).toHaveLength(1);
    expect(s.adapter.edits).toHaveLength(1);
    expect(s.adapter.edits[0]!.id).toBe("ext1");
    expect(s.adapter.edits[0]!.msg.text).toBe("**Fix the footer cutoff**\nStarted by Sibhi");
    expect(s.adapter.edits[0]!.msg.buttons).toEqual([]);
    expect(s.adapter.edits[0]!.msg.sender).toEqual({ kind: "room", name: "Squeak" });
  });

  it("a Suggestion taken up from Cliq names the person who tapped, not the owner", async () => {
    const s = setup();
    s.changed();
    await s.mirror.idle();
    await s.taps.handle(s.tap("g", RAVI));
    s.changed();
    await s.mirror.idle();
    expect(s.adapter.edits.at(-1)!.msg.text).toBe("**Fix the footer cutoff**\nStarted by Ravi");
  });

  it("a Suggestion dropped on the Mac edits its card to Dropped, without buttons", async () => {
    const s = setup();
    s.changed();
    await s.mirror.idle();
    s.t.row.state = "dropped";
    s.changed();
    await s.mirror.idle();
    expect(s.adapter.edits).toHaveLength(1);
    expect(s.adapter.edits[0]!.msg.text).toBe("**Fix the footer cutoff**\nDropped");
    expect(s.adapter.edits[0]!.msg.buttons).toEqual([]);
  });

  it("a Suggestion covered by another Task edits its card to Covered by that Task's title", async () => {
    const s = setup();
    s.changed();
    await s.mirror.idle();
    s.t.row.state = "dropped";
    s.t.row.coveredBy = { taskId: "t2", title: "Rework the footer" };
    s.changed();
    await s.mirror.idle();
    expect(s.adapter.edits[0]!.msg.text).toBe("**Fix the footer cutoff**\nCovered by Rework the footer");
    expect(s.adapter.edits[0]!.msg.buttons).toEqual([]);
  });

  it("a Task that never had a Suggested card posts nothing when it moves on", async () => {
    const s = setup();
    delete s.t.row.proposed;
    s.t.row.state = "working";
    s.changed();
    await s.mirror.idle();
    expect(s.adapter.posts).toHaveLength(0);
    expect(s.adapter.edits).toHaveLength(0);
  });

  it("a Task that is no longer a Suggestion has no card", async () => {
    const s = setup();
    delete s.t.row.proposed;
    s.changed();
    await s.mirror.idle();
    expect(s.adapter.posts).toHaveLength(0);
    expect(s.port.live("task:t1")).toBeNull();
  });
});

describe("a tap on the Suggested card", () => {
  async function withCard(o: Parameters<typeof setup>[0] = {}) {
    const s = setup(o);
    s.changed();
    await s.mirror.idle();
    return s;
  }

  it("Go by the owner takes the Suggestion up through RoomTasks and Squeak answers in the card's thread", async () => {
    const s = await withCard();
    const r = await s.taps.handle(s.tap("g", OWNER));
    await s.mirror.idle();
    expect(r).toEqual({ status: "acted", reply: "Started by Sibhi" });
    expect(s.t.calls).toEqual(["act:go"]);
    const reply = s.adapter.posts.at(-1)!;
    expect(reply.text).toBe("Started by Sibhi");
    expect(reply.sender).toEqual({ kind: "room", name: "Squeak" });
    expect(reply.thread).toEqual({ rootExternalId: "ext1", chatId: null });
  });

  it("Go with no Duck picked starts a new one, as the Mac's Start button does", async () => {
    const s = await withCard();
    s.t.row.suggestion = undefined as never;
    await s.taps.handle(s.tap("g", OWNER));
    expect(s.t.calls).toEqual(["act:new"]);
  });

  it("New Duck and Drop do what the Mac's buttons do, and say who", async () => {
    const a = await withCard();
    expect(await a.taps.handle(a.tap("n", OWNER))).toEqual({ status: "acted", reply: "Started by Sibhi" });
    expect(a.t.calls).toEqual(["act:new"]);
    const b = await withCard();
    expect(await b.taps.handle(b.tap("d", OWNER))).toEqual({ status: "acted", reply: "Dropped by Sibhi" });
    expect(b.t.calls).toEqual(["act:drop"]);
    expect(b.t.row.state).toBe("dropped");
  });

  it("a linked Member goes through the take-up as that Member (their origin, start from the Pond policy)", async () => {
    const s = await withCard();
    const r = await s.taps.handle(s.tap("g", RAVI));
    expect(r).toEqual({ status: "acted", reply: "Started by Ravi" });
    expect(s.t.calls).toEqual(["from:m-ravi:start"]);
  });

  it("a Member without the start permission is gated and the reply says it is waiting for the owner", async () => {
    // The Pond's policy decides `canStart` for the tapper; the family reports what RoomTasks did with it.
    const t = fakeTasks();
    const family = suggestionFamily(suggestionPort(t.tasks));
    const reply = await family.handle({
      pondId: POND,
      taskId: "task:t1",
      action: "g",
      ref: "1",
      who: { kind: "member", accountId: "a", memberId: "m-ravi", name: "Ravi", canMakeTask: true, canStart: false },
    });
    expect(reply).toEqual({ acted: true, reply: "Asked the Pond's owner to approve" });
    expect(t.calls).toEqual(["from:m-ravi:gated"]);
    expect(t.row.approval).toEqual({ by: "m-ravi", name: "Ravi" });
  });

  it("a tap on an old version, or on a Suggestion already taken up, changes nothing and says to use the newer card", async () => {
    const s = await withCard();
    s.revise(2);
    await s.mirror.idle();
    const old = await s.taps.handle(s.tap("g", OWNER)); // its key still says version 1
    await s.mirror.idle();
    expect(old).toEqual({ status: "refused", reply: "This changed; use the newer card." });
    expect(s.t.calls).toEqual([]);
    expect(s.adapter.posts.at(-1)!.text).toBe("This changed; use the newer card.");

    // Taken up on the Mac meanwhile: the live card's own tap is outdated too.
    delete s.t.row.proposed;
    const gone = await s.taps.handle(
      s.tap("g", OWNER, { key: encodeCardKey({ family: "s", action: "g", taskId: "task:t1", ref: "2" }) }),
    );
    expect(gone.status).toBe("refused");
    expect(s.t.calls).toEqual([]);
  });

  it("someone not linked to a Squeak account is refused and nothing happens", async () => {
    const s = await withCard();
    const r = await s.taps.handle(s.tap("g", { userId: STRANGER_ZUID }));
    await s.mirror.idle();
    expect(r).toEqual({ status: "refused", reply: "Connect Squeak first." });
    expect(s.t.calls).toEqual([]);
    expect(s.adapter.posts.at(-1)!.text).toBe("Connect Squeak first.");
  });

  it("a linked account that is not a Member of this Pond is refused", async () => {
    const s = await withCard();
    const r = await s.taps.handle(s.tap("g", { userId: "z-x", accountId: "acct-nobody" }));
    expect(r.status).toBe("refused");
    expect(s.t.calls).toEqual([]);
  });

  it("the same record delivered twice acts once, and two taps racing take the Suggestion up once", async () => {
    const s = await withCard();
    const first = s.tap("g", OWNER);
    const [a, b, dup] = await Promise.all([
      s.taps.handle(first),
      s.taps.handle(s.tap("n", OWNER)),
      s.taps.handle(first),
    ]);
    await s.mirror.idle();
    expect(dup).toEqual({ status: "duplicate" });
    expect(a.status).toBe("acted");
    expect(b.status).toBe("refused");
    expect(s.t.calls).toEqual(["act:go"]);
    expect(s.adapter.posts.filter((p) => p.text === "Started by Sibhi")).toHaveLength(1);
  });

  it("a tap older than a week is answered as changed; a day-old one still acts", async () => {
    const s = await withCard();
    const now = Date.now();
    const stale = await s.taps.handle(s.tap("g", OWNER, { sentAt: now - 8 * 24 * 3_600_000 }));
    expect(stale.status).toBe("refused");
    const day = await s.taps.handle(s.tap("g", OWNER, { sentAt: now - 24 * 3_600_000 }));
    expect(day.status).toBe("acted");
  });

  it("threads off: the reply is a channel line quoting the card's title", async () => {
    const s = await withCard({ threadsOn: false });
    await s.taps.handle(s.tap("d", OWNER));
    await s.mirror.idle();
    const reply = s.adapter.posts.at(-1)!;
    expect(reply.thread).toBeUndefined();
    expect(reply.text).toBe("> Fix the footer cutoff\nDropped by Sibhi");
  });

  it("ignores keys that are not a Room card's, and a Pond that is not mirrored", async () => {
    const s = await withCard();
    expect((await s.taps.handle(s.tap("g", OWNER, { key: "pick:A" }))).status).toBe("ignored");
    s.mstore.removeBinding(POND, "cliq");
    expect((await s.taps.handle(s.tap("g", OWNER))).status).toBe("ignored");
    expect(s.t.calls).toEqual([]);
  });
});

describe("card keys", () => {
  it("round-trip and refuse what would not fit or parse", () => {
    const key = encodeCardKey({ family: "s", action: "g", taskId: "3f9c1c6e-1b7a-4d5e-8c2a-9f0e1d2c3b4a", ref: "12" });
    expect(key.length).toBeLessThanOrEqual(CARD_KEY_MAX);
    expect(parseCardKey(key)).toEqual({
      family: "s",
      action: "g",
      taskId: "3f9c1c6e-1b7a-4d5e-8c2a-9f0e1d2c3b4a",
      ref: "12",
    });
    // A real Task id carries a colon (`task:<uuid>`), and so may an ask's request id: both round-trip (2.54.0 dropped
    // every Suggested card because the key refused them).
    const real = { family: "q", action: "r", taskId: "task:3f9c1c6e-1b7a-4d5e-8c2a-9f0e1d2c3b4a", ref: "req:7%1" };
    const realKey = encodeCardKey(real);
    expect(realKey.length).toBeLessThanOrEqual(CARD_KEY_MAX);
    expect(realKey.split(":")).toHaveLength(5);
    expect(parseCardKey(realKey)).toEqual(real);
    expect(() => encodeCardKey({ family: "s", action: "g", taskId: "", ref: "1" })).toThrow();
    expect(() => encodeCardKey({ family: "s:x", action: "g", taskId: "t", ref: "1" })).toThrow();
    expect(parseCardKey("rc:s:g:t1")).toBeNull();
    expect(parseCardKey("room:approve:3")).toBeNull();
  });
});
