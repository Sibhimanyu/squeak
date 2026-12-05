// Characterisation of the Membership cluster (05.10b): removeMember, changeRole, rotateKey, tokenFor, the device-request
// pass and the account-level leave, pinned through FlotillaService's public names so the move out of service.ts cannot
// change them. (leave-remove, service, roles and account-members.relay pin the rest of the same cluster.)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { RelayRefused } from "./relay.js";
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

function mac(name: string, relay?: unknown) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flotilla-membership-"));
  dirs.push(dir);
  const service = new FlotillaService({
    store: new RtdbRest(url),
    supportDir: dir,
    account: named(name),
    nest: name + "-mac",
    ...(relay ? { relay: relay as never } : {}),
  });
  return { dir, service };
}

interface Inside {
  pondsFile: { data: { ponds: Record<string, { keys: Record<string, string>; current: number }> } };
  pond(id: string): unknown;
  membership: {
    tokenFor(pond: unknown, member: unknown): Promise<unknown>;
    adoptDeviceRequests(pond: unknown): Promise<void>;
  };
}
const inside = (s: FlotillaService): Inside => s as unknown as Inside;

async function two() {
  const A = mac("Sibhi");
  const B = mac("Asha");
  const pond = await A.service.createPond({ name: "greenroom", projectId: "proj-gr" });
  const asha = await admitMember(A.service, B.service, pond.id, "member", { id: "acct-asha" });
  return { A, B, pond, asha };
}
const keyOf = (s: FlotillaService, id: string) => inside(s).pondsFile.data.ponds[id]!;

describe("removeMember", () => {
  it("drops the member, bumps the key version once, says it in the Room, and the member reads removed", async () => {
    const { A, B, pond, asha } = await two();
    const before = keyOf(A.service, pond.id).current;
    const lines: string[] = [];
    A.service.on("line", (_id, r) => lines.push(r.text));
    const rotated: string[] = [];
    A.service.on("rotated", (id) => rotated.push(id));
    await A.service.membership.removeMember(pond.id, asha.id);
    expect((await A.service.view(pond.id)).members.map((m) => m.name)).toEqual(["Sibhi"]);
    expect(keyOf(A.service, pond.id).current).toBe(before + 1);
    expect(Object.keys(keyOf(A.service, pond.id).keys)).toContain(String(before + 1));
    expect(rotated).toEqual([pond.id]);
    expect(lines).toEqual(["removed Asha"]);
    expect(A.service.authorStanding("proj-gr", asha.id)).toBe("left");
    await B.service.refresh(pond.id).catch(() => undefined);
    expect((await B.service.list()).find((p) => p.id === pond.id)?.status).toBe("removed");
  });

  it("refuses a stranger with 404, the Owner themselves, and a Member asking", async () => {
    const { A, B, pond, asha } = await two();
    await expect(A.service.membership.removeMember(pond.id, "nobody")).rejects.toMatchObject({ status: 404 });
    await expect(A.service.membership.removeMember(pond.id, A.service.me.id)).rejects.toThrow(
      /cannot remove themselves/,
    );
    await expect(B.service.membership.removeMember(pond.id, asha.id)).rejects.toThrow(/Only an owner/);
  });

  it("two presses at once join one removal: one rotation", async () => {
    const { A, pond, asha } = await two();
    const before = keyOf(A.service, pond.id).current;
    const first = A.service.membership.removeMember(pond.id, asha.id);
    expect(A.service.membership.isRemoving(pond.id, asha.id)).toBe(true);
    await Promise.all([first, A.service.membership.removeMember(pond.id, asha.id)]);
    expect(A.service.membership.isRemoving(pond.id, asha.id)).toBe(false);
    expect(keyOf(A.service, pond.id).current).toBe(before + 1);
  });
});

