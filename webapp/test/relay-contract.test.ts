// One scenario table for the relay's HTTP, run against the web's fake relay (test/fake-relay.ts) and the real handler.js over
// its in-memory stores; a third leg runs the seedless scenarios on a live relay only when SQUEAK_SMOKE_RELAY_URL is set.
// The real handler is the truth: a scenario the fake answers differently is an `it.fails` on the fake with a ticket.
// It must not fix either side, and must never call a relay it was not pointed at.

import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import type { FetchLike } from "../src/relay/client.js";
import { createFakeRelay, newFakePond, type FakeRelayState } from "./fake-relay.js";

const require = createRequire(import.meta.url);
const fn = new URL("../../cloud/catalyst-relay/functions/squeak_relay/", import.meta.url).pathname;
const { createRelay } = require(`${fn}handler.js`);
const { createFeed } = require(`${fn}feed.js`);
const { createPeople } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const { maskEmail } = require(`${fn}mail.js`);
const scoped = require(`${fn}scoped.js`);
const schema = require(`${fn}people-schema.json`);

const KEY = "k".repeat(43);
const BASE = "http://relay.test/server/squeak_relay";
const DAY = 86_400_000;
const POND = "A".repeat(32);
const OTHER = "B".repeat(32);
const SEALED = { box: "sealed-box", sig: "sig", device: "dev", at: 1 };

/** Neutral state both targets are built from, so a scenario says what exists once. */
interface Seed {
  accounts?: Record<string, { name: string }>;
  ponds?: Record<
    string,
    { name: string; owner: string; members?: Record<string, "member" | "viewer">; changes?: number; ducks?: number }
  >;
  invites?: { id: string; pond: string; email: string; role: "member" | "viewer" }[];
  devices?: { userId: string; deviceId: string; name: string; kind: "mac" | "web" | "iphone" }[];
}

interface World {
  fetch: FetchLike;
  /** An account's token. */
  token(userId: string): string;
  /** A Pond token that may write Room posts in the Pond. */
  pondToken(pondId: string): string;
}

type Target = { key: "fake" | "real"; name: string; build(seed: Seed): Promise<World> };

const email = (id: string) => `${id}@example.com`;
const first = (name: string) => name.trim().split(/\s+/)[0] ?? "";

const ROOM: Seed = {
  accounts: {
    owen: { name: "Owen Reyes" },
    asha: { name: "Asha" },
    meera: { name: "Meera" },
    eve: { name: "Eve" },
    ned: { name: "Ned" },
  },
  ponds: {
    [POND]: { name: "greenroom", owner: "owen", members: { asha: "member", meera: "viewer" }, changes: 3, ducks: 1 },
    [OTHER]: { name: "attic", owner: "asha", changes: 1 },
  },
  invites: [{ id: "inv1", pond: POND, email: email("ned"), role: "member" }],
  devices: [
    { userId: "owen", deviceId: "dev-mac", name: "Owen's Mac", kind: "mac" },
    { userId: "owen", deviceId: "dev-phone", name: "Owen's iPhone", kind: "iphone" },
  ],
};

// ---- target (a): the web's fake relay ----

