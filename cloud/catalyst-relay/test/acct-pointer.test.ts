/* eslint-disable @typescript-eslint/no-explicit-any -- the relay is untyped CommonJS */
// 02.9b/02.9c: `acctponds/<user>` is a per-account pointer (pondId, ownerKey, left, deleted); a Pond's name, its owner's name and
// the account's role come from the people tables at read time. An old fat row reads back the same, and the two routes that
// draw the rows answer byte for byte what they answered before the pointer.
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { wrapCreateRelay } from "./transport";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const createRelay = wrapCreateRelay(require(`${fn}handler.js`).createRelay);
const { createPeople } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const scoped = require(`${fn}scoped.js`);
const schema = require(`${fn}people-schema.json`);

const KEY = "k".repeat(43);
const GREEN = "G".repeat(32); // Sam's, Asha a member, Meera a viewer
const BLUE = "B".repeat(32); // Dana's, Asha a viewer
const LEFT = "L".repeat(32); // Dana's, Asha left
const GONE = "D".repeat(32); // Dana deleted it: no longer in the tables
const STALE = "S".repeat(32); // listed for Asha, never entered in the tables (older than the tables)

async function world() {
  const rows = new Map<string, string>();
  const k = (pk: string, doc: string) => `${pk}\u0000${doc}`;
  const store = {
    ready: async () => true,
    get: async (pk: string, doc: string) => rows.get(k(pk, doc)) ?? null,
    put: async (pk: string, doc: string, json: string) => void rows.set(k(pk, doc), json),
    del: async (pk: string, doc: string) => void rows.delete(k(pk, doc)),
    list: async (pk: string) =>
      [...rows]
        .filter(([key]) => key.startsWith(`${pk}\u0000`))
        .map(([key, json]) => ({ doc: key.split("\u0000")[1]!, json })),
  };
  const people = createPeople({ tables: createMemoryTables(schema) });
  const deps = {
    key: KEY,
    store,
    people,
    streams: { channelId: async () => "c", publish: async () => undefined, token: async () => ({}) },
  };
  for (const [id, name] of [
    ["sam", "Sam"],
    ["asha", "Asha"],
    ["meera", "Meera"],
    ["dana", "Dana"],
  ] as const)
    await people.upsertAccount({ userId: id, email: `${id}@example.com`, name });
  await people.createPond({ pondId: GREEN, ownerUserId: "sam", name: "Greenroom" });
  await people.addMember({ pondId: GREEN, userId: "asha", role: "member" });
  await people.addMember({ pondId: GREEN, userId: "meera", role: "viewer" });
  await people.createPond({ pondId: BLUE, ownerUserId: "dana", name: "Blue Hour" });
  await people.addMember({ pondId: BLUE, userId: "asha", role: "viewer" });
  await people.createPond({ pondId: LEFT, ownerUserId: "dana", name: "Left Bank" });
  const put = (user: string, pond: string, row: Record<string, unknown>) =>
    rows.set(k(`acctponds/${user}`, pond), JSON.stringify(row));
  const fat = (pond: string, key: string, name: string, owner: [string, string] | null, role: string, at: number) => ({
    v: 1,
    ownerKey: key,
    name,
    ownerName: owner ? owner[1] : "Dana",
    ...(owner ? { ownerUserId: owner[0] } : {}),
    role,
    at,
  });
  // The rows exactly as addToIndex / leave / deletePond wrote them before 02.9b (fat).
  put("sam", GREEN, fat(GREEN, "key-G", "Greenroom", ["sam", "Sam"], "owner", 30));
  put("asha", GREEN, fat(GREEN, "key-G", "Greenroom", ["sam", "Sam"], "member", 20));
  put("meera", GREEN, fat(GREEN, "key-G", "Greenroom", ["sam", "Sam"], "viewer", 20));
  put("asha", BLUE, fat(BLUE, "key-B", "Blue Hour", ["dana", "Dana"], "viewer", 40));
  put("asha", LEFT, {
    ...fat(LEFT, "key-L", "Left Bank", ["dana", "Dana"], "member", 10),
    left: true,
    leftAt: 11,
  });
  put("asha", GONE, {
    ...fat(GONE, "key-D", "Dusk", ["dana", "Dana"], "member", 5),
    deleted: true,
    deletedAt: Date.now() - 1000,
  });
  put("asha", STALE, fat(STALE, "key-S", "Sundial", null, "member", 50));
  return { rows, deps, people };
}

async function get(deps: unknown, url: string, userId: string) {
  const req: any = new EventEmitter();
  req.method = "GET";
  req.url = `/server/squeak_relay${url}`;
  req.headers = {
    "x-squeak-account": scoped.issueAppToken(KEY, userId, `${userId}@example.com`, Date.now(), 60_000).token,
  };
  let text = "";
  const res: any = { writeHead: () => undefined, end: (t?: string) => void (text = t ?? "") };
  const done = createRelay(deps)(req, res);
  setImmediate(() => req.emit("end"));
  await done;
  return text;
}

