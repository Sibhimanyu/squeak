import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import from "./permissions.js";
import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { sealAt, signedText, signText } from "./crypto.js";
import {
  askableOf,
  canMap,
  CAN_ACTIONS,
  decide,
  DEFAULT_POLICY,
  POND_ACTIONS,
  START_FROM_ROOM,
  TALK_IN_ROOM,
  THREAD_ACTIONS,
  type Action,
  type Actor,
  type Context,
  type PondPolicy,
} from "./permissions.js";
import { FlotillaService } from "./service.js";
import type { Role } from "./types.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { named } from "./named-account.test-fixture.js";

const actor = (role: Role, memberId: string): Actor => ({ kind: "human", memberId, role });
const owner = actor("owner", "O");
const member = actor("member", "M");
const other = actor("member", "N");
const viewer = actor("viewer", "V");
const thread = (starter: string, isPrivate = false): Context => ({ thread: { starter, private: isPrivate } });
// The thread tables below ask under the "direct" policy, where talking to a Duck is the role's alone; the Pond policy's own
// matrix (reachDucks, startDucks, overrides) is the next describe.
const DIRECT: PondPolicy = { reachDucks: "direct", startDucks: "members" };
const ok = (a: Actor, action: Action, c: Context = {}, policy: PondPolicy = DIRECT) => decide(a, action, c, policy).ok;
const can = (a: Actor, action: Action, c: Context = {}, policy: PondPolicy = DIRECT) => decide(a, action, c, policy);

describe("pond role", () => {
  it("only the owner invites and removes members", () => {
    for (const a of ["invite", "remove-member"] as const) {
      expect(ok(owner, a)).toBe(true);
      expect(ok(member, a)).toBe(false);
      expect(ok(viewer, a)).toBe(false);
    }
  });
  it("only the Owner edits Memory: a Member, a Viewer and an agent are refused with the Owner-only sentence", () => {
    expect(ok(owner, "edit-memory")).toBe(true);
    for (const a of [member, viewer, { ...owner, kind: "agent" } as Actor]) {
      expect(can(a, "edit-memory")).toEqual({ ok: false, reason: "Only the Owner can do that." });
    }
    expect(canMap(owner, DIRECT)["edit-memory"]).toBe(true);
    expect(canMap(member, DIRECT)["edit-memory"]).toBe("Only the Owner can do that.");
    expect(canMap(viewer, DIRECT)["edit-memory"]).toBe("Only the Owner can do that.");
  });
  it("viewers watch; members and owners start threads on their own machine", () => {
    expect(ok(viewer, "view-pond")).toBe(true);
    expect(ok(viewer, "start-thread")).toBe(false);
    expect(ok(member, "start-thread")).toBe(true);
    expect(ok(owner, "start-thread")).toBe(true);
  });
});

const everything = (b: boolean) => Object.fromEntries(THREAD_ACTIONS.map((a) => [a, b])) as Record<string, boolean>;
const onlyWatching = { ...everything(false), "view-thread": true, "request-diff": true };
const talks = { ...onlyWatching, "message-duck": true, "answer-question": true, "request-diff": true };

describe("thread authority: role x action x starter x private", () => {
  const rows: Array<[string, Actor, Record<string, boolean>]> = [
    // Approving edits, shell and destructive actions, pushing and Stop are the Owner's on every Duck in the Pond.
    ["owner (not the starter)", owner, { ...everything(true), "set-private": false }],
    ["member (not the starter)", other, talks],
    ["viewer", viewer, onlyWatching],
    // A Member who started a Duck (their own Mac, or asked for on the Owner's) still never approves or stops.
    ["member who is the starter", member, { ...talks, "set-private": true }],
  ];
  for (const [who, a, expected] of rows) {
  }
  it("the Owner approves edits and stops on every Duck, including one a Member started; a Member and a Viewer never", () => {
    const acts = ["approve-edit", "approve-shell", "approve-destructive", "push-git", "stop"] as const;
    for (const action of acts) {
      expect(ok(owner, action, thread("M")), `owner ${action}`).toBe(true);
      expect(ok(owner, action, thread("O")), `owner ${action} on their own`).toBe(true);
      expect(ok(member, action, thread("M")), `starting member ${action}`).toBe(false);
      expect(ok(other, action, thread("M")), `member ${action}`).toBe(false);
      expect(ok(viewer, action, thread("M")), `viewer ${action}`).toBe(false);
    }
  });
  it("a queued message: the Owner changes any, a Member the ones they sent, a Viewer none", () => {
    const mine = { ...thread("M"), mine: true };
    const theirs = { ...thread("M"), mine: false };
    expect([ok(owner, "change-queued", theirs), ok(owner, "change-queued", mine)]).toEqual([true, true]);
    expect([ok(member, "change-queued", mine), ok(member, "change-queued", theirs)]).toEqual([true, false]);
    expect(ok(viewer, "change-queued", mine)).toBe(false);
    expect(can(member, "change-queued", theirs)).toEqual({
      ok: false,
      reason: "Only the sender or the Owner can change a queued message.",
    });
    expect(can(viewer, "change-queued", mine)).toEqual({ ok: false, reason: "viewers only watch" });
  });
});