const fakeTarget: Target = {
  key: "fake",
  name: "the web's fake relay",
  async build(seed) {
    const accounts = seed.accounts ?? {};
    const tokenOf = (id: string) => `tok-${id}`;
    const state: Partial<FakeRelayState> = {
      accounts: {},
      overviews: {},
      ponds: {},
      people: {},
      accountDevices: {},
      invites: {},
    };
    for (const [id, a] of Object.entries(accounts)) {
      state.accounts![tokenOf(id)] = { userId: id, email: email(id), name: a.name };
      state.overviews![tokenOf(id)] = { ponds: [], invitations: [] };
    }
    for (const [pondId, p] of Object.entries(seed.ponds ?? {})) {
      const members = { [p.owner]: "owner" as const, ...(p.members ?? {}) };
      const pond = newFakePond(Object.keys(members).map(tokenOf));
      for (let seq = 1; seq <= (p.changes ?? 0); seq++)
        pond.feed.push({ seq, kind: "rposts", id: `p${seq}`, doc: SEALED, at: 5 });
      state.ponds![pondId] = pond;
      state.people![pondId] = {
        owner: p.owner,
        name: p.name,
        cap: 10,
        members: Object.entries(members).map(([userId, role]) => ({
          userId,
          name: accounts[userId]!.name,
          email: email(userId),
          role,
          lastSeenAt: 0,
        })),
        invites: (seed.invites ?? [])
          .filter((i) => i.pond === pondId)
          .map((i) => ({
            inviteId: i.id,
            email: i.email,
            role: i.role,
            state: "pending" as const,
            createdAt: 1,
            settledAt: 0,
            expiresAt: Date.now() + DAY,
          })),
      };
      for (const [userId, role] of Object.entries(members))
        state.overviews![tokenOf(userId)]!.ponds.push({
          pondId,
          name: p.name,
          ownerName: first(accounts[p.owner]!.name),
          ownerKey: "key",
          mine: userId === p.owner,
          role,
          shared: Object.keys(members).length > 1,
          lastActivityAt: 5,
          seqHead: p.changes ?? 0,
          counts: { members: Object.keys(members).length, ducks: p.ducks ?? 0 },
        });
    }
    for (const i of seed.invites ?? []) {
      const pond = seed.ponds![i.pond]!;
      const invitee = Object.entries(accounts).find(([id]) => email(id) === i.email)?.[0];
      if (invitee)
        state.overviews![tokenOf(invitee)]!.invitations.push({
          inviteId: i.id,
          pondName: pond.name,
          inviterName: accounts[pond.owner]!.name,
          at: 1,
        });
      state.invites![i.id] = {
        inviter: first(accounts[pond.owner]!.name),
        pond: pond.name,
        members: [pond.owner, ...Object.keys(pond.members ?? {})].map((id) => first(accounts[id]!.name)),
        state: "pending",
        masked: maskEmail(i.email),
        expiresAt: Date.now() + DAY,
      };
    }
    for (const d of seed.devices ?? [])
      (state.accountDevices![tokenOf(d.userId)] ??= []).push({
        deviceId: d.deviceId,
        name: d.name,
        kind: d.kind,
        createdAt: 1,
        lastSeenAt: 1,
      });
    const relay = createFakeRelay(state);
    return {
      fetch: relay.fetch,
      token: tokenOf,
      pondToken: (pondId) => relay.state.ponds[pondId]?.writeToken ?? "none",
    };
  },
};

// ---- target (b): the real handler over in-memory stores (the harness of cloud/catalyst-relay/test/overview.test.ts) ----