describe("changeRole", () => {
  it("re-signs the member document with the new role, keeps the key, says it, and is a no-op for the same role", async () => {
    const { A, pond, asha } = await two();
    const before = keyOf(A.service, pond.id).current;
    const lines: string[] = [];
    A.service.on("line", (_id, r) => lines.push(r.text));
    await A.service.membership.changeRole(pond.id, asha.id, "viewer");
    expect((await A.service.view(pond.id)).members.find((m) => m.id === asha.id)?.role).toBe("viewer");
    expect(keyOf(A.service, pond.id).current).toBe(before);
    expect(lines).toEqual(["made Asha a viewer"]);
    await A.service.membership.changeRole(pond.id, asha.id, "viewer");
    expect(lines).toHaveLength(1);
  });

  it("refuses owner as a role, the Owner's own role, a missing member, a Member asking, and a local pond", async () => {
    const { A, B, pond, asha } = await two();
    await expect(A.service.membership.changeRole(pond.id, asha.id, "owner" as never)).rejects.toThrow(
      /member or viewer/,
    );
    await expect(A.service.membership.changeRole(pond.id, A.service.me.id, "viewer")).rejects.toThrow(
      /can't be changed/,
    );
    await expect(A.service.membership.changeRole(pond.id, "nobody", "viewer")).rejects.toMatchObject({ status: 404 });
    await expect(B.service.membership.changeRole(pond.id, asha.id, "viewer")).rejects.toThrow(/Only an owner/);
    const local = A.service.ensureLocalPond({ name: "solo", projectId: "p-solo" });
    await expect(A.service.membership.changeRole(local.id, asha.id, "viewer")).rejects.toMatchObject({ status: 409 });
  });
});

describe("rotateKey and tokenFor", () => {
  it("rotateKey seals the new version to every member; a Member cannot rotate; there is no token without a relay", async () => {
    const { A, B, pond, asha } = await two();
    const before = keyOf(A.service, pond.id).current;
    await expect(B.service.membership.rotateKey(pond.id)).rejects.toMatchObject({ status: 403 });
    await A.service.membership.rotateKey(pond.id);
    expect(keyOf(A.service, pond.id).current).toBe(before + 1);
    await B.service.refresh(pond.id);
    expect(keyOf(B.service, pond.id).current).toBe(before + 1);
    expect(keyOf(B.service, pond.id).keys).toEqual(keyOf(A.service, pond.id).keys);
    expect(await inside(A.service).membership.tokenFor(inside(A.service).pond(pond.id), asha)).toBeUndefined();
  });

  it("rotateKey on a local pond is refused with 409", async () => {
    const { A } = await two();
    const local = A.service.ensureLocalPond({ name: "solo2", projectId: "p-solo2" });
    await expect(A.service.membership.rotateKey(local.id)).rejects.toMatchObject({ status: 409 });
  });
});

describe("the device-request pass and the account-level leave", () => {
  it("adoptDeviceRequests does nothing on a pond without a Catalyst relay", async () => {
    const { A, pond } = await two();
    await expect(
      inside(A.service).membership.adoptDeviceRequests(inside(A.service).pond(pond.id)),
    ).resolves.toBeUndefined();
  });

  it("leave: the account-level leave is asked first; 503 keeps the member in with one sentence", async () => {
    const A = mac("Sibhi");
    const pond = await A.service.createPond({ name: "gr", projectId: "p-gr2" });
    let down = true;
    const calls: string[] = [];
    const B = mac("Asha", {
      leaveAccountPond: async (id: string) => {
        calls.push(id);
        if (down) throw new RelayRefused(503);
      },
    });
    await admitMember(A.service, B.service, pond.id, "member");
    await B.service.refresh(pond.id);
    await expect(B.service.membership.leave(pond.id)).rejects.toMatchObject({ status: 503 });
    expect((await B.service.list()).map((p) => p.id)).toContain(pond.id);
    down = false;
    await B.service.membership.leave(pond.id);
    expect(calls).toEqual([pond.id, pond.id]);
    expect((await B.service.list()).map((p) => p.id)).not.toContain(pond.id);
  });
});
