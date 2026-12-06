import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { START_FROM_ROOM, TALK_IN_ROOM, VIEWERS_CANT_START } from "../shared/pond-policy.js";
import type { PondPolicy } from "../shared/pond-policy.js";
import { FlotillaService } from "./service.js";
import { named } from "./named-account.test-fixture.js";

interface PondRecord {
  role: string;
  gitRemote?: string;
  local?: boolean;
  policy?: PondPolicy;
  threads: Record<string, unknown>;
}

function make() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "duck-start-"));
  const service = new FlotillaService({ store: null, supportDir: dir, account: named("Me"), nest: "mac" });
  const pond = service.ensureLocalPond({ name: "Alpha", projectId: "p1" });
  const record = (service as unknown as { pondsFile: { data: { ponds: Record<string, PondRecord> } } }).pondsFile.data
    .ponds[pond.id]!;
  return { service, record };
}

describe("duckMayStart: a Duck's start_chat asks the Pond policy (spec 22.4)", () => {
  it("a project with no Pond record is the Owner's own: allowed", () => {
    const { service } = make();
    expect(service.duckMayStart("no-such-project", "s1")).toEqual({ ok: true });
  });

  it("the Owner's own Duck may start another, local or shared", () => {
    const { service, record } = make();
    expect(service.duckMayStart("p1", "s1")).toEqual({ ok: true });
    record.local = false;
    record.policy = { reachDucks: "room", startDucks: "room" };
    expect(service.duckMayStart("p1", "s1")).toEqual({ ok: true });
  });

  it("a Duck a Member asked for acts as that Member: refused under Room-first with the policy's sentence", () => {
    const { service, record } = make();
    record.local = false;
    record.policy = { reachDucks: "room", startDucks: "room" };
    record.threads.t1 = { sessionId: "s1", requester: { memberId: "m1", requestId: "r1" } };
    expect(service.duckMayStart("p1", "s1")).toEqual({ ok: false, sentence: START_FROM_ROOM });
    // The Owner's own Duck in the same Pond is untouched.
    expect(service.duckMayStart("p1", "s2")).toEqual({ ok: true });
    // Members may start: the Member's Duck may too.
    record.policy = { reachDucks: "room", startDucks: "members" };
    expect(service.duckMayStart("p1", "s1")).toEqual({ ok: true });
  });

  it("a Duck on a Viewer's Mac says the Viewer sentence", () => {
    const { service, record } = make();
    record.local = false;
    record.role = "viewer";
    expect(service.duckMayStart("p1", "s1")).toEqual({ ok: false, sentence: VIEWERS_CANT_START });
  });

  describe("D2: an agent acts with the full standing of the person whose chat started it", () => {
    afterEach(() => {
      delete process.env.SQUEAK_OWN_DUCKS;
    });
    const ownMac = (record: PondRecord) => {
      record.local = false;
      record.gitRemote = "git@github.com:a/s.git";
      record.policy = { reachDucks: "room", startDucks: "room", runOwnDucks: "members" };
    };

    it("a Member's Duck on their own Mac (own-Mac counted) may start under Room-first; without the flag it may not", () => {
      const { service, record } = make();
      record.role = "member";
      ownMac(record);
      expect(service.duckMayStart("p1", "s1")).toEqual({ ok: false, sentence: START_FROM_ROOM });
      process.env.SQUEAK_OWN_DUCKS = "on";
      expect(service.duckMayStart("p1", "s1")).toEqual({ ok: true });
    });

    it("a Duck a Member asked for counts that Member's own-Mac standing, not the Owner's", () => {
      const { service, record } = make();
      ownMac(record);
      record.threads.t1 = { sessionId: "s1", requester: { memberId: "m1", requestId: "r1" } };
      expect(service.duckMayStart("p1", "s1")).toEqual({ ok: false, sentence: START_FROM_ROOM });
      process.env.SQUEAK_OWN_DUCKS = "on";
      expect(service.duckMayStart("p1", "s1")).toEqual({ ok: true });
      // Another Member's override does not lift this one.
      record.policy = { reachDucks: "room", startDucks: "room", overrides: { other: { runOwnDucks: "members" } } };
      expect(service.duckMayStart("p1", "s1")).toEqual({ ok: false, sentence: START_FROM_ROOM });
    });

    it("a Member's Duck in a local Pond runs here, so it may start whatever the policy says", () => {
      const { service, record } = make();
      record.role = "member";
      record.policy = { reachDucks: "room", startDucks: "room" };
      expect(record.local).toBe(true);
      expect(service.duckMayStart("p1", "s1")).toEqual({ ok: true });
    });

    it("a runsOn owner answer is a yes for an agent (it runs here and creates the child here)", () => {
      const { service, record } = make();
      record.local = false;
      record.policy = { reachDucks: "room", startDucks: "members" };
      record.threads.t1 = { sessionId: "s1", requester: { memberId: "m1", requestId: "r1" } };
      const id = (service as unknown as { registry: { ofProject(p: string): { id: string } } }).registry.ofProject(
        "p1",
      ).id;
      expect(service.startAnswer(id, { id: "m1", role: "member" }).where).toBe("owner");
      expect(service.duckMayStart("p1", "s1")).toEqual({ ok: true });
    });

    it("a Viewer, and a Member's Duck asked for by a Viewer's Mac, keep the Viewer sentence", () => {
      const { service, record } = make();
      record.local = false;
      record.role = "viewer";
      ownMac(record);
      process.env.SQUEAK_OWN_DUCKS = "on";
      expect(service.duckMayStart("p1", "s1")).toEqual({ ok: false, sentence: VIEWERS_CANT_START });
    });
  });
});

describe("duckMayMessage: the Room's thread panel asks the same verdict as a direct message (message-duck)", () => {
  it("is allowed for the Owner and for a project with no Pond record", () => {
    const { service, record } = make();
    expect(service.duckMayMessage("no-such-project")).toBe(true);
    record.local = false;
    record.policy = { reachDucks: "room", startDucks: "room" };
    expect(service.duckMayMessage("p1")).toBe(true);
  });

  it("refuses a Member under Room-first with the policy's sentence, and lets them under direct", () => {
    const { service, record } = make();
    record.local = false;
    record.role = "member";
    record.policy = { reachDucks: "room", startDucks: "room" };
    expect(service.duckMayMessage("p1")).toBe(TALK_IN_ROOM);
    record.policy = { reachDucks: "direct", startDucks: "room" };
    expect(service.duckMayMessage("p1")).toBe(true);
  });

  it("refuses a Viewer", () => {
    const { service, record } = make();
    record.local = false;
    record.role = "viewer";
    expect(service.duckMayMessage("p1")).toBe("viewers only watch");
  });
});