const realTarget: Target = {
  key: "real",
  name: "the real handler.js",
  async build(seed) {
    const rows = new Map<string, string>();
    const k = (pk: string, doc: string) => `${pk}\u0000${doc}`;
    const listOf = (pk: string) =>
      [...rows]
        .filter(([key]) => key.startsWith(`${pk}\u0000`))
        .map(([key, json]) => ({ doc: key.split("\u0000")[1]!, json }))
        .sort((a, b) => (a.doc < b.doc ? -1 : 1));
    const store = {
      ready: async () => true,
      get: async (pk: string, doc: string) => rows.get(k(pk, doc)) ?? null,
      put: async (pk: string, doc: string, json: string) => void rows.set(k(pk, doc), json),
      del: async (pk: string, doc: string) => void rows.delete(k(pk, doc)),
      list: async (pk: string) => listOf(pk),
      claim: async (pk: string, doc: string, json: string) => {
        if (rows.has(k(pk, doc))) return false;
        rows.set(k(pk, doc), json);
        return true;
      },
      range: async (pk: string, after: string | null, limit: number) =>
        listOf(pk)
          .filter((r) => after === null || r.doc > after)
          .slice(0, limit),
    };
    const people = createPeople({ tables: createMemoryTables(schema) });
    const deps = {
      key: KEY,
      store,
      people,
      streams: { channelId: async () => "chan", publish: async () => undefined, token: async () => ({}) },
    };
    const handler = createRelay(deps);
    const feed = createFeed(store);
    const accounts = seed.accounts ?? {};
    for (const [userId, a] of Object.entries(accounts)) {
      await people.upsertAccount({ userId, email: email(userId), name: a.name });
      await store.put("names", userId, JSON.stringify({ name: a.name, email: email(userId), at: 1 }));
    }
    for (const [pondId, p] of Object.entries(seed.ponds ?? {})) {
      await people.createPond({ pondId, ownerUserId: p.owner, name: p.name });
      const members = { [p.owner]: "owner", ...(p.members ?? {}) };
      for (const [userId, role] of Object.entries(members)) {
        if (role !== "owner") await people.addMember({ pondId, userId, role });
        await store.put(
          `acctponds/${userId}`,
          pondId,
          JSON.stringify({
            v: 1,
            ownerKey: "key",
            name: p.name,
            ownerName: first(accounts[p.owner]!.name),
            ownerUserId: p.owner,
            role,
            at: 5,
          }),
        );
      }
      for (let n = 1; n <= (p.changes ?? 0); n++)
        await feed.append(pondId, { kind: "rposts", id: `p${n}`, doc: SEALED });
      for (let n = 1; n <= (p.ducks ?? 0); n++)
        await store.put(`channels/${pondId}/threads`, `t${n}`, JSON.stringify(SEALED));
    }
    for (const i of seed.invites ?? [])
      await people.createInvite({
        inviteId: i.id,
        pondId: i.pond,
        email: i.email,
        role: i.role,
        invitedBy: seed.ponds![i.pond]!.owner,
        expiresAt: Date.now() + DAY,
      });
    for (const d of seed.devices ?? [])
      await people.addDevice({
        deviceId: d.deviceId,
        userId: d.userId,
        name: d.name,
        kind: d.kind === "iphone" ? "ios" : d.kind,
        publicKey: "x",
      });
    const fetchFn: FetchLike = async (url, init) => {
      const u = new URL(url);
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, name) => (headers[name] = v));
      const req = Object.assign(new EventEmitter(), {
        method: init?.method ?? "GET",
        url: `${u.pathname}${u.search}`,
        headers,
      });
      let status = 0;
      let text = "";
      const res = { writeHead: (s: number) => void (status = s), end: (t?: string) => void (text = t ?? "") };
      const done = handler(req, res);
      setImmediate(() => {
        if (typeof init?.body === "string") req.emit("data", Buffer.from(init.body));
        req.emit("end");
      });
      await done;
      return new Response(status === 204 || status === 205 ? null : text, { status });
    };
    return {
      fetch: fetchFn,
      token: (userId) => scoped.issueAppToken(KEY, userId, email(userId), Date.now(), 3_600_000).token,
      pondToken: (pondId) => scoped.issue(KEY, pondId, "dev-writer", Date.now(), 3600, "member").token,
    };
  },
};

// ---- target (c): a live relay, only the scenarios that need no seed (nothing is written, nobody is signed in) ----

const liveUrl = process.env["SQUEAK_SMOKE_RELAY_URL"];
const liveTarget: Target = {
  key: "real",
  name: "the live relay",
  async build() {
    const root = (liveUrl ?? "").replace(/\/+$/, "");
    return {
      fetch: (url, init) => fetch(root + url.slice(BASE.length), init),
      token: () => "",
      pondToken: () => "",
    };
  },
};

// ---- the scenarios ----

interface Req {
  /** The account that asks (its token goes in x-squeak-account); none is signed out. */
  as?: string;
  method?: string;
  path: string;
  body?: unknown;
  /** A Pond token for this Pond (x-squeak-pond-token). */
  pondToken?: string;
}