describe("roles", () => {
  it("there is no per-Member switch: the role and the policy decide, and a Member's start waits for the Owner", () => {
    expect(ok(member, "answer-question", thread("M"))).toBe(true);
    expect(ok(viewer, "answer-question", thread("O"))).toBe(false);
    expect(ok(viewer, "start-thread", thread("O"))).toBe(false);
    expect(decide(member, "start-duck", { via: "room" }, DEFAULT_POLICY).ok).toBe(true);
    expect(decide(owner, "start-duck", {}, DEFAULT_POLICY)).toEqual({ ok: true });
  });
});

describe("holds over a store", () => {
  let rtdb: FakeRtdb;
  let url: string;
  const dirs: string[] = [];
  beforeAll(async () => {
    rtdb = new FakeRtdb();
    url = await rtdb.start();
  });
  afterAll(async () => {
    await rtdb.stop();
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });
  const mac = (name: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flotilla-perm-"));
    dirs.push(dir);
    const service = new FlotillaService({
      store: new RtdbRest(url),
      supportDir: dir,
      account: named(name),
      nest: name + "-mac",
    });
    return { service, dir };
  };
  async function joinAs(A: ReturnType<typeof mac>, B: ReturnType<typeof mac>, pondId: string, role: Role) {
    await admitMember(A.service, B.service, pondId, role as "member" | "viewer");
    await B.service.refresh(pondId);
  }

  it("regression: a viewer cannot hold a question against the people who can answer it", async () => {
    const A = mac("Sibhi2");
    const V = mac("Vera2");
    const pond = await A.service.createPond({ name: "P2", projectId: "proj-P2" });
    await joinAs(A, V, pond.id, "viewer");
    await expect(V.service.hold(pond.id, "q1")).rejects.toThrow(/read but not send/);

    // A hold document signed by the viewer's own key is not honoured either.
    const p = JSON.parse(fs.readFileSync(path.join(V.dir, "flotilla", "ponds.json"), "utf8")).ponds[pond.id];
    const identity = JSON.parse(fs.readFileSync(path.join(V.dir, "flotilla", "identity.json"), "utf8")).identity;
    const docPath = `channels/${pond.id}/holds/q1`;
    const hold = { requestId: "q1", by: V.service.me.id, byName: "Vera", until: Date.now() + 30_000 };
    const box = `${p.current}.${sealAt(p.keys[String(p.current)], docPath, hold)}`;
    await new RtdbRest(url).set(docPath, {
      box,
      sig: signText(identity.privateKey, signedText(docPath, box)),
      device: V.service.me.id,
      at: Date.now(),
    });
    expect(await A.service.heldBy(pond.id, "q1")).toBeNull();
    expect((await A.service.hold(pond.id, "q1")).ok).toBe(true);
  });
});

