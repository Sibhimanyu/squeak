// @vitest-environment jsdom
// The Pond policy (issue #144) in the web: the feed reads it only from the Owner's signed `pond/meta`, `canOf` answers the same as
// the daemon's `decide`, and the screens draw a disabled control with the daemon's refusal sentence as the reason.
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_POLICY, START_FROM_ROOM, TALK_IN_ROOM, type PondPolicy } from "../../src/shared/pond-policy.js";
import { canOf } from "../src/pond/can.js";
import { needsYouOf } from "../src/pond/derive.js";
import { readDuck } from "../src/pond/duck-format.js";
import type { PondData } from "../src/pond/feed.js";
import { createPondFeed } from "../src/pond/feed.js";
import { createRelay } from "../src/relay/client.js";
import { type Booted, bootApp, makePond, newWorld, poll, until, type PondSetup } from "./harness.js";
import { openAt } from "../../src/flotilla/crypto.js";
import { CONFIG, TOKEN } from "./helpers.js";
import type { OwnerMac } from "./owner-mac.js";

let app: Booted | null = null;
let world: ReturnType<typeof newWorld>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  world = newWorld();
});
afterEach(() => {
  app?.unmount();
  app = null;
  vi.useRealTimers();
});

const q = <T extends Element = HTMLElement>(sel: string): T | null => app!.root.querySelector<T>(sel);
const qa = (sel: string): HTMLElement[] => [...app!.root.querySelectorAll<HTMLElement>(sel)];

const meta = (mac: OwnerMac, policy: unknown, as?: OwnerMac["members"][number]) =>
  mac.put(
    "pond",
    "meta",
    { id: "p-green", name: "greenroom", owner: mac.ownerId, ownerKey: mac.ownerKey, created: 1, policy },
    as,
  );
const duck = (mac: OwnerMac) =>
  mac.put("threads", "d1", {
    id: "d1",
    title: "room-tabs",
    starter: mac.ownerId,
    starterName: "Sibhi",
    nest: "mac",
    agent: "claude",
    model: "default",
    state: "idle",
    private: false,
    mode: "shared",
    updatedAt: Date.now() - 400_000,
  });

async function open(role: "owner" | "member" | "viewer", hash: string, fill: (s: PondSetup) => void) {
  const setup = makePond(world.state, { pondId: "p-green", name: "greenroom", role });
  world.state.overviews[TOKEN] = { ponds: [setup.summary], invitations: [] };
  fill(setup);
  app = bootApp(world, { hash });
  await until(() => world.state.ponds["p-green"]!.requests.length > 0, "the device request");
  setup.mac.approveRequests();
  await poll();
  await until(() => !q('[data-state="connecting"]'), "access");
  return setup;
}

describe("the feed reads the policy", () => {
  const feedOf = (setup: PondSetup) => {
    const relay = createRelay(CONFIG.relayBase, world.fetch);
    const feed = createPondFeed({
      relay,
      token: TOKEN,
      pondId: "p-green",
      ownerKey: setup.mac.ownerKey,
      deviceId: "device",
    });
    const keys = { versions: new Map([[1, setup.mac.keys.get(1)!]]), current: 1, token: null };
    return { feed, keys };
  };

  it("exposes the policy from a meta the Owner signed, and the default when there is none", async () => {
    const setup = makePond(world.state, { pondId: "p-green", name: "greenroom", role: "member" });
    const { feed, keys } = feedOf(setup);
    await feed.sync();
    expect((await feed.data(keys)).policy).toEqual(DEFAULT_POLICY);
    meta(setup.mac, { reachDucks: "direct", startDucks: "members", overrides: { m1: { reachDucks: "room" } } });
    await feed.sync();
    expect((await feed.data(keys)).policy).toEqual({
      reachDucks: "direct",
      startDucks: "members",
      overrides: { m1: { reachDucks: "room" } },
    });
    // A newer copy replaces it.
    meta(setup.mac, { reachDucks: "room", startDucks: "members-approval" });
    await feed.sync();
    expect((await feed.data(keys)).policy).toEqual({ reachDucks: "room", startDucks: "members-approval" });
  });

  it("ignores a meta signed by anyone else, or naming another owner", async () => {
    const setup = makePond(world.state, { pondId: "p-green", name: "greenroom", role: "member" });
    const intruder = setup.mac.addMember("Intruder", "member", "u-x");
    const { feed, keys } = feedOf(setup);
    meta(setup.mac, { reachDucks: "room", startDucks: "room" });
    meta(setup.mac, { reachDucks: "direct", startDucks: "members" }, intruder);
    await feed.sync();
    expect((await feed.data(keys)).policy).toEqual(DEFAULT_POLICY);
    // Signed by the Owner but naming a different owner key: not this Pond's meta.
    setup.mac.put("pond", "meta", {
      id: "p-green",
      name: "x",
      owner: "other",
      ownerKey: "other",
      created: 1,
      policy: { reachDucks: "direct", startDucks: "members" },
    });
    await feed.sync();
    expect((await feed.data(keys)).policy).toEqual(DEFAULT_POLICY);
  });
});