interface Scenario {
  name: string;
  seed?: Seed;
  /** A request made first and not checked (the setup that needs the relay itself). */
  first?: Req;
  req: Req;
  status: number;
  /** A subset the JSON answer must contain. */
  body?: unknown;
  /** Runs without a seed or a sign-in, so it may also run on the live relay. */
  live?: true;
  /** The fake answers differently from the real relay: its leg is `it.fails`, with the GitHub issue that says how. */
  fakeDrift?: string;
}

const str = expect.any(String);
const num = expect.any(Number);
const note = (n: number) => `Sibhimanyu/squeak#${n}`;

const doc = (pond: string, kind: string, id: string) =>
  `/doc?path=${encodeURIComponent(`channels/${pond}/${kind}/${id}`)}`;
const put = (pond: string, id: string, pondToken: string | undefined = pond): Req => ({
  method: "PUT",
  path: doc(pond, "rposts", id),
  body: { doc: SEALED },
  pondToken,
});

const scenarios: Scenario[] = [
  // /me
  {
    name: "me: a signed-in account is told who it is",
    req: { as: "owen", path: "/me" },
    status: 200,
    body: { userId: "owen", email: "owen@example.com", name: "Owen Reyes" },
  },
  { name: "me: nobody signed in is 401", req: { path: "/me" }, status: 401, live: true },

  // /account/overview
  {
    name: "overview: lists the account's Pond with role, counts and the feed head",
    req: { as: "owen", path: "/account/overview" },
    status: 200,
    body: {
      ponds: [
        {
          pondId: POND,
          name: "greenroom",
          ownerName: "Owen",
          mine: true,
          role: "owner",
          shared: true,
          seqHead: 3,
          counts: { members: 3, ducks: 1 },
        },
      ],
      invitations: [],
    },
  },
  {
    name: "overview: an invited account sees the invitation",
    req: { as: "ned", path: "/account/overview" },
    status: 200,
    body: { ponds: [], invitations: [{ inviteId: "inv1", pondName: "greenroom", inviterName: "Owen Reyes" }] },
  },
  { name: "overview: nobody signed in is 401", req: { path: "/account/overview" }, status: 401, live: true },

  // /account/devices
  {
    name: "devices POST: registers a device and answers the id its key hashes to",
    fakeDrift: note(515),
    req: {
      as: "eve",
      method: "POST",
      path: "/account/devices",
      body: { publicKey: Buffer.from("eve-web-key").toString("base64url"), name: "Eve's Safari", kind: "web" },
    },
    status: 200,
    body: {
      deviceId: createHash("sha256")
        .update(Buffer.from(Buffer.from("eve-web-key").toString("base64url"), "base64"))
        .digest()
        .subarray(0, 12)
        .toString("base64url"),
    },
  },
  {
    name: "devices POST: a bad key is 400",
    fakeDrift: note(516),
    req: {
      as: "eve",
      method: "POST",
      path: "/account/devices",
      body: { publicKey: "not base64!", name: "x", kind: "web" },
    },
    status: 400,
  },
  {
    name: "devices GET: lists the account's own devices and marks this one",
    req: { as: "owen", path: "/account/devices?deviceId=dev-phone" },
    status: 200,
    body: {
      devices: expect.arrayContaining([
        expect.objectContaining({ deviceId: "dev-mac", name: "Owen's Mac", kind: "mac", thisDevice: false }),
        expect.objectContaining({ deviceId: "dev-phone", name: "Owen's iPhone", kind: "iphone", thisDevice: true }),
      ]),
    },
  },
  {
    name: "devices GET: another account sees none of them",
    req: { as: "eve", path: "/account/devices" },
    status: 200,
    body: { devices: [] },
  },
  { name: "devices GET: nobody signed in is 401", req: { path: "/account/devices" }, status: 401, live: true },
  {
    name: "devices DELETE: removes the account's own device",
    req: { as: "owen", method: "DELETE", path: "/account/devices/dev-mac" },
    status: 204,
  },
  {
    name: "devices DELETE: someone else's device is 404",
    req: { as: "eve", method: "DELETE", path: "/account/devices/dev-mac" },
    status: 404,
  },

  // /account/pond-devices
  {
    name: "pond-devices: a member's device asks in and gets a join-scope token",
    fakeDrift: note(517),
    req: {
      as: "asha",
      method: "POST",
      path: "/account/pond-devices",
      body: { pondId: POND, publicKey: "ZGV2aWNlLWtleQ", boxKey: "Ym94LWtleQ", client: "web" },
    },
    status: 200,
    body: { reqId: str, token: expect.stringMatching(/^pj\./), expiresAt: num },
  },
  {
    name: "pond-devices: someone outside the Pond is 403 pond",
    req: {
      as: "eve",
      method: "POST",
      path: "/account/pond-devices",
      body: { pondId: POND, publicKey: "ZGV2aWNlLWtleQ", boxKey: "Ym94LWtleQ", client: "web" },
    },
    status: 403,
    body: { error: "pond" },
  },
  {
    name: "pond-devices: an unknown client kind is 400",
    fakeDrift: note(517),
    req: {
      as: "asha",
      method: "POST",
      path: "/account/pond-devices",
      body: { pondId: POND, publicKey: "ZGV2aWNlLWtleQ", boxKey: "Ym94LWtleQ", client: "toaster" },
    },
    status: 400,
  },

  // /changes
  {
    name: "changes: pages oldest first with a cursor and more",
    req: { as: "owen", path: `/changes?pond=${POND}&since=0&limit=2` },
    status: 200,
    body: {
      changes: [
        { seq: 1, kind: "rposts", id: "p1" },
        { seq: 2, kind: "rposts", id: "p2" },
      ],
      next: 2,
      more: true,
    },
  },
  {
    name: "changes: the last page says no more",
    req: { as: "owen", path: `/changes?pond=${POND}&since=2&limit=2` },
    status: 200,
    body: { changes: [{ seq: 3, kind: "rposts", id: "p3" }], next: 3, more: false },
  },
  {
    name: "changes: since=head answers only the end",
    fakeDrift: note(518),
    req: { as: "owen", path: `/changes?pond=${POND}&since=head` },
    status: 200,
    body: { changes: [], next: 3, more: false },
  },
  {
    name: "changes: a Pond that is not theirs is 403",
    req: { as: "eve", path: `/changes?pond=${POND}&since=0` },
    status: 403,
  },
  { name: "changes: nobody signed in is 401", req: { path: `/changes?pond=${POND}&since=0` }, status: 401 },

  // PUT /doc with a pond token
  { name: "putDoc: a Pond token writes a Room post", req: put(POND, "post1"), status: 204 },
  {
    name: "putDoc twice on rposts returns 409",
    fakeDrift: note(513),
    first: put(POND, "post1"),
    req: put(POND, "post1"),
    status: 409,
    body: { error: "exists" },
  },
  { name: "putDoc: a token that is not a Pond token is 401", req: put(POND, "post1", "pm.bad.token"), status: 401 },
  {
    name: "putDoc: a Pond token never writes into another Pond",
    fakeDrift: note(514),
    req: put(OTHER, "post1", POND),
    status: 403,
  },

  // invitations join and decline
  {
    name: "join: the invited account joins and is told the Pond to open",
    fakeDrift: note(520),
    req: { as: "ned", method: "POST", path: "/account/invitations/inv1/join" },
    status: 200,
    body: {
      pondId: POND,
      pond: { pondId: POND, name: "greenroom" },
      invitation: { inviteId: "inv1", state: "joined" },
    },
  },
  {
    name: "decline: the invited account declines and gets the settled invitation",
    fakeDrift: note(521),
    req: { as: "ned", method: "POST", path: "/account/invitations/inv1/decline" },
    status: 200,
    body: { invitation: { inviteId: "inv1", state: "declined" } },
  },
  {
    name: "join: an unknown invitation is 404",
    req: { as: "ned", method: "POST", path: "/account/invitations/nope/join" },
    status: 404,
  },
  {
    name: "join: nobody signed in is 401",
    req: { method: "POST", path: "/account/invitations/inv1/join" },
    status: 401,
  },

  // /ponds/<id>/people, invites, members
  {
    name: "people: the Owner reads members and invites",
    req: { as: "owen", path: `/ponds/${POND}/people` },
    status: 200,
    body: {
      owner: "owen",
      name: "greenroom",
      members: expect.arrayContaining([
        expect.objectContaining({ userId: "owen", role: "owner" }),
        expect.objectContaining({ userId: "meera", role: "viewer" }),
      ]),
      invites: [expect.objectContaining({ inviteId: "inv1", email: "ned@example.com", state: "pending" })],
    },
  },
  {
    name: "people: a member sees the people but no invites",
    req: { as: "asha", path: `/ponds/${POND}/people` },
    status: 200,
    body: { owner: "owen", invites: [] },
  },
  { name: "people: someone outside is 403", req: { as: "eve", path: `/ponds/${POND}/people` }, status: 403 },
  { name: "people: nobody signed in is 401", req: { path: `/ponds/${POND}/people` }, status: 401 },
  {
    name: "invites POST: the Owner invites an address",
    req: {
      as: "owen",
      method: "POST",
      path: `/ponds/${POND}/invites`,
      body: { emails: ["new@example.com"], role: "member" },
    },
    status: 200,
    body: { results: [{ email: "new@example.com", ok: true }] },
  },
  {
    name: "invites POST: a bad address comes back as its own failure",
    req: { as: "owen", method: "POST", path: `/ponds/${POND}/invites`, body: { emails: ["nope"], role: "member" } },
    status: 200,
    body: { results: [{ email: "nope", ok: false, message: str }] },
  },
  {
    name: "invites POST: an address already in the Pond is refused in its result",
    req: {
      as: "owen",
      method: "POST",
      path: `/ponds/${POND}/invites`,
      body: { emails: ["asha@example.com"], role: "member" },
    },
    status: 200,
    body: { results: [{ email: "asha@example.com", ok: false, message: str }] },
  },
  {
    name: "invites POST: a member may not invite",
    req: {
      as: "asha",
      method: "POST",
      path: `/ponds/${POND}/invites`,
      body: { emails: ["new@example.com"], role: "member" },
    },
    status: 403,
  },
  {
    name: "invites withdraw: the Owner withdraws a pending invite",
    req: { as: "owen", method: "POST", path: `/ponds/${POND}/invites/inv1/withdraw` },
    status: 200,
    body: { invite: { inviteId: "inv1", state: "withdrawn" } },
  },
  {
    name: "invites resend: the Owner resends a pending invite",
    req: { as: "owen", method: "POST", path: `/ponds/${POND}/invites/inv1/resend` },
    status: 200,
    body: { invite: { inviteId: "inv1", state: "pending" } },
  },
  {
    name: "invites: an unknown invite is 404",
    req: { as: "owen", method: "POST", path: `/ponds/${POND}/invites/nope/withdraw` },
    status: 404,
  },
  {
    name: "members role: the Owner makes a member a viewer",
    req: { as: "owen", method: "POST", path: `/ponds/${POND}/members/asha/role`, body: { role: "viewer" } },
    status: 204,
  },
  {
    name: "members role: owner is not a role to give",
    fakeDrift: note(522),
    req: { as: "owen", method: "POST", path: `/ponds/${POND}/members/asha/role`, body: { role: "owner" } },
    status: 400,
  },
  {
    name: "members role: the Owner cannot change their own place",
    fakeDrift: note(523),
    req: { as: "owen", method: "POST", path: `/ponds/${POND}/members/owen/role`, body: { role: "member" } },
    status: 409,
    body: { error: "owner" },
  },
  {
    name: "members role: a member may not change roles",
    req: { as: "asha", method: "POST", path: `/ponds/${POND}/members/meera/role`, body: { role: "member" } },
    status: 403,
  },
  {
    name: "members DELETE: the Owner removes a member",
    req: { as: "owen", method: "DELETE", path: `/ponds/${POND}/members/asha` },
    status: 204,
  },
  {
    name: "members DELETE: the Owner cannot remove themselves",
    fakeDrift: note(523),
    req: { as: "owen", method: "DELETE", path: `/ponds/${POND}/members/owen` },
    status: 409,
  },
  {
    name: "members DELETE: a stranger id is 404",
    req: { as: "owen", method: "DELETE", path: `/ponds/${POND}/members/eve` },
    status: 404,
  },
  {
    name: "pond DELETE: the typed name must match",
    req: { as: "owen", method: "DELETE", path: `/ponds/${POND}`, body: { name: "green" } },
    status: 400,
  },
  {
    name: "pond DELETE: the Owner deletes the Pond with its name",
    req: { as: "owen", method: "DELETE", path: `/ponds/${POND}`, body: { name: "greenroom" } },
    status: 204,
  },

  // /account/pond-leaves
  {
    name: "pond-leaves: a member leaves",
    req: { as: "asha", method: "POST", path: "/account/pond-leaves", body: { pondId: POND } },
    status: 204,
  },
  {
    name: "pond-leaves: the Owner cannot leave",
    fakeDrift: note(524),
    req: { as: "owen", method: "POST", path: "/account/pond-leaves", body: { pondId: POND } },
    status: 409,
    body: { error: "owner" },
  },
  {
    name: "pond-leaves: someone who was never in the Pond is 403",
    fakeDrift: note(525),
    req: { as: "eve", method: "POST", path: "/account/pond-leaves", body: { pondId: POND } },
    status: 403,
    body: { error: "pond" },
  },
  {
    name: "pond-leaves: nobody signed in is 401",
    req: { method: "POST", path: "/account/pond-leaves", body: { pondId: POND } },
    status: 401,
  },

  // /invites/preview
  {
    name: "preview: a code shows the Pond, who invited, who is in it and the masked address, before sign-in",
    req: { path: "/invites/preview?code=inv1" },
    status: 200,
    body: {
      pond: "greenroom",
      inviter: "Owen",
      members: ["Owen", "Asha", "Meera"],
      state: "pending",
      masked: "n***@e***.com",
      expiresAt: num,
    },
  },
  { name: "preview: an unknown code is 404", req: { path: "/invites/preview?code=nope" }, status: 404, live: true },
];

