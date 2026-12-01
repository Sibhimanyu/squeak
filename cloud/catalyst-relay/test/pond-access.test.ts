/* eslint-disable @typescript-eslint/no-explicit-any -- the relay is untyped CommonJS */
// pond-access.js owns the leaving transitions (02.8a): each runs from every starting state, and a retry leaves every store
// (people tables, the acctponds pointer, revoked/<pond>, the devreqs notes) exactly as the first run did.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const { createPondAccess, pointerOf } = require(`${fn}pond-access.js`);
const { createPeople } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const scoped = require(`${fn}scoped.js`);
const schema = require(`${fn}people-schema.json`);

const POND = "P".repeat(32);
const OWNER = "u-sam";
const USER = "u-asha";
const DEVICE = "dev-asha-phone";

type State = "member" | "viewer" | "left" | "removed" | "deleted" | "never";

async function world(state: State) {
  const rows = new Map<string, string>();
  const k = (pk: string, doc: string) => `${pk}\u0000${doc}`;
  const store = {
    get: async (pk: string, doc: string) => rows.get(k(pk, doc)) ?? null,
    put: async (pk: string, doc: string, json: string) => void rows.set(k(pk, doc), json),
    del: async (pk: string, doc: string) => void rows.delete(k(pk, doc)),
    list: async (pk: string) =>
      [...rows]
        .filter(([key]) => key.startsWith(`${pk}\u0000`))
        .map(([key, json]) => ({ doc: key.split("\u0000")[1]!, json })),
  };
  const tables = createMemoryTables(schema);
  const people = createPeople({ tables });
  const notices: string[] = [];
  const access = createPondAccess({
    store,
    people,
    scoped,
    publishNotice: async (pk: string, doc: string) => void notices.push(`${pk}/${doc}`),
  });
  await people.upsertAccount({ userId: OWNER, email: "sam@example.com", name: "Sam" });
  await people.upsertAccount({ userId: USER, email: "asha@example.com", name: "Asha" });
  await people.createPond({ pondId: POND, ownerUserId: OWNER, name: "Greenroom" });
  await people.addDevice({ deviceId: DEVICE, userId: USER, name: "Phone", kind: "ios", publicKey: "pk" });
  if (state !== "never") {
    const role = state === "viewer" ? "viewer" : "member";
    await people.addMember({ pondId: POND, userId: USER, role });
    await store.put(
      `acctponds/${USER}`,
      POND,
      JSON.stringify({ v: 1, ownerKey: "owner-key", name: "Greenroom", role }),
    );
  }
  if (state === "left") await access.leave(POND, USER);
  if (state === "removed") await access.remove(POND, USER);
  if (state === "deleted") await access.deletePond(POND, OWNER);
  // Times differ between runs of the same transition; what is compared is which rows exist and what they say.
  const snapshot = async () => {
    const stable = (json: string) =>
      JSON.stringify(JSON.parse(json), (key, v) => (/^(at|leftAt|deletedAt)$/.test(key) ? 0 : v));
    return {
      rows: [...rows].map(([key, json]) => [key, stable(json)]).sort(),
      members: (await tables.select("people_memberships", "pondId", POND))
        .map((r: any) => ({ ...r, leftAt: r.leftAt ? 1 : 0 }))
        .sort((a: any, b: any) => (a.memberKey < b.memberKey ? -1 : 1)),
    };
  };
  return { rows, access, snapshot, notices, people };
}

const transitions: Record<string, (a: any) => Promise<unknown>> = {
  leave: (a) => a.leave(POND, USER),
  remove: (a) => a.remove(POND, USER),
  removeFromIndex: (a) => a.removeFromIndex(POND, USER),
  revoke: (a) => a.revoke(POND, USER),
  deletePond: (a) => a.deletePond(POND, OWNER),
};
const states: State[] = ["member", "viewer", "left", "removed", "deleted", "never"];

describe("every leaving transition from every starting state is idempotent", () => {
  for (const [name, run] of Object.entries(transitions)) {
    for (const state of states) {
      it(`${name} from ${state}: a retry leaves the stores as the first run did`, async () => {
        const w = await world(state);
        await run(w.access).catch(() => undefined);
        const once = await w.snapshot();
        const noticesOnce = w.notices.length;
        await run(w.access).catch(() => undefined);
        expect(await w.snapshot()).toEqual(once);
        expect(w.notices.length).toBe(noticesOnce);
      });
    }
  }
});

