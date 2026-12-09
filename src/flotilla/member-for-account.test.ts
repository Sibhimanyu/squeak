// `FlotillaService.memberForAccount`: who a Squeak account is in a project's shared Pond, by account id (never email), for
// the Room's outside mirrors (a Cliq user linked to that account). Only a current Member counts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { FlotillaService } from "./service.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { named } from "./named-account.test-fixture.js";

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

function mac(name: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flotilla-member-acct-"));
  dirs.push(dir);
  return new FlotillaService({ store: new RtdbRest(url), supportDir: dir, account: named(name), nest: `${name}-mac` });
}

describe("memberForAccount", () => {
  it("finds a Member and a Viewer by account id, with the Pond's policy, and nobody else", async () => {
    const owner = mac("Sibhi");
    const pond = await owner.createPond({ name: "greenroom", projectId: "proj-greenroom" });
    const asha = await admitMember(owner, mac("Asha"), pond.id, "member", { id: "acct-asha" });
    const vik = await admitMember(owner, mac("Vik"), pond.id, "viewer", { id: "acct-vik" });
    const found = await owner.memberForAccount("proj-greenroom", "acct-asha");
    expect(found).toMatchObject({ memberId: asha.id, role: "member" });
    expect(found?.policy).toBeTruthy();
    // The Pond's own name for them (the mirror names their Cliq posts by it, never by Cliq's display name).
    expect(found?.name).toBeTruthy();
    expect(found?.name).toBe(asha.name);
    expect(await owner.memberForAccount("proj-greenroom", "acct-vik")).toMatchObject({
      memberId: vik.id,
      role: "viewer",
    });
    expect(await owner.memberForAccount("proj-greenroom", "acct-stranger")).toBeNull();
    // An email is never an account id.
    expect(await owner.memberForAccount("proj-greenroom", "asha@example.com")).toBeNull();
    // A project that is not a shared Pond has no Members here.
    expect(await owner.memberForAccount("proj-other", "acct-asha")).toBeNull();
  });

  it("stops finding a person once they are removed", async () => {
    const owner = mac("Sibhi");
    const pond = await owner.createPond({ name: "greenroom", projectId: "proj-gone" });
    await admitMember(owner, mac("Asha"), pond.id, "member", { id: "acct-asha" });
    expect(await owner.memberForAccount("proj-gone", "acct-asha")).not.toBeNull();
    await owner.membership.applyAccountGone(pond.id, "acct-asha", "removed");
    expect(await owner.memberForAccount("proj-gone", "acct-asha")).toBeNull();
  });
});
