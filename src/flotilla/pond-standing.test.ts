import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  type Action,
  type Actor,
  CAN_ACTIONS,
  type Context,
  DEFAULT_POLICY,
  decide,
  effectivePolicy,
  OWN_DUCKS_OFF,
  type PondPolicy,
  REACH_DUCKS,
  RUN_OWN_DUCKS,
  START_DUCKS,
  START_FROM_ROOM,
} from "./permissions.js";
import {
  hasRole,
  isGrantableRole,
  isOwnerMember,
  isPlainMember,
  isViewerMember,
  roleOfMember,
  runsOwnDucks,
  standingOf,
} from "./pond-standing.js";

const ROLES = ["owner", "member", "viewer"] as const;
const CTX: Context = { thread: { starter: "", private: false } };

const verdict = (actor: Actor, action: Action, policy: PondPolicy) => {
  const d = decide(actor, action, CTX, policy);
  return d.ok ? true : d.reason;
};

describe("standingOf: the per-Pond answer over decide", () => {
  it("a Member on the default policy is told Ducks start from the Room", () => {
    const s = standingOf({ role: "member", memberId: "M", policy: DEFAULT_POLICY, ownThreads: false });
    expect(s.can("start-duck")).toBe(START_FROM_ROOM);
    expect(s.can("start-duck", { via: "room" })).toBe(true);
    expect(s.askable("start-duck")).toBe(true);
    expect(s.askable("start-duck", { via: "room" })).toBe(false);
    expect(standingOf({ role: "viewer", memberId: "X" }).askable("start-duck")).toBe(false);
  });

  it("an unknown or missing role is a Viewer for every action", () => {
    for (const role of ["admin", "", undefined, "OWNER", null]) {
      const input = { memberId: "X", policy: DEFAULT_POLICY, ownThreads: true, local: true };
      const s = standingOf({ ...input, role: role as never });
      const viewer = standingOf({ ...input, role: "viewer" });
      expect(s.role).toBe("viewer");
      expect(s.hostMac).toBe(false);
      for (const action of CAN_ACTIONS) {
        expect(s.can(action, CTX), `${String(role)} ${action}`).toBe(viewer.can(action, CTX));
      }
    }
    // Raw decide would say yes to an "admin" starting a Duck; the standing says what a Viewer is told.
    expect(standingOf({ role: "admin", memberId: "X" }).can("start-duck")).toBe("viewers only watch");
  });

  it("matrix: host Mac x role x policy x override x action", () => {
    const overrides = [
      undefined,
      { startDucks: "members" as const },
      { reachDucks: "direct" as const, startDucks: "room" as const },
    ];
    for (const role of ROLES) {
      for (const local of [false, true]) {
        for (const ownThreads of [false, true]) {
          for (const reach of REACH_DUCKS) {
            for (const start of START_DUCKS)
              for (const runOwn of RUN_OWN_DUCKS)
                for (const own of overrides) {
                  const policy: PondPolicy = {
                    reachDucks: reach,
                    startDucks: start,
                    runOwnDucks: runOwn,
                    ...(own ? { overrides: { ME: own } } : {}),
                  };
                  const label = `${role} local=${local} own=${ownThreads} ${reach}/${start}/${runOwn} ${JSON.stringify(own)}`;
                  const s = standingOf({ role, local, ownThreads, memberId: "ME", policy });
                  const actor: Actor = { kind: "human", memberId: "ME", role };
                  // The rule `startsOnThisMac` applies today (service.ts).
                  const mayRunOwn = role === "owner" || local ? role !== "viewer" : ownThreads && runOwn === "members";
                  const startsOnThisMac =
                    decide(actor, "start-thread", {}, policy).ok && (role === "owner" || local || mayRunOwn);
                  expect(s.hostMac, label).toBe(startsOnThisMac);
                  expect(s.policy, label).toEqual(effectivePolicy(policy, "ME"));
                  for (const action of CAN_ACTIONS) {
                    // The flag is the daemon's side of `run-own-duck`: a Member needs it as well as the policy.
                    const flagRefuses = action === "run-own-duck" && role === "member" && !local && !ownThreads;
                    const localRuns = action === "run-own-duck" && role === "member" && local;
                    expect(s.can(action, CTX), `${label} ${action}`).toBe(
                      flagRefuses ? OWN_DUCKS_OFF : localRuns ? true : verdict(actor, action, policy),
                    );
                  }
                }
          }
        }
      }
    }
  });

  it("hostMac: an Owner's second device and a local Pond host; a Member only under the flag", () => {
    expect(standingOf({ role: "owner", memberId: "O2", ownThreads: false }).hostMac).toBe(true);
    expect(standingOf({ role: "member", memberId: "M", local: true, ownThreads: false }).hostMac).toBe(true);
    expect(standingOf({ role: "member", memberId: "M", ownThreads: false }).hostMac).toBe(false);
    // The flag alone is not enough: the Pond's runOwnDucks lets this Member run their own Ducks (Beta, spec 26).
    expect(standingOf({ role: "member", memberId: "M", ownThreads: true }).hostMac).toBe(false);
    expect(
      standingOf({
        role: "member",
        memberId: "M",
        ownThreads: true,
        policy: { ...DEFAULT_POLICY, runOwnDucks: "members" },
      }).hostMac,
    ).toBe(true);
    expect(standingOf({ role: "viewer", memberId: "V", local: true, ownThreads: true }).hostMac).toBe(false);
  });

  it("ownThreads left out reads the pondOwnThreads flag, off by default", () => {
    expect(standingOf({ role: "member", memberId: "M" }).hostMac).toBe(false);
  });
});