describe("Pond policy: decide(actor, action, ctx, policy)", () => {
  const room: PondPolicy = { reachDucks: "room", startDucks: "room" };
  const pol = (reachDucks: PondPolicy["reachDucks"], startDucks: PondPolicy["startDucks"]): PondPolicy => ({
    reachDucks,
    startDucks,
  });

  it("every action is decided for every role under every policy (the matrix has no hole)", () => {
    const actions: Action[] = [...POND_ACTIONS, ...THREAD_ACTIONS];
    for (const a of [owner, member, other, viewer]) {
      for (const action of actions) {
        for (const policy of [room, DIRECT, pol("direct", "members")]) {
          const verdict = decide(a, action, thread("O"), policy);
          expect(typeof verdict.ok, `${a.role} ${action}`).toBe("boolean");
          if (!verdict.ok) expect(verdict.reason.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it("me.can: every action is true or the sentence that says why not", () => {
    const m = canMap(member, room);
    expect(m["post-room"]).toBe(true);
    expect(m["message-duck"]).toBe(TALK_IN_ROOM);
    expect(m["start-duck"]).toBe(START_FROM_ROOM);
    expect(m["set-policy"]).toBe("Only the Owner can do that.");
    expect(canMap(viewer, room)["post-room"]).toBe("viewers only watch");
    for (const action of CAN_ACTIONS) expect(canMap(owner, room)[action], action).toBe(true);
    // A person with an override reads their own answer.
    const policy: PondPolicy = { ...room, overrides: { M: { reachDucks: "direct" } } };
    expect(canMap(member, policy)["message-duck"]).toBe(true);
    expect(canMap(other, policy)["message-duck"]).toBe(TALK_IN_ROOM);
  });

  it("grantable refusals are askable: a Member's start-duck and message-duck, nothing else", () => {
    const direct = { via: "direct" } as const;
    expect(decide(member, "start-duck", direct, room)).toEqual({ ok: false, reason: START_FROM_ROOM, askable: true });
    expect(decide(member, "message-duck", thread("O"), room)).toMatchObject({ ok: false, askable: true });
    for (const action of ["approve-edit", "stop", "invite", "set-policy"] as const) {
      const d = decide(member, action, thread("O"), room);
      expect(d.ok, action).toBe(false);
      expect(d, action).not.toHaveProperty("askable");
    }
    expect(decide(viewer, "start-duck", direct, room)).not.toHaveProperty("askable");
    expect(decide(viewer, "message-duck", thread("O"), room)).not.toHaveProperty("askable");
    expect(askableOf(member, room)).toEqual(["start-duck", "run-own-duck", "message-duck"]);
    expect(askableOf(viewer, room)).toEqual([]);
    expect(askableOf(owner, room)).toEqual([]);
    expect(askableOf(member, { reachDucks: "direct", startDucks: "members", runOwnDucks: "members" })).toEqual([]);
    expect(askableOf(member, { reachDucks: "direct", startDucks: "members" })).toEqual(["run-own-duck"]);
    // me.can values are unchanged.
    expect(canMap(member, room)["start-duck"]).toBe(START_FROM_ROOM);
  });

  it("a one-time grant (ctx.granted) lifts an askable refusal and nothing else", () => {
    expect(decide(member, "start-duck", { via: "direct", granted: true }, room)).toEqual({ ok: true });
    expect(decide(member, "message-duck", { ...thread("O"), granted: true }, room)).toEqual({ ok: true });
    for (const action of ["approve-edit", "stop", "invite", "set-policy"] as const)
      expect(decide(member, action, { ...thread("O"), granted: true }, room).ok, action).toBe(false);
    expect(decide(viewer, "start-duck", { via: "direct", granted: true }, room).ok).toBe(false);
    expect(decide(viewer, "message-duck", { ...thread("O"), granted: true }, room).ok).toBe(false);
  });
});

describe("Pond policy: runOwnDucks (Beta, spec 26)", () => {
  const off: PondPolicy = { reachDucks: "room", startDucks: "room" };
  const members: PondPolicy = { ...off, runOwnDucks: "members" };

  it("the full matrix: every role and kind under both settings and both grant states has an answer", () => {
    const kinds = ["human", "agent"] as const;
    const roles: Role[] = ["owner", "member", "viewer"];
    for (const kind of kinds)
      for (const role of roles)
        for (const policy of [off, members])
          for (const granted of [false, true]) {
            const d = decide({ kind, memberId: "M", role }, "run-own-duck", granted ? { granted: true } : {}, policy);
            const expected = role === "owner" || (role === "member" && (policy.runOwnDucks === "members" || granted));
            expect(d.ok, `${kind} ${role} ${policy.runOwnDucks ?? "off"} granted=${granted}`).toBe(expected);
          }
  });
});
