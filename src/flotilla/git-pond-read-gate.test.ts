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