// ---- the runner ----

const run = async (target: Target, s: Scenario) => {
  const world = await target.build(s.seed ?? ROOM);
  const call = async (r: Req) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (r.as) headers["x-squeak-account"] = world.token(r.as);
    if (r.pondToken !== undefined)
      headers["x-squeak-pond-token"] = r.pondToken.length === 32 ? world.pondToken(r.pondToken) : r.pondToken;
    const res = await world.fetch(`${BASE}${r.path}`, {
      method: r.method ?? "GET",
      headers,
      ...(r.body === undefined ? {} : { body: JSON.stringify(r.body) }),
      credentials: "omit",
    });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as unknown) : undefined };
  };
  if (s.first) await call(s.first);
  const answer = await call(s.req);
  expect(answer.status).toBe(s.status);
  if (s.body !== undefined) expect(answer.json).toMatchObject(s.body as object);
};

for (const target of [realTarget, fakeTarget])
  describe(`relay contract: ${target.name}`, () => {
    for (const s of scenarios) {
      const drift = target.key === "fake" ? s.fakeDrift : undefined;
      (drift ? it.fails : it)(drift ? `${s.name} [fake drift ${drift}]` : s.name, () => run(target, s));
    }
  });

describe.skipIf(!liveUrl)("relay contract: the live relay (SQUEAK_SMOKE_RELAY_URL)", () => {
  for (const s of scenarios.filter((x) => x.live)) it(s.name, () => run(liveTarget, s));
});
