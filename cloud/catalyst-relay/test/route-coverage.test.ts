// Pins every route of the relay's ladder (04.9): method, path, the status with no credentials and the status with the
// relay key, plus one shape check per family. It must stay green UNEDITED while the ladder moves into per-family files.
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { wrapCreateRelay } from "./transport";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const createRelay = wrapCreateRelay(require(`${fn}handler.js`).createRelay);
const { createPeople } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const schema = require(`${fn}people-schema.json`);

const KEY = "k".repeat(43);
const POND = "P".repeat(30);
const MAC_A = "A".repeat(30);

function setup(signedIn: boolean) {
  const rows = new Map<string, string>();
  const state: { who: any } = { who: signedIn ? { userId: "u1", email: "pat@example.com", name: "Pat" } : null };
  const deps: any = {
    key: KEY,
    people: createPeople({ tables: createMemoryTables(schema) }),
    currentUser: async () => state.who,
    store: {
      ready: async () => true,
      get: async (pk: string, doc: string) => rows.get(`${pk}|${doc}`) ?? null,
      put: async (pk: string, doc: string, json: string) => void rows.set(`${pk}|${doc}`, json),
      del: async (pk: string, doc: string) => void rows.delete(`${pk}|${doc}`),
      list: async (pk: string) =>
        [...rows].filter(([k]) => k.startsWith(`${pk}|`)).map(([k, json]) => ({ doc: k.split("|")[1], json })),
    },
    streams: {
      channelId: async () => "shared",
      publish: async () => {},
      token: async (id: string, name: string) => ({ url: "u", key: `tok-${id}-${name}`, "wss-id": "w" }),
    },
  };
  return { deps, rows, state };
}

async function call(deps: unknown, method: string, url: string, headers: Record<string, string> = {}, body?: unknown) {
  const req: any = new EventEmitter();
  req.method = method;
  req.url = `/server/squeak_relay${url}`;
  req.headers = headers;
  let status = 0;
  let text = "";
  const res: any = { writeHead: (s: number) => (status = s), end: (t?: string) => (text = t ?? "") };
  const done = createRelay(deps)(req, res);
  setImmediate(() => {
    if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body)));
    req.emit("end");
  });
  await done;
  let json: any;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status, json };
}

