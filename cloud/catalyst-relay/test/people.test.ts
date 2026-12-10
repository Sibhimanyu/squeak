import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const { createPeople, PeopleError, encodeText, decodeText, MAX_MEMBERS } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const schema = require(`${fn}people-schema.json`);

const POND = "P".repeat(22);
const make = (t = 1000) => {
  const clock = { t };
  const tables = createMemoryTables(schema);
  const people = createPeople({ tables, now: () => clock.t });
  return { people, tables, clock };
};
const code = async (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: any) => e.code,
  );

describe("accounts, devices, push tokens", () => {
  it("keeps the name sign-in gave and updates it, one row per account", async () => {
    const { people, clock } = make();
    await people.upsertAccount({ userId: "u1", email: "Sibhi@Example.com ", name: "Sibhi" });
    clock.t = 2000;
    await people.upsertAccount({ userId: "u1", email: "sibhi@example.com", name: "Sibhi M" });
    expect(await people.getAccount("u1")).toMatchObject({
      userId: "u1",
      email: "sibhi@example.com",
      name: "Sibhi M",
      createdAt: 1000,
      updatedAt: 2000,
    });
    expect((await people.accountByEmail("SIBHI@example.com"))?.userId).toBe("u1");
    expect(await people.getAccount("nobody")).toBeNull();
  });

  it("registers a device once, lists a person's devices, and refuses another account's device id", async () => {
    const { people } = make();
    await people.addDevice({ deviceId: "d1", userId: "u1", name: "Mac", kind: "mac", publicKey: "pk" });
    await people.addDevice({ deviceId: "d1", userId: "u1", name: "Mac mini", kind: "mac", publicKey: "pk" });
    await people.addDevice({ deviceId: "d2", userId: "u1", name: "Phone", kind: "ios", publicKey: "pk2" });
    expect((await people.devicesOf("u1")).map((d: any) => [d.deviceId, d.name]).sort()).toEqual([
      ["d1", "Mac mini"],
      ["d2", "Phone"],
    ]);
    expect(await code(people.addDevice({ deviceId: "d1", userId: "u2", name: "x", kind: "mac", publicKey: "k" }))).toBe(
      "device-taken",
    );
    expect(
      await code(people.addDevice({ deviceId: "d9", userId: "u1", name: "x", kind: "fridge", publicKey: "k" })),
    ).toBe("invalid");
    await people.removeDevice("d1");
    expect((await people.devicesOf("u1")).map((d: any) => d.deviceId)).toEqual(["d2"]);
  });
});

describe("ponds and memberships", () => {
  it("refuses a duplicate membership", async () => {
    const { people } = make();
    await people.createPond({ pondId: POND, ownerUserId: "u1", name: "P" });
    await people.addMember({ pondId: POND, userId: "u2", role: "member" });
    expect(await code(people.addMember({ pondId: POND, userId: "u2", role: "viewer" }))).toBe("already-member");
    expect(await code(people.addMember({ pondId: POND, userId: "u1", role: "member" }))).toBe("already-member");
    expect((await people.membersOf(POND)).length).toBe(2);
  });

  it("refuses the eleventh person even when the adds race", async () => {
    const { people } = make();
    await people.createPond({ pondId: POND, ownerUserId: "u0", name: "P" });
    const results = await Promise.all(
      Array.from({ length: 14 }, (_, i) =>
        code(people.addMember({ pondId: POND, userId: `u${i + 1}`, role: "member" })),
      ),
    );
    expect(results.filter((r) => r === "ok").length).toBe(MAX_MEMBERS - 1);
    expect(results.filter((r) => r === "pond-full").length).toBe(14 - (MAX_MEMBERS - 1));
    expect((await people.membersOf(POND)).length).toBe(MAX_MEMBERS);
  });

  it("frees the slot when someone leaves, keeps who and when, and lets them come back", async () => {
    const { people, clock } = make();
    await people.createPond({ pondId: POND, ownerUserId: "u0", name: "P" });
    for (let i = 1; i < MAX_MEMBERS; i++) await people.addMember({ pondId: POND, userId: `u${i}`, role: "member" });
    expect(await code(people.addMember({ pondId: POND, userId: "late", role: "member" }))).toBe("pond-full");
    clock.t = 5000;
    await people.removeMember({ pondId: POND, userId: "u3", reason: "left" });
    expect(await people.isMember(POND, "u3")).toBe(false);
    expect((await people.membershipOf(POND, "u3"))?.leftAt).toBe(5000);
    expect(await code(people.addMember({ pondId: POND, userId: "late", role: "member" }))).toBe("ok");
    // The one who left is not blocked by the unique rule: it reopens their own row, if there is room.
    expect(await code(people.addMember({ pondId: POND, userId: "u3", role: "viewer" }))).toBe("pond-full");
    await people.removeMember({ pondId: POND, userId: "u4", reason: "removed" });
    expect(await code(people.addMember({ pondId: POND, userId: "u3", role: "viewer" }))).toBe("ok");
    expect((await people.membershipOf(POND, "u3")) as any).toMatchObject({ role: "viewer", leftAt: 0 });
  });

  it("never removes the Owner, and says nothing of strangers", async () => {
    const { people } = make();
    await people.createPond({ pondId: POND, ownerUserId: "u1", name: "P" });
    expect(await code(people.removeMember({ pondId: POND, userId: "u1", reason: "left" }))).toBe("owner");
    expect(await code(people.removeMember({ pondId: POND, userId: "nobody", reason: "left" }))).toBe("not-member");
    expect(await people.isMember(POND, "nobody")).toBe(false);
  });
});

describe("invites", () => {
  const inv = (over: Record<string, unknown> = {}) => ({
    inviteId: "i1",
    pondId: POND,
    email: "Bea@Example.com",
    role: "member",
    invitedBy: "u1",
    expiresAt: 10_000,
    ...over,
  });

  it("refuses a second pending invite for the same address in the same Pond, in any letter case", async () => {
    const { people } = make();
    await people.createPond({ pondId: POND, ownerUserId: "u1", name: "P" });
    await people.createInvite(inv());
    expect(await code(people.createInvite(inv({ inviteId: "i2", email: " bea@example.com" })))).toBe("invite-pending");
    // Another address, or the same address in another Pond, is fine.
    expect(await code(people.createInvite(inv({ inviteId: "i3", email: "cy@example.com" })))).toBe("ok");
    await people.createPond({ pondId: "Q".repeat(22), ownerUserId: "u1", name: "Q" });
    expect(await code(people.createInvite(inv({ inviteId: "i4", pondId: "Q".repeat(22) })))).toBe("ok");
    expect([(await people.getInvite("i1"))?.state, (await people.getInvite("i3"))?.state]).toEqual([
      "pending",
      "pending",
    ]);
  });

  it("frees the address when the invite is settled, and settles only a pending one", async () => {
    const { people, clock } = make();
    await people.createPond({ pondId: POND, ownerUserId: "u1", name: "P" });
    await people.createInvite(inv());
    clock.t = 2000;
    await people.settleInvite("i1", "declined");
    expect(await people.getInvite("i1")).toMatchObject({ state: "declined", settledAt: 2000 });
    expect(await code(people.settleInvite("i1", "joined"))).toBe("not-pending");
    expect(await code(people.settleInvite("i1", "pending"))).toBe("invalid");
    expect(await code(people.createInvite(inv({ inviteId: "i2" })))).toBe("ok");
    expect(await code(people.settleInvite("ghost", "withdrawn"))).toBe("no-invite");
  });
});
