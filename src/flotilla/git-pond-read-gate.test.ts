import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { FlotillaBridge } from "./bridge.js";
import { FakeHost, session } from "./journey-support.js";
import { named } from "./named-account.test-fixture.js";
import { accessOfStanding, standingOf } from "./pond-standing.js";
import { FlotillaService } from "./service.js";
import type { PondPolicy } from "./permissions.js";
import type { Role } from "./types.js";

// 26.1b (#744): reading a Git Pond's code follows `effectivePolicy(person).runOwnDucks` and standing, not the `ownDucks`
// flag alone. accessOf, the diff gate, thread visibility and the directory's `access` all read `accessOfStanding`.
const REMOTE = "git@github.com:acme/site.git";

describe("accessOfStanding (pure, the one decision)", () => {
  const access = (role: string, flagOn: boolean, policy: PondPolicy, gitRemote: string | null, local = false) =>
    accessOfStanding(standingOf({ role, memberId: "M", policy, ownThreads: flagOn, local }), gitRemote);
  const on = { reachDucks: "room", startDucks: "room", runOwnDucks: "members" } as const;
  const off = { reachDucks: "room", startDucks: "room", runOwnDucks: "off" } as const;

  it("flag on with the policy off reads as remote, exactly as with the flag off", () => {
    expect(access("member", true, off, REMOTE)).toBe("remote");
    expect(access("member", false, off, REMOTE)).toBe("remote");
    expect(access("viewer", true, off, REMOTE)).toBe("remote");
  });

  it("a Member is git only with the flag AND the policy AND a Git remote", () => {
    expect(access("member", true, on, REMOTE)).toBe("git");
    expect(access("member", false, on, REMOTE)).toBe("remote");
    expect(access("member", true, on, null)).toBe("remote");
  });

  it("a per-person override wins both ways", () => {
    expect(access("member", true, { ...off, overrides: { M: { runOwnDucks: "members" } } }, REMOTE)).toBe("git");
    expect(access("member", true, { ...on, overrides: { M: { runOwnDucks: "off" } } }, REMOTE)).toBe("remote");
    expect(access("member", true, { ...on, overrides: { other: { runOwnDucks: "off" } } }, REMOTE)).toBe("git");
  });

  it("a Viewer is never git, the Owner is always owner, a folder Pond has no Git remote", () => {
    expect(access("viewer", true, on, REMOTE)).toBe("remote");
    expect(access("owner", false, off, REMOTE)).toBe("owner");
    expect(access("owner", true, on, null)).toBe("owner");
    expect(access("member", true, on, null)).toBe("remote");
  });

  it("a local Pond never holds anyone back; an unknown role is a Viewer", () => {
    expect(access("owner", false, off, null, true)).toBe("owner");
    expect(access("member", true, off, REMOTE, true)).toBe("git");
    expect(access("bogus", true, on, REMOTE)).toBe("remote");
  });
});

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
afterEach(() => {
  delete process.env.SQUEAK_OWN_DUCKS;
  delete process.env.SQUEAK_POND_OWN_THREADS;
});

function mac(name: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flotilla-"));
  dirs.push(dir);
  const service = new FlotillaService({
    store: new RtdbRest(url),
    supportDir: dir,
    account: named(name),
    nest: name + "-mac",
  });
  const host = new FakeHost();
  const bridge = new FlotillaBridge(service, host, { flushMs: 60_000 });
  bridge.start();
  return { service, host, bridge };
}

/** A Pond where the Owner has NOT allowed `runOwnDucks` (the default), a Member (or Viewer) already in. */
async function pond(role: Role = "member", gitRemote: string | null = REMOTE) {
  const A = mac("Sibhi");
  const B = mac("Aarav");
  const created = await A.service.createPond({ name: "Site", projectId: "p1", ...(gitRemote ? { gitRemote } : {}) });
  await admitMember(A.service, B.service, created.id, role);
  return { A, B, pondId: created.id };
}

const policy = async (x: Awaited<ReturnType<typeof pond>>, patch: Parameters<FlotillaService["setPolicy"]>[1]) => {
  await x.A.service.setPolicy(x.pondId, patch, { quiet: true });
  await x.B.service.refresh(x.pondId);
};

