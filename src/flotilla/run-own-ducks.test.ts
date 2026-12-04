import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { named } from "./named-account.test-fixture.js";
import { OWN_DUCKS_OFF } from "./permissions.js";
import { FlotillaService } from "./service.js";
import { ASK_OWNERS_MAC } from "./sentences.js";

// runOwnDucks (Beta, spec 26.1): the Pond policy and the ownDucks flag together decide whether a Member runs their own Duck.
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
  return new FlotillaService({ store: new RtdbRest(url), supportDir: dir, account: named(name), nest: name + "-mac" });
}

async function pond(gitRemote: string | null = "git@github.com:acme/site.git") {
  const A = mac("Sibhi");
  const B = mac("Aarav");
  const created = await A.createPond({ name: "Site", projectId: "p1", ...(gitRemote ? { gitRemote } : {}) });
  await admitMember(A, B, created.id, "member");
  return { A, B, id: created.id };
}

describe("runOwnDucks policy", () => {
  it("is signed into the Pond meta and reaches the Member's Mac; changing another setting keeps it", async () => {
    const { A, B, id } = await pond();
    await A.setPolicy(id, { runOwnDucks: "members" });
    await A.setPolicy(id, { reachDucks: "direct" });
    await B.refresh(id);
    expect((await B.view(id)).policy).toMatchObject({ reachDucks: "direct", runOwnDucks: "members" });
    expect((await B.view(id)).me.policy).toMatchObject({ runOwnDucks: "members" });
  });

  it("rejects an unknown value and a per-person one; an override of null takes it away", async () => {
    const { A, B, id } = await pond();
    await expect(A.setPolicy(id, { runOwnDucks: "all" })).rejects.toThrow(/Beta/);
    await expect(A.setPolicy(id, { overrides: { [B.me.id]: { runOwnDucks: "all" } } })).rejects.toThrow(/Beta/);
    await A.setPolicy(id, { overrides: { [B.me.id]: { runOwnDucks: "members" } } });
    expect((await A.view(id)).policy?.overrides?.[B.me.id]).toEqual({ runOwnDucks: "members" });
    await A.setPolicy(id, { overrides: { [B.me.id]: { runOwnDucks: null } } });
    expect((await A.view(id)).policy?.overrides).toBeUndefined();
  });

  it("a Pond whose policy never mentioned it is not rewritten with the field, and reads as off", async () => {
    const { A, id } = await pond();
    await A.setPolicy(id, { reachDucks: "direct" });
    const policy = (await A.view(id)).policy!;
    expect(policy).not.toHaveProperty("runOwnDucks");
    expect((await A.view(id)).me.policy?.runOwnDucks).toBe("off");
  });

  it("a Member runs their own Duck only with the flag on, the policy on Members and a Git Pond", async () => {
    const { A, B, id } = await pond();
    const { A: A2, B: B2, id: folder } = await pond(null);
    // Policy off, flag on: refused, and the sentence says Beta; me.can says the same and may be asked.
    process.env.SQUEAK_OWN_DUCKS = "on";
    await expect(B.assertCanStart(id)).rejects.toThrow(ASK_OWNERS_MAC);
    expect((await B.view(id)).me.can["run-own-duck"]).toBe(OWN_DUCKS_OFF);
    expect((await B.view(id)).me.askable).toContain("run-own-duck");
    // Policy on, flag off: refused.
    await A.setPolicy(id, { runOwnDucks: "members" });
    await B.refresh(id);
    delete process.env.SQUEAK_OWN_DUCKS;
    await expect(B.assertCanStart(id)).rejects.toThrow(ASK_OWNERS_MAC);
    expect((await B.view(id)).me.askable).not.toContain("run-own-duck");
    // Both on (through the deprecated alias too): allowed.
    process.env.SQUEAK_POND_OWN_THREADS = "on";
    await expect(B.assertCanStart(id)).resolves.toBeUndefined();
    expect(B.startAnswer(id).where).toBe("this-mac");
    expect((await B.view(id)).me.can["run-own-duck"]).toBe(true);
    // The Owner's Mac is never held back.
    await expect(A.assertCanStart(id)).resolves.toBeUndefined();
    // A folder Pond never, whatever the policy.
    await A2.setPolicy(folder, { runOwnDucks: "members" });
    await B2.refresh(folder);
    expect(B2.startAnswer(folder).where).not.toBe("this-mac");
    await expect(B2.assertCanStart(folder)).rejects.toThrow(ASK_OWNERS_MAC);
  });

  it("a per-person override lets one Member and not another", async () => {
    const { A, B, id } = await pond();
    process.env.SQUEAK_OWN_DUCKS = "on";
    await A.setPolicy(id, { overrides: { [B.me.id]: { runOwnDucks: "members" } } });
    await B.refresh(id);
    await expect(B.assertCanStart(id)).resolves.toBeUndefined();
    await A.setPolicy(id, { runOwnDucks: "members", overrides: { [B.me.id]: { runOwnDucks: "off" } } });
    await B.refresh(id);
    await expect(B.assertCanStart(id)).rejects.toThrow(ASK_OWNERS_MAC);
  });
});