describe("leave", () => {
  it("twice: the tables, the acctponds pointer and the one note are as once", async () => {
    const w = await world("member");
    expect(await w.access.leave(POND, USER)).toBe("ok");
    const row = w.rows.get(`acctponds/${USER}\u0000${POND}`);
    const leaveNote = w.rows.get(`channels/${POND}/devreqs\u0000pn-leave-${USER}`);
    expect(JSON.parse(row!).left).toBe(true);
    expect(await w.access.leave(POND, USER)).toBe("ok");
    expect(w.rows.get(`acctponds/${USER}\u0000${POND}`)).toBe(row);
    expect(w.rows.get(`channels/${POND}/devreqs\u0000pn-leave-${USER}`)).toBe(leaveNote);
    expect(await w.people.isMember(POND, USER)).toBe(false);
    expect(w.notices).toEqual([`channels/${POND}/devreqs/pn-leave-${USER}`]);
  });

  it("answers pond when never listed or a member, owner for the Owner", async () => {
    expect(await (await world("never")).access.leave(POND, USER)).toBe("pond");
    expect(await (await world("member")).access.leave(POND, OWNER)).toBe("owner");
  });
});

describe("remove then revoke", () => {
  it("leaves revoked/<pond> and the devreqs note exactly once, however often they run", async () => {
    const w = await world("member");
    for (let i = 0; i < 3; i++) {
      await w.access.remove(POND, USER);
      await w.access.revoke(POND, USER);
    }
    const revoked = [...w.rows.keys()].filter((key) => key.startsWith(`revoked/${POND}\u0000`));
    expect(revoked).toEqual([`revoked/${POND}\u0000${DEVICE}`]);
    const notes = [...w.rows.keys()].filter((key) => key.includes(`channels/${POND}/devreqs\u0000pn-`));
    expect(notes).toEqual([`channels/${POND}/devreqs\u0000pn-remove-${USER}`]);
    expect(w.notices).toEqual([`channels/${POND}/devreqs/pn-remove-${USER}`]);
  });
});

describe("restore", () => {
  it("lets the devices back in and withdraws the leave and remove notes", async () => {
    const w = await world("member");
    await w.access.leave(POND, USER);
    await w.access.restore(POND, USER);
    expect([...w.rows.keys()].filter((key) => key.startsWith("revoked/"))).toEqual([]);
    expect([...w.rows.keys()].filter((key) => key.includes("pn-"))).toEqual([]);
  });
});

// ---- entering transitions (02.8b) ----

const OWNER_PERSON = { userId: OWNER, email: "sam@example.com", name: "Sam" };
const ASHA = { userId: USER, email: "asha@example.com", name: "Asha" };
let inviteCount = 0;
const fresh = () => ({ newInviteId: () => `inv-${++inviteCount}`, expiresAt: Date.now() + 86_400_000 });
const inviteOf = async (w: Awaited<ReturnType<typeof world>>, role = "member") => {
  const { results } = await w.people.invite(OWNER_PERSON, POND, {
    emails: ["asha@example.com"],
    role,
    pondName: "Greenroom",
    ...fresh(),
  });
  return results[0].invitation.inviteId as string;
};

describe("join, from every starting state", () => {
  const starts = ["fresh", "left", "removed", "declined"] as const;
  for (const start of starts) {
    it(`${start}: the tables and the pointer agree afterwards, and a retried join is a no-op`, async () => {
      const w = await world(start === "left" || start === "removed" ? start : "never");
      let id = await inviteOf(w);
      if (start === "declined") {
        await w.access.decline(ASHA, id);
        await expect(w.access.join(ASHA, id)).rejects.toMatchObject({ code: "was-declined" });
        expect(await w.people.isMember(POND, USER)).toBe(false);
        id = (await w.people.again(OWNER_PERSON, POND, id, fresh())).invitation.inviteId;
      }
      const first = await w.access.join(ASHA, id);
      expect(first.pond).toEqual({ pondId: POND, name: "Greenroom" });
      expect(await w.people.isMember(POND, USER)).toBe(true);
      // A removal or a leave left refusals and a note: the join lets the account back in.
      expect([...w.rows.keys()].filter((key) => key.startsWith("revoked/"))).toEqual([]);
      expect([...w.rows.keys()].filter((key) => key.includes("devreqs") && key.includes("pn-"))).toEqual([]);
      const once = await w.snapshot();
      const noticesOnce = w.notices.length;
      await w.access.join(ASHA, id);
      expect(await w.snapshot()).toEqual(once);
      expect(w.notices.length).toBe(noticesOnce);
    });
  }
});

describe("addToIndex (the Mac's add)", () => {
  const info = {
    ownerKey: "owner-key",
    name: "Greenroom",
    ownerName: "Sam",
    ownerUserId: OWNER,
    roles: { [USER]: "viewer" },
  };
  it("writes the pointer and follows the role into the tables; twice is once", async () => {
    const w = await world("member");
    await w.access.addToIndex(POND, [USER], info);
    const row = w.rows.get(`acctponds/${USER}\u0000${POND}`)!;
    expect(JSON.parse(row)).toEqual({ v: 1, ownerKey: "owner-key", at: expect.any(Number) });
    expect(await w.people.getPond(POND)).toMatchObject({ name: "Greenroom", ownerName: "Sam" });
    expect((await w.people.membershipOf(POND, USER)).role).toBe("viewer");
    const once = await w.snapshot();
    await w.access.addToIndex(POND, [USER, USER], info);
    expect(await w.snapshot()).toEqual(once);
    expect(w.rows.get(`acctponds/${USER}\u0000${POND}`)).toBe(row);
  });

  it("a fresh add clears the left marker", async () => {
    const w = await world("left");
    await w.access.addToIndex(POND, [USER], info);
    expect(JSON.parse(w.rows.get(`acctponds/${USER}\u0000${POND}`)!).left).toBeUndefined();
  });
});