describe("Host Mac gates read standing.hostMac (02.2a)", () => {
  it("with the flag off, hostMac equals the old role === owner gate on owner, member, viewer and joined-device Ponds", () => {
    const fixtures = [
      { name: "owner", role: "owner", memberId: "A" },
      { name: "member", role: "member", memberId: "B" },
      { name: "viewer", role: "viewer", memberId: "C" },
      // A Member who joined from a second device: their member id is the account's first device, not this Mac's.
      { name: "joined device", role: "member", memberId: "B-first-device" },
    ];
    for (const f of fixtures) {
      const s = standingOf({ role: f.role, memberId: f.memberId, ownThreads: false, local: false });
      expect(s.hostMac, f.name).toBe(f.role === "owner");
    }
  });

  // Every permission and Owner-identity check goes through standing; a read of another member's role goes through the
  // helpers here. A new raw role comparison fails this scan until it is classified.
  it("service.ts has no role comparison left: standing, or a pond-standing helper", () => {
    const src = readFileSync(new URL("./service.ts", import.meta.url), "utf8");
    expect(src.match(/\.role\s*(===|!==)/g)).toBeNull();
    expect(src.match(/\brole\s*(===|!==)\s*"/g)).toBeNull();
    expect(src).toContain("this.standing(this.pond(pondId)).hostMac");
    expect(src).not.toMatch(/pond\.local === true \|\| flag\("pondOwnThreads"\)/);
    expect(src).not.toMatch(/\bactorOf\b|\bmemberActor\b|\ballowLive\b/);
  });

  it("standing.owner is the Owner's own identity, apart from hostMac", () => {
    expect(standingOf({ role: "owner", memberId: "O" }).owner).toBe(true);
    for (const role of ["member", "viewer", "admin", undefined, null, "OWNER"]) {
      const s = standingOf({ role: role as never, memberId: "M", ownThreads: true, local: true });
      expect(s.owner, String(role)).toBe(false);
    }
    // With the flag on a Member's Mac hosts their own Ducks, but is still not the Owner.
    const member = standingOf({
      role: "member",
      memberId: "M",
      ownThreads: true,
      policy: { ...DEFAULT_POLICY, runOwnDucks: "members" },
    });
    expect([member.hostMac, member.owner]).toEqual([true, false]);
  });

  it("reads of another member's role: unknown is never the Owner or a Member, and a Viewer", () => {
    expect([isOwnerMember({ role: "owner" }), isOwnerMember({ role: "member" }), isOwnerMember(undefined)]).toEqual([
      true,
      false,
      false,
    ]);
    expect([isPlainMember({ role: "member" }), isPlainMember({ role: "bogus" }), isPlainMember(null)]).toEqual([
      true,
      false,
      false,
    ]);
    expect([
      isViewerMember({ role: "viewer" }),
      isViewerMember({ role: "x" }),
      isViewerMember({ role: "owner" }),
    ]).toEqual([true, true, false]);
    expect(roleOfMember({ role: "x" })).toBe("viewer");
    expect(hasRole({ role: "x" }, "viewer")).toBe(false);
    expect([isGrantableRole("member"), isGrantableRole("owner"), isGrantableRole(undefined)]).toEqual([
      true,
      false,
      false,
    ]);
  });
});

describe("standingOf: run-own-duck needs the Beta flag and the Pond's runOwnDucks (spec 26)", () => {
  const members: PondPolicy = { ...DEFAULT_POLICY, runOwnDucks: "members" };
  const stand = (role: string, policy: PondPolicy, ownThreads: boolean, extra: { local?: boolean } = {}) =>
    standingOf({ role, memberId: "M", policy, ownThreads, ...extra });

  it("a Member runs their own Duck only with the flag on and the policy on Members", () => {
    expect(stand("member", members, true).can("run-own-duck")).toBe(true);
    expect(runsOwnDucks(stand("member", members, true))).toBe(true);
    expect(runsOwnDucks(stand("member", DEFAULT_POLICY, true))).toBe(false);
    expect(runsOwnDucks(stand("member", members, false))).toBe(false);
  });

  it("under off the refusal is the Beta sentence and askable; with the flag off it is the same sentence and not askable", () => {
    const off = stand("member", DEFAULT_POLICY, true);
    expect(off.can("run-own-duck")).toBe(OWN_DUCKS_OFF);
    expect(off.askable("run-own-duck")).toBe(true);
    expect(off.askableAll()).toContain("run-own-duck");
    const noFlag = stand("member", DEFAULT_POLICY, false);
    expect(noFlag.can("run-own-duck")).toBe(OWN_DUCKS_OFF);
    expect(noFlag.askable("run-own-duck")).toBe(false);
    expect(noFlag.askableAll()).not.toContain("run-own-duck");
    expect(noFlag.canAll()["run-own-duck"]).toBe(OWN_DUCKS_OFF);
  });

  it("a one-time grant lifts the policy refusal but never the flag", () => {
    expect(stand("member", DEFAULT_POLICY, true).can("run-own-duck", { granted: true })).toBe(true);
    expect(stand("member", DEFAULT_POLICY, false).can("run-own-duck", { granted: true })).toBe(OWN_DUCKS_OFF);
    expect(stand("member", DEFAULT_POLICY, true).canAll()["run-own-duck"]).toBe(OWN_DUCKS_OFF);
  });

  it("the Owner and a local Pond are unchanged by the flag; a Viewer never", () => {
    for (const flagOn of [false, true]) {
      expect(stand("owner", DEFAULT_POLICY, flagOn).can("run-own-duck")).toBe(true);
      expect(stand("member", DEFAULT_POLICY, flagOn, { local: true }).can("run-own-duck")).toBe(true);
      expect(stand("viewer", members, flagOn).can("run-own-duck")).toBe("viewers only watch");
    }
  });

  it("an override lets one person run their own Ducks", () => {
    const policy: PondPolicy = { ...DEFAULT_POLICY, overrides: { M: { runOwnDucks: "members" } } };
    expect(runsOwnDucks(stand("member", policy, true))).toBe(true);
    expect(runsOwnDucks(standingOf({ role: "member", memberId: "N", policy, ownThreads: true }))).toBe(false);
  });
});
