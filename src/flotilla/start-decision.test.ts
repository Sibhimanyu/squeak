import { describe, expect, it, vi } from "vitest";

import { START_FROM_ROOM, VIEWERS_CANT_START, type PondPolicy } from "../shared/pond-policy.js";
import { OWN_THREADS_OFF } from "./sentences.js";
import { decideStart, NO_PROJECT_HERE, planStart, type StartInput, type StartPath } from "./start-decision.js";

// The one start rule, every path. The expectations below are written out per path and never read from `decideStart`;
// a change to any answer (D1 to D4 included) is a visible change in this file.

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

  it("D2: agent decides as `person` does and any answer that may start (here or owner) is a yes", () => {
    const person = (over: Partial<StartInput>) => decideStart(base({ path: "person", ...over }));
    const agent = (over: Partial<StartInput>) => decideStart(base({ path: "agent", ...over }));
    for (const over of [
      { role: "owner" },
      { policy: policyOf("room") },
      { policy: policyOf("room"), ownThreads: true },
      { policy: policyOf("room"), local: true },
      { ownThreads: true, remote: true, heldHere: false },
      { role: "viewer" },
      { role: "admin" },
      { role: "owner", heldHere: false },
    ] satisfies Partial<StartInput>[]) {
      const a = agent(over);
      const p = person(over);
      expect([a.may, a.runsOn, a.refusal]).toEqual([p.may, p.runsOn, p.refusal]);
    }
    expect(agent({ policy: policyOf("room"), ownThreads: true })).toMatchObject({ may: true, runsOn: "here" });
    expect(agent({})).toMatchObject({ may: true, runsOn: "owner" });
    expect(agent({ policy: policyOf("room") }).refusal).toEqual({ reason: "policy", sentence: START_FROM_ROOM });
  });

  it("D4: a Viewer or unknown role is told VIEWERS_CANT_START on every path; only person and agent ask about held", () => {
    for (const role of ["viewer", "admin", undefined])
      for (const path of ["person", "agent", "request", "replay", "publish"] as const)
        expect(decideStart(base({ path, role, heldHere: false, granted: true })).refusal, `${path} ${role}`).toEqual({
          reason: "viewer",
          sentence: VIEWERS_CANT_START,
        });
    const unheld = (path: StartPath) => decideStart(base({ path, role: "owner", heldHere: false })).may;
    expect(["person", "agent", "request", "replay", "publish"].map((p) => unheld(p as StartPath))).toEqual([
      false,
      false,
      true,
      true,
      true,
    ]);
  });

  it("D4: request keeps the policy's own sentence only when it is the Room's, else the Viewers' sentence", () => {
    expect(decideStart(base({ path: "request", policy: policyOf("room") })).refusal).toEqual({
      reason: "policy",
      sentence: START_FROM_ROOM,
    });
    expect(decideStart(base({ path: "request", role: "viewer" })).refusal?.sentence).toBe(VIEWERS_CANT_START);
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
      refusal: { reason: "viewer", sentence: VIEWERS_CANT_START },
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
    f: { local: boolean; heldHere: boolean; remote: boolean; ownThreads: boolean },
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
      case "agent":
        return person();
      case "request":
        if (role === "viewer") return no(VIEWERS_CANT_START);
        return role === "member" && room ? no(START_FROM_ROOM, true) : yes("owner");
      case "replay":
        if (role === "viewer") return no(VIEWERS_CANT_START);
        return role === "member" && room && !granted ? no(START_FROM_ROOM, true) : yes("owner");
      case "publish":
        if (role === "viewer") return no(VIEWERS_CANT_START);
        return role === "owner" || f.ownThreads ? yes("here") : no(OWN_THREADS_OFF);
    }
  }

  const paths: StartPath[] = ["person", "agent", "request", "replay", "publish"];
  const roles = ["owner", "member", "viewer", "unknown"] as const;
  const bools = [false, true];
  let cells = 0;

  it("role x startDucks x path x local x held x remote x ownThreads (x grant)", () => {
    for (const roleName of roles)
      for (const startDucks of ["room", "members"] as const)
        for (const path of paths)
          for (const local of bools)
            for (const heldHere of bools)
              for (const remote of bools)
                for (const ownThreads of bools)
                  for (const granted of bools) {
                    const role = roleName === "unknown" ? "viewer" : roleName;
                    const facts = { local, heldHere, remote, ownThreads };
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
    expect(cells).toBe(4 * 2 * 5 * 2 * 2 * 2 * 2 * 2);
  });

  it("ask: the Owner's Mac answering a request never runs a Member's Duck here", () => {
    expect(decideStart(base({ ownThreads: true, ask: true })).runsOn).not.toBe("here");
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