type Route = { family: string; method: string; url: string; body?: unknown };
const R = (family: string, method: string, url: string, body?: unknown): Route => ({ family, method, url, body });
const INV = "I".repeat(20);
const ROUTES: Route[] = [
  R("invites", "GET", "/invites/preview?code=x"),
  R("account", "GET", "/me"),
  R("account", "GET", "/account/handoff?return=https://squeak.onslate.in/"),
  R("zoho", "GET", "/account/zoho-photo"),
  R("zoho", "GET", "/account/zoho-photo/start"),
  R("zoho", "GET", "/account/zoho-photo/callback"),
  R("people", "GET", "/account/overview"),
  R("invites", "POST", `/account/invitations/${INV}/join`, {}),
  R("invites", "POST", `/account/invitations/${INV}/decline`, {}),
  R("people", "GET", "/account/ponds"),
  R("people", "POST", "/account/pond-leaves", { pondId: POND }),
  R("people", "POST", "/account/pond-devices", { pondId: POND }),
  R("invites", "GET", "/account/invitations"),
  R("invites", "GET", "/invites"),
  R("people", "GET", `/ponds/${POND}/read`),
  R("people", "GET", `/ponds/${POND}/notified`),
  R("invites", "POST", `/ponds/${POND}/share`, {}),
  R("invites", "GET", `/ponds/${POND}/invites`),
  R("invites", "POST", `/ponds/${POND}/invites/${INV}/resend`, {}),
  R("invites", "POST", `/ponds/${POND}/invites/${INV}/withdraw`, {}),
  R("invites", "POST", `/ponds/${POND}/invites/${INV}/again`, {}),
  R("people", "GET", `/ponds/${POND}/people`),
  R("people", "PUT", `/ponds/${POND}/members/u2/role`, { role: "viewer" }),
  R("people", "DELETE", `/ponds/${POND}/members/u2`),
  R("people", "DELETE", `/ponds/${POND}`),
  R("devices", "GET", "/account/devices"),
  R("devices", "POST", "/account/devices", {}),
  R("devices", "DELETE", "/account/devices/d1"),
  R("people", "POST", `/ponds/${POND}/members/accounts`, { ownerKey: "x", add: [], remove: [] }),
  R("avatar", "GET", "/account/avatar"),
  R("avatar", "PUT", "/account/avatar", {}),
  R("avatar", "DELETE", "/account/avatar"),
  R("account", "POST", "/account/macs/ask", { askOwnDevices: true }),
  R("account", "POST", "/account/macs/hist-token", {}),
  R("account", "POST", "/account/macs/cliq-token", {}),
  R("account", "POST", "/account/link-ticket", {}),
  R("account", "POST", "/account/app-token", {}),
  R("account", "GET", "/account/macs"),
  R("account", "POST", "/account/macs/provision", { macId: MAC_A }),
  R("account", "DELETE", `/account/macs/${MAC_A}`),
  R("account", "POST", "/account/device-request", {}),
  R("account", "GET", "/account/device-request"),
  R("cliq", "GET", "/cliq/connect?t=x"),
  R("cliq", "POST", "/cliq/connect", {}),
  R("cliq", "POST", "/account/cliq/ticket", {}),
  R("cliq", "POST", "/account/cliq/status", {}),
  R("cliq", "POST", "/account/cliq/confirm", {}),
  R("cliq", "POST", "/account/cliq/lookup", {}),
  R("cliq", "POST", "/account/cliq/unlink-cliq", {}),
  R("cliq", "GET", "/account/cliq/links"),
  R("cliq", "DELETE", `/account/cliq/links/${"L".repeat(43)}`),
  R("blobs", "GET", `/blob?pond=${POND}&id=b1`),
  R("pond-store", "GET", `/changes?pond=${POND}`),
  R("account", "POST", "/account/link", {}),
  R("account", "POST", "/account/unlink", {}),
  R("account", "POST", "/account/names", { ids: ["u1"] }),
  R("pond-store", "POST", "/pond-token", { pondId: POND, memberId: "m1" }),
  R("pond-store", "POST", "/pond-revoke", { pondId: POND, memberId: "m1" }),
  R("quota", "GET", "/ping"),
  R("quota", "POST", "/live/token", { name: "n1" }),
  R("quota", "POST", "/live/publish", { text: "x" }),
  R("quota", "POST", "/token", { name: "n1" }),
  R("pond-store", "GET", `/doc?path=channels/${MAC_A}/state/d1`),
  R("pond-store", "GET", `/list?prefix=channels/${MAC_A}/state`),
  R("pond-store", "GET", "/nowhere"),
];