// Captured from the relay before 02.9b (fat rows read as-is); the bytes must not change.
const GOLDEN: Record<string, string> = {
  "/account/ponds asha":
    '{"ponds":[{"pondId":"GGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG","ownerKey":"key-G","name":"Greenroom","ownerName":"Sam"},{"pondId":"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB","ownerKey":"key-B","name":"Blue Hour","ownerName":"Dana"},{"pondId":"LLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLL","ownerKey":"key-L","name":"Left Bank","ownerName":"Dana","left":true},{"pondId":"DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD","ownerKey":"key-D","name":"Dusk","ownerName":"Dana","deleted":true},{"pondId":"SSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS","ownerKey":"key-S","name":"Sundial","ownerName":"Dana"}]}',
  "/account/ponds sam":
    '{"ponds":[{"pondId":"GGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG","ownerKey":"key-G","name":"Greenroom","ownerName":"Sam"}]}',
  "/account/overview asha":
    '{"ponds":[{"pondId":"SSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS","name":"Sundial","ownerName":"Dana","ownerKey":"key-S","mine":false,"role":"member","shared":false,"lastActivityAt":50,"seqHead":0,"counts":{"members":0,"ducks":0}},{"pondId":"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB","name":"Blue Hour","ownerName":"Dana","ownerKey":"key-B","mine":false,"role":"viewer","shared":true,"lastActivityAt":40,"seqHead":0,"counts":{"members":2,"ducks":0}},{"pondId":"GGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG","name":"Greenroom","ownerName":"Sam","ownerKey":"key-G","mine":false,"role":"member","shared":true,"lastActivityAt":20,"seqHead":0,"counts":{"members":3,"ducks":0}},{"pondId":"DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD","name":"Dusk","ownerName":"Dana","ownerKey":"key-D","mine":false,"role":"member","shared":false,"lastActivityAt":5,"seqHead":0,"counts":{"members":0,"ducks":0},"deleted":true}],"invitations":[]}',
  "/account/overview sam":
    '{"ponds":[{"pondId":"GGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG","name":"Greenroom","ownerName":"Sam","ownerKey":"key-G","mine":true,"role":"owner","shared":true,"lastActivityAt":30,"seqHead":0,"counts":{"members":3,"ducks":0}}],"invitations":[]}',
  "/account/overview meera":
    '{"ponds":[{"pondId":"GGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG","name":"Greenroom","ownerName":"Sam","ownerKey":"key-G","mine":false,"role":"viewer","shared":true,"lastActivityAt":20,"seqHead":0,"counts":{"members":3,"ducks":0}}],"invitations":[]}',
};

/** The same data as an old fat row, cut down to the pointer: what a fresh relay would keep once the old fields are dropped. */
function toPointers(rows: Map<string, string>) {
  for (const [key, json] of [...rows]) {
    if (!key.startsWith("acctponds/")) continue;
    const v = JSON.parse(json);
    // GONE and STALE are not in the tables: name, ownerName, role and ownerUserId keep their fallbacks, so they stay as written.
    if (key.includes(GONE) || key.includes(STALE)) continue;
    const pointer: Record<string, unknown> = { v: 1, ownerKey: v.ownerKey, at: v.at };
    for (const f of ["left", "leftAt", "deleted", "deletedAt"]) if (f in v) pointer[f] = v[f];
    rows.set(key, JSON.stringify(pointer));
  }
}

const ROUTES = [
  ["/account/ponds", "asha"],
  ["/account/ponds", "sam"],
  ["/account/overview", "asha"],
  ["/account/overview", "sam"],
  ["/account/overview", "meera"],
] as const;