describe("canOf", () => {
  const room = DEFAULT_POLICY;
  const direct = { reachDucks: "direct", startDucks: "members-approval" } as const;

  it("a Member under the default talks in the Room, not to a Duck, and cannot start one", () => {
    const can = canOf("member", "m1", room);
    expect(can.postRoom).toBe(true);
    expect(can.makeTask).toBe(true);
    expect(can.waitsForOwner).toEqual({ makeTask: false, startDuck: false });
    expect(can.messageDuck).toBe(TALK_IN_ROOM);
    expect(can.startDuck).toBe(START_FROM_ROOM);
    expect(can.answerQuestion).toBe(true);
    expect(can.stop).toBe("Only the Owner can do that.");
    expect(can.invite).not.toBe(true);
    expect(can.changeRole).not.toBe(true);
  });

  it("a Member's refused start and message are askable; a Viewer's and the Owner-only ones are not", () => {
    expect([...canOf("member", "m1", room).askable].sort()).toEqual(["message-duck", "start-duck"]);
    expect(canOf("viewer", "v1", room).askable.size).toBe(0);
    expect(canOf("owner", "o1", room).askable.size).toBe(0);
    expect(canOf("member", "m1", { reachDucks: "direct", startDucks: "members" }).askable.size).toBe(0);
  });

  it("a Member under direct and members-approval messages Ducks, and their Task or Duck waits", () => {
    const can = canOf("member", "m1", direct);
    expect(can.messageDuck).toBe(true);
    expect(can.startDuck).toBe(true);
    expect(can.waitsForOwner).toEqual({ makeTask: true, startDuck: true });
    expect(canOf("member", "m1", { ...direct, startDucks: "members" }).waitsForOwner.startDuck).toBe(false);
  });

  it("a per-member override applies to that member only", () => {
    const policy = { ...room, overrides: { m1: { reachDucks: "direct" as const } } };
    expect(canOf("member", "m1", policy).messageDuck).toBe(true);
    expect(canOf("member", "m2", policy).messageDuck).toBe(TALK_IN_ROOM);
  });

  it("a Duck the Member started themselves is theirs to message", () => {
    expect(canOf("member", "m1", room, "m1").messageDuck).toBe(true);
  });

  it("a Viewer only reads and the Owner may do everything people-wise", () => {
    const v = canOf("viewer", "v", direct);
    for (const k of ["postRoom", "makeTask", "messageDuck", "startDuck", "answerQuestion"] as const)
      expect(v[k]).not.toBe(true);
    const o = canOf("owner", "o", room);
    for (const k of [
      "postRoom",
      "makeTask",
      "messageDuck",
      "startDuck",
      "answerQuestion",
      "invite",
      "removeMember",
      "changeRole",
      "approveStart",
      "setPolicy",
      "deletePond",
      "stop",
    ] as const)
      expect(o[k]).toBe(true);
    expect(o.waitsForOwner).toEqual({ makeTask: false, startDuck: false });
  });
});