// "METHOD url" -> [status with no credentials, status with the relay key]
const EXPECT: Record<string, [number, number]> = {
  "GET /invites/preview?code=x": [404, 404],
  "GET /me": [401, 401],
  "GET /account/handoff?return=https://squeak.onslate.in/": [302, 302],
  "GET /account/zoho-photo": [401, 401],
  "GET /account/zoho-photo/start": [401, 401],
  "GET /account/zoho-photo/callback": [401, 401],
  "GET /account/overview": [401, 401],
  "POST /account/invitations/IIIIIIIIIIIIIIIIIIII/join": [401, 401],
  "POST /account/invitations/IIIIIIIIIIIIIIIIIIII/decline": [401, 401],
  "GET /account/ponds": [401, 401],
  "POST /account/pond-leaves": [401, 401],
  "POST /account/pond-devices": [401, 401],
  "GET /account/invitations": [401, 401],
  "GET /invites": [401, 401],
  "GET /ponds/PPPPPPPPPPPPPPPPPPPPPPPPPPPPPP/read": [401, 401],
  "GET /ponds/PPPPPPPPPPPPPPPPPPPPPPPPPPPPPP/notified": [405, 405],
  "POST /ponds/PPPPPPPPPPPPPPPPPPPPPPPPPPPPPP/share": [401, 401],
  "GET /ponds/PPPPPPPPPPPPPPPPPPPPPPPPPPPPPP/invites": [401, 401],
  "POST /ponds/PPPPPPPPPPPPPPPPPPPPPPPPPPPPPP/invites/IIIIIIIIIIIIIIIIIIII/resend": [401, 401],
  "POST /ponds/PPPPPPPPPPPPPPPPPPPPPPPPPPPPPP/invites/IIIIIIIIIIIIIIIIIIII/withdraw": [401, 401],
  "POST /ponds/PPPPPPPPPPPPPPPPPPPPPPPPPPPPPP/invites/IIIIIIIIIIIIIIIIIIII/again": [401, 401],
  "GET /ponds/PPPPPPPPPPPPPPPPPPPPPPPPPPPPPP/people": [401, 401],
  "PUT /ponds/PPPPPPPPPPPPPPPPPPPPPPPPPPPPPP/members/u2/role": [401, 401],
  "DELETE /ponds/PPPPPPPPPPPPPPPPPPPPPPPPPPPPPP/members/u2": [401, 401],
  "DELETE /ponds/PPPPPPPPPPPPPPPPPPPPPPPPPPPPPP": [401, 401],
  "GET /account/devices": [401, 401],
  "POST /account/devices": [401, 401],
  "DELETE /account/devices/d1": [401, 401],
  "POST /ponds/PPPPPPPPPPPPPPPPPPPPPPPPPPPPPP/members/accounts": [401, 204],
  "GET /account/avatar": [401, 400],
  "PUT /account/avatar": [401, 405],
  "DELETE /account/avatar": [401, 405],
  "POST /account/macs/ask": [401, 401],
  "POST /account/macs/hist-token": [401, 401],
  "POST /account/macs/cliq-token": [401, 401],
  "POST /account/link-ticket": [401, 401],
  "POST /account/app-token": [401, 401],
  "GET /account/macs": [401, 401],
  "POST /account/macs/provision": [401, 401],
  "DELETE /account/macs/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA": [401, 401],
  "POST /account/device-request": [401, 401],
  "GET /account/device-request": [401, 401],
  "GET /cliq/connect?t=x": [302, 401],
  "POST /cliq/connect": [401, 401],
  "POST /account/cliq/ticket": [401, 401],
  "POST /account/cliq/status": [401, 401],
  "POST /account/cliq/confirm": [401, 401],
  "POST /account/cliq/lookup": [401, 401],
  "POST /account/cliq/unlink-cliq": [401, 401],
  "GET /account/cliq/links": [401, 401],
  [`DELETE /account/cliq/links/${"L".repeat(43)}`]: [401, 401],
  "GET /blob?pond=PPPPPPPPPPPPPPPPPPPPPPPPPPPPPP&id=b1": [503, 503],
  "GET /changes?pond=PPPPPPPPPPPPPPPPPPPPPPPPPPPPPP": [401, 404],
  "POST /account/link": [401, 400],
  "POST /account/unlink": [401, 400],
  "POST /account/names": [401, 200],
  "POST /pond-token": [401, 200],
  "POST /pond-revoke": [401, 204],
  "GET /ping": [401, 200],
  "POST /live/token": [401, 503],
  "POST /live/publish": [401, 500],
  "POST /token": [401, 200],
  "GET /doc?path=channels/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/state/d1": [401, 404],
  "GET /list?prefix=channels/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/state": [401, 200],
  "GET /nowhere": [401, 404],
};