describe("the leak: ownDucks flag on, runOwnDucks off", () => {
  it("a Member's accessOf, directory access, diff request and the Owner's diff gate stay remote", async () => {
    const x = await pond();
    const { A, B, pondId } = x;
    A.host.sessions.set("a1", session("a1", { title: "Owner's" }));
    const thread = await A.bridge.share(pondId, "a1");
    process.env.SQUEAK_OWN_DUCKS = "on";
    expect(B.service.accessOf(pondId)).toBe("remote");
    expect((await B.service.directoryRecords()).find((r) => r.id === pondId)?.access).toBe("remote");
    await expect(B.service.requestDiff(pondId, thread.id)).rejects.toThrow(/remote pond/);
    // The Member asks while its own standing says git; then the Owner turns the policy off (flag still on).
    await policy(x, { runOwnDucks: "members" });
    await B.service.requestDiff(pondId, thread.id);
    await policy(x, { runOwnDucks: "off" });
    expect(await A.bridge.runCommands(pondId)).toEqual([
      expect.objectContaining({ ok: false, reason: expect.stringMatching(/remote pond/) }),
    ]);
  });

  it("policy on and flag on opens it; a per-person off closes it again; a per-person on opens it for one", async () => {
    const x = await pond();
    const { A, B, pondId } = x;
    process.env.SQUEAK_OWN_DUCKS = "on";
    await policy(x, { runOwnDucks: "members" });
    expect(B.service.accessOf(pondId)).toBe("git");
    expect((await B.service.directoryRecords()).find((r) => r.id === pondId)?.access).toBe("git");
    await policy(x, { overrides: { [B.service.me.id]: { runOwnDucks: "off" } } });
    expect(B.service.accessOf(pondId)).toBe("remote");
    expect((await B.service.directoryRecords()).find((r) => r.id === pondId)?.access).toBe("remote");
    await policy(x, { runOwnDucks: "off", overrides: { [B.service.me.id]: { runOwnDucks: "members" } } });
    expect(B.service.accessOf(pondId)).toBe("git");
    expect(A.service.accessOf(pondId)).toBe("owner");
    expect((await A.service.directoryRecords()).find((r) => r.id === pondId)?.access).toBe("owner");
    delete process.env.SQUEAK_OWN_DUCKS;
    expect(B.service.accessOf(pondId)).toBe("remote");
  });

  it("a Viewer is remote even with the flag and the policy on", async () => {
    const x = await pond("viewer");
    process.env.SQUEAK_OWN_DUCKS = "on";
    await policy(x, { runOwnDucks: "members" });
    expect(x.B.service.accessOf(x.pondId)).toBe("remote");
    await expect(x.B.service.requestDiff(x.pondId, "t1")).rejects.toThrow(/remote pond/);
  });

  it("a folder Pond (no Git remote) is remote for a Member whatever the flag and policy", async () => {
    const x = await pond("member", null);
    process.env.SQUEAK_OWN_DUCKS = "on";
    await policy(x, { runOwnDucks: "members" });
    expect(x.B.service.accessOf(x.pondId)).toBe("remote");
    expect((await x.B.service.directoryRecords()).find((r) => r.id === x.pondId)?.access).toBe("remote");
  });

  it("a Member's own-Mac thread is hidden from the Owner when their policy is off, flag on", async () => {
    const x = await pond();
    const { A, B, pondId } = x;
    process.env.SQUEAK_OWN_DUCKS = "on";
    await policy(x, { runOwnDucks: "members" });
    B.host.sessions.set("b1", session("b1", { title: "Aarav's thread" }));
    const own = await B.bridge.share(pondId, "b1", { mode: "own" });
    expect((await A.service.threads(pondId)).some((t) => t.id === own.id)).toBe(true);
    await policy(x, { overrides: { [B.service.me.id]: { runOwnDucks: "off" } } });
    expect((await A.service.threads(pondId)).some((t) => t.id === own.id)).toBe(false);
    expect((await B.service.threads(pondId)).some((t) => t.id === own.id)).toBe(false);
  });
});