describe("acctponds pointer (02.9b)", () => {
  it("answers byte for byte what the fat rows answered (account ponds, overview)", async () => {
    const { deps } = await world();
    for (const [url, who] of ROUTES) expect(await get(deps, url, who)).toBe(GOLDEN[`${url} ${who}`]);
  });

  it("reads names, owner and role from the tables: pointer-only rows answer the same bytes", async () => {
    const { deps, rows } = await world();
    toPointers(rows);
    for (const [url, who] of ROUTES) expect(await get(deps, url, who)).toBe(GOLDEN[`${url} ${who}`]);
  });

  it("the row's names win, the tables' role wins (today's precedence)", async () => {
    const { deps, rows } = await world();
    rows.set(
      `acctponds/asha\u0000${BLUE}`,
      JSON.stringify({ v: 1, ownerKey: "key-B", name: "Old Name", ownerName: "Old Owner", role: "owner", at: 40 }),
    );
    const body = JSON.parse(await get(deps, "/account/overview", "asha"));
    expect(body.ponds.find((p: any) => p.pondId === BLUE)).toMatchObject({
      name: "Old Name",
      ownerName: "Old Owner",
      role: "viewer",
      mine: false,
    });
    const list = JSON.parse(await get(deps, "/account/ponds", "asha"));
    expect(list.ponds.find((p: any) => p.pondId === BLUE)).toMatchObject({ name: "Old Name", ownerName: "Old Owner" });
  });

  describe("02.9c: new writes are pointers; the Mac's display names live in the tables", () => {
    const NEW = "N".repeat(32);
    const post = async (deps: any, pond: string, body: unknown) => {
      const req: any = new EventEmitter();
      req.method = "POST";
      req.url = `/server/squeak_relay/ponds/${pond}/members/accounts`;
      req.headers = { "x-squeak-relay": KEY };
      let status = 0;
      const res: any = { writeHead: (s: number) => void (status = s), end: () => undefined };
      const done = createRelay(deps)(req, res);
      setImmediate(() => {
        req.emit("data", Buffer.from(JSON.stringify(body)));
        req.emit("end");
      });
      await done;
      return status;
    };
    const mac = { ownerKey: "key-N", name: "Night Shift", ownerName: "Dana (Mac)", ownerUserId: "dana" };
    const keys = (rows: Map<string, string>, user: string, pond: string) =>
      Object.keys(JSON.parse(rows.get(`acctponds/${user}\u0000${pond}`)!)).sort();

    it("writes the pointer only and reads the Mac's names back through both routes", async () => {
      const { deps, rows, people } = await world();
      expect(await post(deps, NEW, { ...mac, add: ["asha"], remove: [], roles: { asha: "member" } })).toBe(204);
      expect(keys(rows, "asha", NEW)).toEqual(["at", "ownerKey", "v"]);
      // The tables now carry the Mac's display names (the account's sign-in name for Dana stays "Dana").
      expect(await people.getPond(NEW)).toMatchObject({
        name: "Night Shift",
        ownerName: "Dana (Mac)",
        ownerUserId: "dana",
      });
      expect((await people.getAccount("dana")).name).toBe("Dana");
      const list = JSON.parse(await get(deps, "/account/ponds", "asha"));
      expect(list.ponds.find((p: any) => p.pondId === NEW)).toEqual({
        pondId: NEW,
        ownerKey: "key-N",
        name: "Night Shift",
        ownerName: "Dana (Mac)",
      });
      const view = JSON.parse(await get(deps, "/account/overview", "asha"));
      expect(view.ponds.find((p: any) => p.pondId === NEW)).toMatchObject({
        name: "Night Shift",
        ownerName: "Dana (Mac)",
        mine: false,
      });
    });

    it("a new pointer row and an old fat row with the same data answer the same bytes", async () => {
      const a = await world();
      const b = await world();
      await post(a.deps, NEW, { ...mac, add: ["asha"], remove: [], roles: { asha: "member" } });
      // The same Pond as the old relay wrote it: fat row, and the tables as an invite had made them (no display name).
      await b.people.createPond({ pondId: NEW, ownerUserId: "dana", name: "Night Shift" });
      await b.people.addMember({ pondId: NEW, userId: "asha", role: "member" });
      b.rows.set(
        `acctponds/asha\u0000${NEW}`,
        JSON.stringify({
          v: 1,
          ownerKey: "key-N",
          name: "Night Shift",
          ownerName: "Dana (Mac)",
          ownerUserId: "dana",
          role: "member",
          at: JSON.parse(a.rows.get(`acctponds/asha\u0000${NEW}`)!).at,
        }),
      );
      await a.people.addMember({ pondId: NEW, userId: "asha", role: "member" }).catch(() => undefined);
      for (const [url] of [["/account/ponds"], ["/account/overview"]] as const)
        expect(await get(a.deps, url, "asha")).toBe(await get(b.deps, url, "asha"));
    });

    it("a fat row is shrunk to the pointer the next time the Mac adds the account", async () => {
      const { deps, rows } = await world();
      expect(keys(rows, "asha", BLUE)).toContain("name");
      await post(deps, BLUE, {
        ownerKey: "key-B",
        name: "Blue Hour",
        ownerName: "Dana",
        ownerUserId: "dana",
        add: ["asha"],
        remove: [],
        roles: { asha: "viewer" },
      });
      expect(keys(rows, "asha", BLUE)).toEqual(["at", "ownerKey", "v"]);
      // Same list bytes as the fat row gave (no `at` in /account/ponds).
      expect(await get(deps, "/account/ponds", "asha")).toBe(GOLDEN["/account/ponds asha"]);
      const view = JSON.parse(await get(deps, "/account/overview", "asha"));
      expect(view.ponds.find((p: any) => p.pondId === BLUE)).toMatchObject({
        name: "Blue Hour",
        ownerName: "Dana",
        role: "viewer",
      });
    });

    it("keeps the names on the row when the tables cannot take them (no owner account sent, Pond not in the tables)", async () => {
      const { deps, rows } = await world();
      await post(deps, NEW, {
        ownerKey: "key-N",
        name: "Night Shift",
        ownerName: "Dana (Mac)",
        add: ["asha"],
        remove: [],
        roles: {},
      });
      expect(keys(rows, "asha", NEW)).toEqual(["at", "name", "ownerKey", "ownerName", "v"]);
      const list = JSON.parse(await get(deps, "/account/ponds", "asha"));
      expect(list.ponds.find((p: any) => p.pondId === NEW)).toMatchObject({
        name: "Night Shift",
        ownerName: "Dana (Mac)",
      });
    });
  });
});
