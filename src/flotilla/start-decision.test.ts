import { describe, expect, it } from "vitest";

import { START_FROM_ROOM, VIEWERS_CANT_START, type PondPolicy } from "../shared/pond-policy.js";
import { OWN_THREADS_OFF } from "./sentences.js";
import { decideStart, NO_PROJECT_HERE, type StartInput, type StartPath } from "./start-decision.js";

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
});
