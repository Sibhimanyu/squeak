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
  type PondPolicy,
  REACH_DUCKS,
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
            for (const start of START_DUCKS) {
              for (const own of overrides) {
                const policy: PondPolicy = {
                  reachDucks: reach,
                  startDucks: start,
                  ...(own ? { overrides: { ME: own } } : {}),
                };
                const label = `${role} local=${local} own=${ownThreads} ${reach}/${start} ${JSON.stringify(own)}`;
                const s = standingOf({ role, local, ownThreads, memberId: "ME", policy });
                const actor: Actor = { kind: "human", memberId: "ME", role };
                // The rule `startsOnThisMac` applies today (service.ts).
                const startsOnThisMac =
                  decide(actor, "start-thread", {}, policy).ok && (role === "owner" || local || ownThreads);
                expect(s.hostMac, label).toBe(startsOnThisMac);
                expect(s.policy, label).toEqual(effectivePolicy(policy, "ME"));
                for (const action of CAN_ACTIONS) {
                  expect(s.can(action, CTX), `${label} ${action}`).toBe(verdict(actor, action, policy));
                }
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
    expect(standingOf({ role: "member", memberId: "M", ownThreads: true }).hostMac).toBe(true);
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
    const member = standingOf({ role: "member", memberId: "M", ownThreads: true });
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
