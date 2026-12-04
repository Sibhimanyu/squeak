import { describe, expect, it, vi } from "vitest";

import { START_FROM_ROOM, VIEWERS_CANT_START, type PondPolicy } from "../shared/pond-policy.js";
import { OWN_THREADS_OFF } from "./sentences.js";
import { decideStart, NO_PROJECT_HERE, planStart, type StartInput, type StartPath } from "./start-decision.js";

// The one start rule, every path. The expectations below are written out per path and never read from `decideStart`;
// a change to any answer (D1 to D4 included) is a visible change in this file.

const WATCH = "viewers only watch";
const defaults = { agent: "claude" as const, model: "m" };

const base = (over: Partial<StartInput>): StartInput => ({
  path: "person",
  role: "member",
  memberId: "M",
  policy: { reachDucks: "room", startDucks: "members" },
  local: false,
  heldHere: true,
  remote: false,
  ...over,
});

const policyOf = (startDucks: "room" | "members"): PondPolicy => ({ reachDucks: "room", startDucks });

describe("decideStart: named cells", () => {
  it("person: the Owner starts here when the project is held or can be cloned, else not-held", () => {
    expect(decideStart(base({ role: "owner" }))).toMatchObject({ may: true, runsOn: "here", where: "pond" });
    expect(decideStart(base({ role: "owner", heldHere: false, remote: true }))).toMatchObject({ runsOn: "here" });
    expect(decideStart(base({ role: "owner", heldHere: false }))).toEqual({
      may: false,
      runsOn: null,
      where: null,
      refusal: { reason: "not-held", sentence: NO_PROJECT_HERE },
      defaults: null,
      askable: false,
    });
  });

  it("person: a Member asks the Owner's Mac under members, is told to use the Room under room (and may ask)", () => {
    expect(decideStart(base({}))).toMatchObject({ may: true, runsOn: "owner", where: "pond", askable: false });
    expect(decideStart(base({ policy: policyOf("room") }))).toEqual({
      may: false,
      runsOn: null,
      where: null,
      refusal: { reason: "policy", sentence: START_FROM_ROOM },
      defaults: null,
      askable: true,
    });
  });

  it("person: a Member's project not held here still asks the Owner's Mac, remote or not; local Pond starts here", () => {
    for (const remote of [true, false])
      expect(decideStart(base({ heldHere: false, remote }))).toMatchObject({ may: true, runsOn: "owner" });
    expect(decideStart(base({ local: true, policy: policyOf("room") }))).toMatchObject({ runsOn: "here" });
    expect(decideStart(base({ local: true, heldHere: false }))).toMatchObject({
      refusal: { reason: "not-held" },
    });
  });

  it("person: own-Mac runs a Member's Duck here when held or cloneable, never when the Owner's Mac is answering", () => {
    expect(decideStart(base({ ownThreads: true }))).toMatchObject({ may: true, runsOn: "here" });
    expect(decideStart(base({ ownThreads: true, heldHere: false, remote: true }))).toMatchObject({ runsOn: "here" });
    expect(decideStart(base({ ownThreads: true, heldHere: false }))).toMatchObject({ runsOn: "owner" });
    expect(decideStart(base({ ownThreads: true, ask: true }))).toMatchObject({ runsOn: "owner" });
    // Under room the own-Mac Duck still runs here (it spends nothing of the Owner's).
    expect(decideStart(base({ ownThreads: true, policy: policyOf("room") }))).toMatchObject({ runsOn: "here" });
  });

  it("person: a Viewer or unknown role is VIEWERS_CANT_START before anything else (held is not asked)", () => {
    for (const role of ["viewer", "admin", "", undefined, null, "OWNER"]) {
      expect(decideStart(base({ role, heldHere: false, local: true, ownThreads: true })).refusal).toEqual({
        reason: "viewer",
        sentence: VIEWERS_CANT_START,
      });
    }
  });

  it("person: defaults are asked only for a yes", () => {
    const ask = vi.fn(() => defaults);
    decideStart(base({ role: "viewer", defaults: ask }));
    decideStart(base({ role: "owner", heldHere: false, defaults: ask }));
    decideStart(base({ policy: policyOf("room"), defaults: ask }));
    expect(ask).not.toHaveBeenCalled();
    expect(decideStart(base({ role: "owner", defaults: ask })).defaults).toEqual(defaults);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(decideStart(base({ role: "owner" })).defaults).toBeNull();
  });

  it("a per-person override of startDucks is read for the person's member id", () => {
    const policy: PondPolicy = { reachDucks: "room", startDucks: "room", overrides: { M: { startDucks: "members" } } };
    expect(decideStart(base({ policy }))).toMatchObject({ may: true, runsOn: "owner" });
    expect(decideStart(base({ policy, memberId: "N" }))).toMatchObject({ may: false });
  });

  it("D1: own-mac refuses a Duck for the Owner's Mac with OWN_THREADS_OFF, even where `person` allows it", () => {
    const input = base({ path: "own-mac" });
    expect(decideStart(base({}))).toMatchObject({ may: true, runsOn: "owner" });
    expect(decideStart(input)).toMatchObject({
      may: false,
      refusal: { reason: "own-mac", sentence: OWN_THREADS_OFF },
    });
    // A refusal says the policy's sentence only to someone who runs own Ducks; anyone else gets OWN_THREADS_OFF.
    const room = base({ path: "own-mac", policy: policyOf("room") });
    expect(decideStart(room).refusal?.sentence).toBe(OWN_THREADS_OFF);
    expect(decideStart({ ...room, runsOwnDucks: true }).refusal?.sentence).toBe(START_FROM_ROOM);
    // A Duck that runs here passes: the Owner, a local Pond, the own-Mac mode.
    expect(decideStart(base({ path: "own-mac", role: "owner" })).may).toBe(true);
    expect(decideStart(base({ path: "own-mac", local: true })).may).toBe(true);
    expect(decideStart(base({ path: "own-mac", ownThreads: true })).may).toBe(true);
    expect(decideStart(base({ path: "own-mac", role: "owner", heldHere: false })).refusal?.sentence).toBe(
      OWN_THREADS_OFF,
    );
  });

  it("D2: agent ignores local, held and ownThreads, and runs here for any Member the policy lets start", () => {
    for (const held of [true, false])
      for (const local of [true, false])
        for (const ownThreads of [true, false]) {
          const common = { path: "agent" as const, heldHere: held, local, ownThreads };
          expect(decideStart(base({ ...common, role: "owner" }))).toMatchObject({ may: true, runsOn: "here" });
          expect(decideStart(base({ ...common }))).toMatchObject({ may: true, runsOn: "here" });
          expect(decideStart(base({ ...common, policy: policyOf("room") })).refusal).toEqual({
            reason: "policy",
            sentence: START_FROM_ROOM,
          });
          expect(decideStart(base({ ...common, role: "viewer" })).refusal).toEqual({
            reason: "viewer",
            sentence: VIEWERS_CANT_START,
          });
        }
  });

  it("D4: a Viewer's sentence by path, and which paths ask whether the project is held", () => {
    const viewer = (path: StartPath) => decideStart(base({ path, role: "viewer", heldHere: false })).refusal;
    expect(viewer("person")).toEqual({ reason: "viewer", sentence: VIEWERS_CANT_START });
    expect(viewer("agent")).toEqual({ reason: "viewer", sentence: VIEWERS_CANT_START });
    expect(viewer("request")).toEqual({ reason: "viewer", sentence: VIEWERS_CANT_START });
    expect(viewer("replay")).toEqual({ reason: "viewer", sentence: WATCH });
    expect(viewer("own-mac")).toEqual({ reason: "own-mac", sentence: OWN_THREADS_OFF });
    expect(viewer("publish")).toEqual({ reason: "own-mac", sentence: OWN_THREADS_OFF });
    // Only person and own-mac ask about the project: request, replay and agent are the policy alone.
    const unheld = (path: StartPath) => decideStart(base({ path, role: "owner", heldHere: false })).may;
    expect(["person", "own-mac", "agent", "request", "replay", "publish"].map((p) => unheld(p as StartPath))).toEqual([
      false,
      false,
      true,
      true,
      true,
      true,
    ]);
  });

  it("request: the policy only; a Member under room is told the Room sentence and may ask", () => {
    expect(decideStart(base({ path: "request" }))).toMatchObject({ may: true, runsOn: "owner" });
    expect(decideStart(base({ path: "request", policy: policyOf("room") }))).toMatchObject({
      may: false,
      refusal: { reason: "policy", sentence: START_FROM_ROOM },
      askable: true,
    });
    // Local, held and own-Mac facts do not change a request.
    expect(decideStart(base({ path: "request", local: true, policy: policyOf("room") })).may).toBe(false);
  });

  it("replay: a one-time grant lifts the Room refusal and nothing else", () => {
    const room = base({ path: "replay", policy: policyOf("room") });
    expect(decideStart(room)).toMatchObject({ may: false, refusal: { reason: "policy", sentence: START_FROM_ROOM } });
    expect(decideStart({ ...room, granted: true })).toMatchObject({ may: true, runsOn: "owner", where: "pond" });
    expect(decideStart({ ...room, granted: true, role: "viewer" })).toMatchObject({
      may: false,
      refusal: { reason: "viewer", sentence: WATCH },
    });
  });

  it("publish: the Owner, or where the person's own Ducks run on their Mac; everyone else OWN_THREADS_OFF", () => {
    expect(decideStart(base({ path: "publish", role: "owner" })).may).toBe(true);
    expect(decideStart(base({ path: "publish", ownThreads: true })).may).toBe(true);
    expect(decideStart(base({ path: "publish" })).refusal).toEqual({ reason: "own-mac", sentence: OWN_THREADS_OFF });
  });
});