describe("the Duck composer follows the policy", () => {
  const composer = () => q<HTMLTextAreaElement>(".composer textarea");

  it("a Member under the default sees it disabled with the sentence", async () => {
    await open("member", "#/ponds/p-green/ducks/d1", (s) => duck(s.mac));
    expect(composer()!.disabled).toBe(true);
    expect(app!.text(".composer [data-reason]")).toBe(TALK_IN_ROOM);
    expect(q<HTMLButtonElement>(".composer button.primary")!.disabled).toBe(true);
  });

  it("is enabled under direct, and for a Member with an override", async () => {
    await open("member", "#/ponds/p-green/ducks/d1", (s) => {
      duck(s.mac);
      meta(s.mac, { reachDucks: "direct", startDucks: "room" });
    });
    expect(composer()!.disabled).toBe(false);
    expect(q(".composer [data-reason]")).toBeNull();

    app!.unmount();
    world = newWorld();
    await open("member", "#/ponds/p-green/ducks/d1", (s) => {
      duck(s.mac);
      meta(s.mac, { reachDucks: "room", startDucks: "room", overrides: { [s.asha!.id]: { reachDucks: "direct" } } });
    });
    expect(composer()!.disabled).toBe(false);
  });

  it("the Ducks tab disables Start a Duck with the sentence under Room-first, and says the Owner approves under members-approval", async () => {
    await open("member", "#/ponds/p-green/ducks", (s) => duck(s.mac));
    const start = () => qa("button").find((b) => b.textContent === "Start a Duck")!;
    expect((start() as HTMLButtonElement).disabled).toBe(true);
    expect(app!.text(".start .note")).toBe(START_FROM_ROOM);

    app!.unmount();
    world = newWorld();
    await open("member", "#/ponds/p-green/ducks", (s) => {
      duck(s.mac);
      meta(s.mac, { reachDucks: "room", startDucks: "members-approval" });
    });
    expect((start() as HTMLButtonElement).disabled).toBe(false);
    expect(app!.text(".start .note")).toBe("Sibhi approves new Ducks");
    act(() => start().click());
    expect(q(".composer [data-blocked]")).toBeNull();
  });

  it("a Viewer reads only", async () => {
    await open("viewer", "#/ponds/p-green/ducks/d1", (s) => {
      duck(s.mac);
      meta(s.mac, { reachDucks: "direct", startDucks: "members" });
    });
    expect(composer()).toBeNull();
    expect(app!.text("[data-readonly]")).toContain("You can read this Pond.");
  });
});

describe("needsYouOf asks canOf with the real member id", () => {
  const pond = { pondId: "p-green", name: "greenroom", role: "member" as const };
  const data = (policy: PondPolicy): PondData => ({
    head: 1,
    members: [],
    ducks: [
      {
        id: "d1",
        title: "room-tabs",
        starter: "someone-else",
        starterName: "Sibhi",
        agent: "claude",
        state: "waiting",
        private: false,
        waitingFor: "question",
        sealed: false,
        needsYou: null,
        requestId: null,
        updatedAt: 1,
      },
    ],
    events: new Map([["d1", [{ seq: 1, at: 1, type: "question", requestId: "r1", text: "Which tab?", options: [] }]]]),
    posts: [],
    tasks: [],
    asks: [],
    policy,
    earlier: false,
  });
  const override: PondPolicy = { reachDucks: "room", startDucks: "room", overrides: { m1: { reachDucks: "direct" } } };

  // `answer-question` does not depend on `reachDucks` or on who the member is (only a Viewer is refused), so the
  // id cannot change this answer today; the test pins that the real id is accepted and a Viewer still sees none.
  it("includes the Duck question for a Member with a real id (override or not), and none for a Viewer", () => {
    expect(needsYouOf(pond, data(override), "m1").map((i) => i.requestId)).toEqual(["r1"]);
    expect(needsYouOf(pond, data(override), "m2").map((i) => i.requestId)).toEqual(["r1"]);
    expect(needsYouOf({ ...pond, role: "viewer" }, data(override), "m1")).toEqual([]);
  });
});

