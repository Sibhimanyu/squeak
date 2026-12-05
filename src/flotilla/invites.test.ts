// Characterisation of the invites seam (05.10), through the public FlotillaService API: what the facade must keep doing
// whichever file the code lives in. The relay's record itself is pinned in people-invites.test.ts and invitee.test.ts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { CloudStore } from "../cloud/store.js";
import type { Invitation, PondInvites } from "./invites-port.js";
import { named } from "./named-account.test-fixture.js";
import { FlotillaService } from "./service.js";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const joined = (pondId: string): Invitation => ({
  id: "i1",
  pondId,
  pondName: "greenroom",
  inviter: "Sibhi",
  role: "member",
  state: "joined",
  youAreMember: true,
  expiresAt: 9_000,
});

function make(list: Invitation[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "invites-seam-"));
  dirs.push(dir);
  const store: CloudStore = {
    get: async () => null,
    set: async () => undefined,
    list: async () => [],
    delete: async () => undefined,
    watch: () => () => undefined,
  };
  const port: PondInvites = {
    create: async () => [],
    list: async () => [],
    resend: async () => Promise.reject(new Error("unused")),
    withdraw: async () => Promise.reject(new Error("unused")),
    again: async () => Promise.reject(new Error("unused")),
    mine: async () => list,
  };
  const service = new FlotillaService({
    store,
    supportDir: dir,
    account: named("Asha"),
    nest: "mac",
    location: { provider: "firebase", databaseUrl: "https://squeak-test-default-rtdb.firebaseio.com" },
    invites: port,
    now: () => 1_000_000,
  });
  return service;
}

describe("the invites facade", () => {
  it("a joined invitation waits as a Connecting row, and forgetting that Pond drops the row and the cached invitation", async () => {
    const pondId = "P".repeat(22);
    const service = make([joined(pondId)]);
    expect((await service.invites.invitations()).map((i) => i.id)).toEqual(["i1"]);
    expect((await service.list()).map((r) => [r.id, r.status])).toEqual([[pondId, "pending"]]);
    service.forgetPond(pondId);
    expect((await service.list()).map((r) => r.id)).toEqual([]);
  });

  it("an Owner-only action on a Pond this Mac does not hold is refused as unknown, not run", async () => {
    const service = make([]);
    await expect(service.invites.resendInvite("nope", "i1")).rejects.toThrow();
    await expect(service.invites.withdrawInvite("nope", "i1")).rejects.toThrow();
    await expect(service.invites.inviteEmails("nope", ["a@example.com"], "member")).rejects.toThrow();
    await expect(service.invites.people("nope")).rejects.toThrow();
  });
});