describe("decideStart: the whole table", () => {
  type Row = { may: boolean; runsOn: "here" | "owner" | null; sentence: string | null; askable: boolean };
  const yes = (runsOn: "here" | "owner"): Row => ({ may: true, runsOn, sentence: null, askable: false });
  const no = (sentence: string, askable = false): Row => ({ may: false, runsOn: null, sentence, askable });

  // Written per path, as the paths are specified, not as `decideStart` is built.
  function expected(
    path: StartPath,
    role: "owner" | "member" | "viewer",
    startDucks: "room" | "members",
    f: { local: boolean; heldHere: boolean; remote: boolean; ownThreads: boolean; runsOwnDucks: boolean },
    granted: boolean,
  ): Row {
    const room = startDucks === "room";
    const person = (): Row => {
      if (role === "viewer") return no(VIEWERS_CANT_START);
      const holds = f.heldHere || f.remote;
      if (role === "owner" || f.local) return holds ? yes("here") : no(NO_PROJECT_HERE);
      if (f.ownThreads && holds) return yes("here");
      return room ? no(START_FROM_ROOM, true) : yes("owner");
    };
    switch (path) {
      case "person":
        return person();
      case "own-mac": {
        const p = person();
        if (p.runsOn === "here") return p;
        return no(f.runsOwnDucks && p.sentence ? p.sentence : OWN_THREADS_OFF);
      }
      case "agent":
        if (role === "viewer") return no(VIEWERS_CANT_START);
        return role === "member" && room ? no(START_FROM_ROOM, true) : yes("here");
      case "request":
        if (role === "viewer") return no(VIEWERS_CANT_START);
        return role === "member" && room ? no(START_FROM_ROOM, true) : yes("owner");
      case "replay":
        if (role === "viewer") return no(WATCH);
        return role === "member" && room && !granted ? no(START_FROM_ROOM, true) : yes("owner");
      case "publish":
        return role === "owner" || f.ownThreads ? yes("here") : no(OWN_THREADS_OFF);
    }
  }

  const paths: StartPath[] = ["person", "own-mac", "agent", "request", "replay", "publish"];
  const roles = ["owner", "member", "viewer", "unknown"] as const;
  const bools = [false, true];
  let cells = 0;

  it("role x startDucks x path x local x held x remote x ownThreads (x ask, grant, runsOwnDucks)", () => {
    for (const roleName of roles)
      for (const startDucks of ["room", "members"] as const)
        for (const path of paths)
          for (const local of bools)
            for (const heldHere of bools)
              for (const remote of bools)
                for (const ownThreads of bools)
                  for (const granted of bools)
                    for (const runsOwnDucks of bools) {
                      const role = roleName === "unknown" ? "viewer" : roleName;
                      const facts = { local, heldHere, remote, ownThreads, runsOwnDucks };
                      const label = JSON.stringify({ roleName, startDucks, path, ...facts, granted });
                      const got = decideStart({
                        path,
                        role: roleName === "unknown" ? "admin" : roleName,
                        memberId: "M",
                        policy: policyOf(startDucks),
                        ...facts,
                        granted,
                      });
                      const want = expected(path, role, startDucks, facts, granted);
                      expect(
                        {
                          may: got.may,
                          runsOn: got.runsOn,
                          sentence: got.refusal?.sentence ?? null,
                          askable: got.askable,
                        },
                        label,
                      ).toEqual(want);
                      expect(got.where, label).toBe(want.may ? "pond" : null);
                      expect(got.defaults, label).toBeNull();
                      cells++;
                    }
    expect(cells).toBe(4 * 2 * 6 * 2 * 2 * 2 * 2 * 2 * 2);
  });

  it("ask: the Owner's Mac answering a request never runs a Member's Duck here (person, own-mac)", () => {
    for (const path of ["person", "own-mac"] as const) {
      const got = decideStart(base({ path, ownThreads: true, ask: true, runsOwnDucks: true }));
      expect(got.runsOn).not.toBe("here");
    }
    expect(decideStart(base({ role: "owner", ask: true }))).toMatchObject({ may: true, runsOn: "here" });
  });
});

describe("planStart: the facts shape the Ponds list and its fixtures use", () => {
  it("is the person path with startDucks already effective, and carries no `askable`", () => {
    const a = planStart(
      { role: "member", shared: true, heldHere: true, remote: false, startDucks: "members" },
      () => defaults,
    );
    expect(a).toEqual({ may: true, runsOn: "owner", where: "pond", refusal: null, defaults });
    expect(Object.keys(a).sort()).toEqual(["defaults", "may", "refusal", "runsOn", "where"]);
    // Own-Mac fact true with no remote and the project held: runs here (the stashed flag).
    expect(
      planStart(
        { role: "member", shared: true, heldHere: true, remote: false, startDucks: "members", ownThreads: true },
        () => defaults,
      ).runsOn,
    ).toBe("here");
    expect(planStart({ role: "member", shared: true, heldHere: true, remote: false }, () => defaults).refusal).toEqual({
      reason: "policy",
      sentence: START_FROM_ROOM,
    });
  });
});
