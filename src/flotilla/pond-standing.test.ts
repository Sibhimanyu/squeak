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
});

describe("service.ts reads standing", () => {
  // Every permission and Owner-identity check goes through standing; a read of another member's role goes through the
  // helpers here. A new raw role comparison fails this scan until it is classified.

  it("standing.owner is the Owner's own identity, apart from running own Ducks", () => {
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
    expect([runsOwnDucks(member), member.owner]).toEqual([true, false]);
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