// 01.9b: the Owner's Mac seals `status.needsYou.reason` into each Duck document (01.9a). The brief's sample used `failed`,
// but looping/stalled/failed are time-dependent and never sealed, so these use `plan` and `approval`.
describe("needsYouOf reads the Duck document's sealed status", () => {
  const pond = { pondId: "p-green", name: "greenroom", role: "member" as const };
  const duck = (status?: unknown): Record<string, unknown> => ({
    id: "d1",
    title: "room-tabs",
    starter: "someone-else",
    starterName: "Sibhi",
    agent: "claude",
    state: "waiting",
    private: false,
    updatedAt: 5,
    ...(status === undefined ? {} : { status }),
  });
  const question: PondData["events"] = new Map([
    ["d1", [{ seq: 1, at: 3, type: "question", requestId: "r1", text: "Which tab?", options: [] }]],
  ]);
  const data = (raw: Record<string, unknown>, events: PondData["events"] = new Map()): PondData => ({
    head: 1,
    members: [],
    ducks: [readDuck(raw)!],
    events,
    posts: [],
    tasks: [],
    asks: [],
    policy: { reachDucks: "room", startDucks: "room", overrides: {} },
    earlier: false,
  });
  const sealed = (reason: string) => duck({ needsYou: { reason } });
  const titles = (role: "owner" | "member" | "viewer", raw: Record<string, unknown>) =>
    needsYouOf({ ...pond, role }, data(raw), "m1").map((i) => i.title);

  it("readDuck keeps a known reason and reads an unknown one as question", () => {
    expect(readDuck(sealed("plan"))!.needsYou).toBe("plan");
    expect(readDuck(sealed("looping"))!.needsYou).toBe("question");
    expect(readDuck(duck({ needsYou: {} }))!.needsYou).toBe("question");
    expect(readDuck(duck({}))!.needsYou).toBeNull();
    expect(readDuck(duck())!.needsYou).toBeNull();
  });

  it("an unknown sealed reason still shows to people who may answer, none for a Viewer", () => {
    expect(titles("member", sealed("newer-reason"))).toEqual(["Waiting for your answer"]);
    expect(titles("viewer", sealed("newer-reason"))).toEqual([]);
  });

  it("a plan is an item for the Owner and a Member, none for a Viewer, in the Mac's words", () => {
    expect(titles("owner", sealed("plan"))).toEqual(["Plan ready for your review"]);
    expect(titles("member", sealed("plan"))).toEqual(["Plan ready for your review"]);
    expect(titles("viewer", sealed("plan"))).toEqual([]);
  });

  it("an approval is an item for the Owner only", () => {
    expect(titles("owner", sealed("approval"))).toEqual(["Waiting for your approval"]);
    expect(titles("member", sealed("approval"))).toEqual([]);
    expect(titles("viewer", sealed("approval"))).toEqual([]);
  });

  it("a question uses the open question's text, else the Mac's words", () => {
    expect(needsYouOf(pond, data(sealed("question"), question), "m1").map((i) => i.title)).toEqual(["Which tab?"]);
    expect(titles("member", sealed("question"))).toEqual(["Waiting for your answer"]);
    expect(titles("viewer", sealed("question"))).toEqual([]);
  });

  it("a sealed status without needsYou means nothing waits", () => {
    expect(titles("owner", duck({}))).toEqual([]);
  });

  it("a document without status falls back to the waiting-state derivation", () => {
    const old = { ...duck(), waitingFor: "question" };
    expect(needsYouOf(pond, data(old, question), "m1").map((i) => i.requestId)).toEqual(["r1"]);
    expect(needsYouOf({ ...pond, role: "viewer" }, data(old, question), "m1")).toEqual([]);
  });
});