const key = (r: Route) => `${r.method} ${r.url}`;
describe("route coverage", () => {
  it("answers every route as pinned, with no credentials and with the relay key", async () => {
    const got: Record<string, [number, number]> = {};
    for (const r of ROUTES) {
      const anon = await call(setup(false).deps, r.method, r.url, {}, r.body);
      const relay = await call(setup(false).deps, r.method, r.url, { "x-squeak-relay": KEY }, r.body);
      got[key(r)] = [anon.status, relay.status];
    }
    if (process.env.RECORD) writeFileSync(process.env.RECORD, JSON.stringify(got, null, 2));
    else expect(got).toEqual(EXPECT);
  });

  it("keeps one shape per family (signed in, or the relay key)", async () => {
    const f = setup(true);
    const relay = { "x-squeak-relay": KEY };
    const me = await call(f.deps, "GET", "/me");
    expect(me).toEqual({ status: 200, json: { userId: "u1", email: "pat@example.com", name: "Pat" } });
    const handoff = await call(f.deps, "GET", "/account/handoff?return=https://squeak.onslate.in/");
    expect(handoff.status).toBe(302);
    expect((await call(f.deps, "GET", "/account/handoff?return=https://evil.example/")).json).toEqual({
      error: "return",
    });
    const overview = await call(f.deps, "GET", "/account/overview", { "x-squeak-account": "bad" });
    expect(overview.status).toBe(401);
    expect((await call(f.deps, "GET", "/account/invitations", { "x-squeak-account": "bad" })).status).toBe(401);
    expect((await call(f.deps, "GET", "/account/zoho-photo")).status).toBe(404);
    const dev = await call(f.deps, "POST", "/account/devices", {}, {});
    expect(dev.status).toBe(400);
    const names = await call(f.deps, "POST", "/account/names", relay, { ids: ["u1"] });
    expect(names).toEqual({ status: 200, json: { names: { u1: { name: "Pat", email: "pat@example.com" } } } });
    expect((await call(f.deps, "POST", "/account/names", relay, { ids: [1] })).json).toEqual({ error: "ids" });
    const token = await call(f.deps, "POST", "/pond-token", relay, { pondId: POND, memberId: "m1" });
    expect(Object.keys(token.json).sort()).toEqual(["expiresAt", "token"]);
    const ping = await call(f.deps, "GET", "/ping", relay);
    expect(ping.json).toMatchObject({ ok: true, store: "ready", channel: "ready", channelId: "shared" });
    expect((await call(f.deps, "POST", "/token", relay, { name: "n1" })).json).toEqual({
      url: "u",
      key: "tok-shared-n1",
      wssId: "w",
    });
    const d = { box: "sealed", sig: "s", device: "d", at: 1 };
    const path = `/doc?path=channels/${MAC_A}/state/d1`;
    expect((await call(f.deps, "PUT", path, relay, { doc: d })).status).toBe(204);
    expect((await call(f.deps, "GET", path, relay)).json).toEqual({ doc: d });
    expect((await call(f.deps, "GET", `/list?prefix=channels/${MAC_A}/state`, relay)).json).toEqual({
      items: [{ id: "d1", doc: d }],
    });
    expect((await call(f.deps, "GET", `/changes?pond=${POND}`, relay)).json).toEqual({ error: "no-feed" });
    expect((await call(f.deps, "GET", `/blob?pond=${POND}&id=b1`, relay)).status).toBe(503);
    expect((await call(f.deps, "GET", "/account/avatar", relay)).json).toEqual({ error: "user" });
    const mac = await call(f.deps, "POST", "/account/macs/provision", {}, { macId: MAC_A });
    expect(Object.keys(mac.json)).toEqual(expect.arrayContaining(["macId", "key"]));
    const macHeaders = { "x-squeak-client": "mac/2.35.0", "x-squeak-mac-key": mac.json.key };
    expect((await call(f.deps, "POST", "/account/macs/ask", macHeaders, { askOwnDevices: true })).status).toBe(204);
    expect((await call(f.deps, "POST", "/account/macs/ask", macHeaders, { askOwnDevices: "no" })).json).toEqual({
      error: "ask",
    });
  });
});