describe("setRole", () => {
  it("member to viewer to viewer is one change: tables, one note", async () => {
    const w = await world("member");
    await w.access.setRole(POND, USER, "viewer");
    const once = await w.snapshot();
    const noticesOnce = w.notices.length;
    expect(noticesOnce).toBe(1);
    await w.access.setRole(POND, USER, "viewer");
    expect(await w.snapshot()).toEqual(once);
    expect(w.notices.length).toBe(noticesOnce);
    expect((await w.people.membershipOf(POND, USER)).role).toBe("viewer");
    expect(JSON.parse(w.rows.get(`acctponds/${USER}\u0000${POND}`)!).role).toBe("member"); // 02.9c: an old row is left as it is; the tables hold the role
  });
});

describe("devices", () => {
  const device = { deviceId: "dev-asha-laptop", userId: USER, name: "Laptop", kind: "web", publicKey: "pk2" };
  const devices = async (w: Awaited<ReturnType<typeof world>>) =>
    (await w.people.devicesOf(USER)).map((d: any) => d.deviceId).sort();

  it("add twice equals once", async () => {
    const w = await world("member");
    await w.access.addDevice(device);
    await w.access.addDevice(device);
    expect(await devices(w)).toEqual(["dev-asha-laptop", DEVICE]);
    const request = { v: 1, reqId: device.deviceId, userId: USER, client: "web", at: 1 };
    await w.access.requestDevice(POND, device.deviceId, request);
    const once = await w.snapshot();
    const noticesOnce = w.notices.length;
    await w.access.requestDevice(POND, device.deviceId, { ...request, at: 2 });
    expect(await w.snapshot()).toEqual(once);
    expect(w.notices.length).toBe(noticesOnce);
  });

  it("remove then remove again equals once: refused in the Pond, one gone note", async () => {
    const w = await world("member");
    await w.access.removeDevice(USER, DEVICE);
    const once = await w.snapshot();
    const noticesOnce = w.notices.length;
    expect(noticesOnce).toBe(1);
    await w.access.removeDevice(USER, DEVICE);
    expect(await w.snapshot()).toEqual(once);
    expect(w.notices.length).toBe(noticesOnce);
    expect(await devices(w)).toEqual([]);
    expect(w.rows.has(`revoked/${POND}\u0000${DEVICE}`)).toBe(true);
    expect(JSON.parse(w.rows.get(`channels/${POND}/devreqs\u0000${DEVICE}`)!).gone).toBe(true);
  });
});

describe("the acctponds pointer (02.9b)", () => {
  it("an old fat row reads back as a pointer: its names first, the role from the tables", async () => {
    const w = await world("viewer");
    // The table says viewer and "Greenroom"; the old row claims otherwise: the row's names win (today), the table's role.
    const fat = JSON.stringify({
      v: 1,
      ownerKey: "owner-key",
      name: "Old",
      ownerName: "Old",
      ownerUserId: OWNER,
      role: "owner",
      at: 7,
      left: true,
    });
    const p = pointerOf(fat);
    expect(p).toMatchObject({ ownerKey: "owner-key", left: true, deleted: false });
    expect(await w.access.describe(POND, USER, p)).toEqual({
      name: "Old",
      ownerName: "Old",
      ownerUserId: OWNER,
      role: "viewer",
    });
    // A pointer-only row takes everything from the tables.
    const bare = pointerOf(JSON.stringify({ v: 1, ownerKey: "owner-key" }));
    expect(await w.access.describe(POND, USER, bare)).toEqual({
      name: "Greenroom",
      ownerName: "Sam",
      ownerUserId: OWNER,
      role: "viewer",
    });
  });

  it("a pointer without the tables falls back to the old fields, and a bad row is no pointer", async () => {
    const w = await world("deleted");
    const p = pointerOf(JSON.stringify({ v: 1, ownerKey: "k", name: "Gone", ownerName: "Sam", role: "member", at: 3 }));
    expect(await w.access.describe(POND, USER, p)).toMatchObject({ name: "Gone", ownerName: "Sam", role: "member" });
    expect(pointerOf("{")).toBeNull();
    expect(pointerOf(JSON.stringify({ v: 1 }))).toBeNull();
  });
});