// 13.5: access requests on the web. The Owner's browser answers with an act the Owner's Mac applies; a Member's control follows
// the request. Nothing here writes policy.
describe("access requests (13.5)", () => {
  const ask = (
    mac: OwnerMac,
    member: OwnerMac["members"][number],
    key: string,
    at = Date.now() - 60_000,
    id = `a-${key}`,
  ) =>
    mac.put(
      "rposts",
      id,
      {
        v: 1,
        id,
        text: "",
        at,
        key,
        ask: { action: "start-duck", text: "Fix the login page", agent: "claude", model: "default" },
      },
      member,
    );
  const KEY = "ask-key-0001";
  const writtenValues = (setup: PondSetup) =>
    setup.mac.pond.writes.map((w) =>
      openAt<Record<string, unknown>>(
        setup.mac.keys.get(Number(w.doc.box.split(".")[0]))!,
        w.path,
        w.doc.box.slice(w.doc.box.indexOf(".") + 1),
      ),
    );
  const click = (el: HTMLElement | undefined) => act(() => el!.click());
  const button = (label: string) => qa("button").find((b) => b.textContent === label);

  const pond = { pondId: "p-green", name: "greenroom", role: "owner" as const };
  const asks = (state: "open" | "answering" | "allowed" | "declined"): PondData["asks"] => [
    {
      key: KEY,
      memberId: "m-ravi",
      name: "Ravi",
      action: "start-duck",
      text: "Fix the login page",
      threadId: null,
      at: 5,
      state,
      settledAt: null,
    },
  ];
  const dataWith = (list: PondData["asks"]): PondData => ({
    head: 1,
    members: [],
    ducks: [],
    events: new Map(),
    posts: [],
    tasks: [],
    asks: list,
    policy: DEFAULT_POLICY,
    earlier: false,
  });

  it("the Owner's needsYouOf includes a pending access request, and a settled one drops out", () => {
    const [item] = needsYouOf(pond, dataWith(asks("open")), "o1");
    expect(item).toMatchObject({ reason: "access", title: "Ravi asks to start a Duck", requestId: KEY });
    expect(item!.access).toMatchObject({ key: KEY, action: "start-duck" });
    for (const state of ["answering", "allowed", "declined"] as const)
      expect(needsYouOf(pond, dataWith(asks(state)), "o1")).toEqual([]);
  });

  it("a Member or a Viewer is never asked to answer a request", () => {
    expect(needsYouOf({ ...pond, role: "member" }, dataWith(asks("open")), "m1")).toEqual([]);
    expect(needsYouOf({ ...pond, role: "viewer" }, dataWith(asks("open")), "m1")).toEqual([]);
  });

  it("a Member's control reads Asked Sibhi - waiting after asking, and Withdraw writes a withdrawal", async () => {
    const setup = await open("member", "#/ponds/p-green/ducks", (s) => duck(s.mac));
    click(button("Ask Sibhi"));
    click(qa("form[data-ask='sheet'] button").find((b) => b.textContent === "Ask Sibhi"));
    await until(() => setup.mac.pond.writes.length === 1, "the ask");
    const [sent] = writtenValues(setup) as [{ key: string; ask: { action: string; text: string } }];
    expect(sent.ask).toMatchObject({ action: "start-duck", text: "Start a Duck" });
    await until(() => q("[data-ask='waiting']") !== null, "the waiting pill");
    expect(app!.text("[data-ask='waiting'] .pill")).toBe("Asked Sibhi · waiting");
    click(button("Withdraw"));
    await until(() => setup.mac.pond.writes.length === 2, "the withdrawal");
    expect((writtenValues(setup)[1] as { withdraw: { key: string } }).withdraw.key).toBe(sent.key);
    // The cloud's feed does not carry the browser's own writes in the fake, so the Mac side is shown by its documents.
  });

  it("a Member whose request is open sees the waiting pill with Withdraw, not the Ask button", async () => {
    await open("member", "#/ponds/p-green/ducks", (s) => ask(s.mac, s.asha!, KEY));
    expect(app!.text("[data-ask='waiting'] .pill")).toBe("Asked Sibhi · waiting");
    expect(button("Withdraw")).toBeDefined();
    expect(button("Ask Sibhi")).toBeUndefined();
  });

  it("a withdrawn request is gone, and a decline blocks asking again with the time left", async () => {
    await open("member", "#/ponds/p-green/ducks", (s) => {
      ask(s.mac, s.asha!, KEY);
      s.mac.put(
        "rposts",
        "w1",
        { v: 1, id: "w1", text: "", at: Date.now(), key: "withdraw-key-1", withdraw: { key: KEY } },
        s.asha!,
      );
    });
    expect(q("[data-ask='waiting']")).toBeNull();
    expect(q("[data-ask='idle']")).not.toBeNull();

    app!.unmount();
    world = newWorld();
    await open("member", "#/ponds/p-green/ducks", (s) => {
      ask(s.mac, s.asha!, KEY);
      s.mac.put("room", `ln-dec-${KEY}`, {
        v: 1,
        id: `ln-dec-${KEY}`,
        seq: 1,
        level: "room",
        kind: "message",
        author: { kind: "agent", name: "Squeak" },
        text: "declined",
        at: Date.now() - 3_600_000,
      });
    });
    expect(app!.text("[data-ask='blocked'] .note")).toBe("Sibhi declined · ask again in 23 hours");
    expect((button("Ask Sibhi") as HTMLButtonElement).disabled).toBe(true);
  });

  it("someone else's withdrawal does not settle a request", async () => {
    await open("owner", "#/ponds/p-green/room", (s) => {
      const ravi = s.mac.addMember("Ravi", "member", "u-ravi");
      const rick = s.mac.addMember("Rick", "member", "u-rick");
      ask(s.mac, ravi, KEY);
      s.mac.put(
        "rposts",
        "w1",
        { v: 1, id: "w1", text: "", at: Date.now(), key: "withdraw-key-1", withdraw: { key: KEY } },
        rick,
      );
    });
    expect(q("[data-reason='access']")).not.toBeNull();
  });

  it("the Owner sees the request pinned and answers with an act, never a policy write", async () => {
    const setup = await open("owner", "#/ponds/p-green/room", (s) => {
      ask(s.mac, s.mac.addMember("Ravi", "member", "u-ravi"), KEY);
    });
    expect(app!.text("[data-reason='access'] strong")).toBe("Ravi asks to start a Duck");
    expect(qa("[data-reason='access'] button").map((b) => b.textContent)).toEqual([
      "Allow once",
      "Always allow",
      "Decline",
    ]);
    click(button("Always allow"));
    await until(() => setup.mac.pond.writes.length === 1, "the answer");
    const [sent] = writtenValues(setup) as [{ answer: unknown; key: string }];
    expect(sent.answer).toEqual({ key: KEY, choice: "always-allow" });
    expect(setup.mac.pond.writes[0]!.path).toMatch(/\/rposts\//);
    expect(setup.mac.pond.writes.some((w) => /\/pond\/meta$/.test(w.path))).toBe(false);
  });

  it("Decline carries the reason, and the Mac's allowed line settles the request", async () => {
    const setup = await open("owner", "#/ponds/p-green/room", (s) => {
      ask(s.mac, s.mac.addMember("Ravi", "member", "u-ravi"), KEY);
    });
    click(button("Decline"));
    act(() => {
      const box = q<HTMLInputElement>("[data-reason='access'] input")!;
      box.value = "Not today";
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    click(button("Send decline"));
    await until(() => setup.mac.pond.writes.length === 1, "the decline");
    expect((writtenValues(setup)[0] as { answer: unknown }).answer).toEqual({
      key: KEY,
      choice: "decline",
      reason: "Not today",
    });
  });

  it("a settling line from the Owner's Mac removes the pin", async () => {
    await open("owner", "#/ponds/p-green/room", (s) => {
      ask(s.mac, s.mac.addMember("Ravi", "member", "u-ravi"), KEY);
      s.mac.put("room", `ln-ok-${KEY}`, {
        v: 1,
        id: `ln-ok-${KEY}`,
        seq: 1,
        level: "room",
        kind: "message",
        author: { kind: "agent", name: "Squeak" },
        text: "allowed",
        at: Date.now(),
      });
    });
    expect(q("[data-reason='access']")).toBeNull();
  });
});
