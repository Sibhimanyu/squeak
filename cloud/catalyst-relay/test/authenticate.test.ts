// Pins who the relay says a request is, per credential kind, on one representative route per family (04.8). It must stay
// green UNEDITED across the authenticate(req) refactor: every status and body below is what the if-ladder answered before it.
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { wrapCreateRelay } from "./transport";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const createRelay = wrapCreateRelay(require(`${fn}handler.js`).createRelay);
const { createPeople } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const schema = require(`${fn}people-schema.json`);

const KEY = "k".repeat(43);
const MAC_A = "A".repeat(30);
const MAC_B = "B".repeat(30);
const POND = "P".repeat(30);

function setup() {
  const rows = new Map<string, string>();
  const state: { who: any } = { who: { userId: "u1", email: "pat@example.com", name: "Pat" } };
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
  return { status, json: text ? JSON.parse(text) : undefined };
}

const MAC = { "x-squeak-client": "mac/2.35.0" };
const doc = { box: "sealed", sig: "s", device: "d", at: 1 };

async function world() {
  const f = setup();
  const macKey = (await call(f.deps, "POST", "/account/macs/provision", { cookie: "x" }, { macId: MAC_A })).json
    .key as string;
  f.state.who = { userId: "u2", email: "lee@example.com", name: "Lee" };
  await call(f.deps, "POST", "/account/macs/provision", { cookie: "x" }, { macId: MAC_B });
  f.state.who = { userId: "u1", email: "pat@example.com", name: "Pat" };
  const pondToken = (
    await call(f.deps, "POST", "/pond-token", { "x-squeak-relay": KEY }, { pondId: POND, memberId: "m1" })
  ).json.token as string;
  for (const ch of [MAC_A, MAC_B])
    await call(f.deps, "PUT", `/doc?path=channels/${ch}/state/d1`, { "x-squeak-relay": KEY }, { doc });
  return { f, macKey, pondToken };
}

type Who =
  | "operator"
  | "macCanonical"
  | "macOld"
  | "wrongMacCanonical"
  | "wrongRelay"
  | "none"
  | "both"
  | "bothOperator"
  | "pondToken"
  | "pondTokenAndRelay";

function headersFor(who: Who, macKey: string, pondToken: string): Record<string, string> {
  switch (who) {
    case "operator":
      return { "x-squeak-relay": KEY };
    case "macCanonical":
      return { ...MAC, "x-squeak-mac-key": macKey };
    case "macOld":
      return { "x-squeak-relay": macKey };
    case "wrongMacCanonical":
      return { ...MAC, "x-squeak-mac-key": "x".repeat(43) };
    case "wrongRelay":
      return { "x-squeak-relay": "wrong" };
    case "none":
      return {};
    case "both":
      return { ...MAC, "x-squeak-mac-key": macKey, "x-squeak-relay": macKey };
    case "bothOperator":
      return { ...MAC, "x-squeak-mac-key": macKey, "x-squeak-relay": KEY };
    case "pondToken":
      return { "x-squeak-pond-token": pondToken };
    case "pondTokenAndRelay":
      return { "x-squeak-pond-token": pondToken, "x-squeak-relay": KEY };
  }
}

const WHOS: Who[] = [
  "operator",
  "macCanonical",
  "macOld",
  "wrongMacCanonical",
  "wrongRelay",
  "none",
  "both",
  "bothOperator",
  "pondToken",
  "pondTokenAndRelay",
];

// route label -> request, then the status each credential gets (own channel / pond for a Mac and the token).
const FAMILIES: Record<string, { method: string; url: string; body?: unknown; expect: Record<Who, number> }> = {
  "store: GET /doc of the Mac's own channel": {
    method: "GET",
    url: `/doc?path=channels/${MAC_A}/state/d1`,
    expect: {
      operator: 200,
      macCanonical: 200,
      macOld: 200,
      wrongMacCanonical: 401,
      wrongRelay: 401,
      none: 401,
      both: 401,
      bothOperator: 401,
      pondToken: 403,
      pondTokenAndRelay: 200,
    },
  },
  "store: GET /doc of another channel": {
    method: "GET",
    url: `/doc?path=channels/${MAC_B}/state/d1`,
    expect: {
      operator: 200,
      macCanonical: 403,
      macOld: 403,
      wrongMacCanonical: 401,
      wrongRelay: 401,
      none: 401,
      both: 401,
      bothOperator: 401,
      pondToken: 403,
      pondTokenAndRelay: 200,
    },
  },
  "store: GET /list of the Mac's own channel": {
    method: "GET",
    url: `/list?prefix=channels/${MAC_A}/state`,
    expect: {
      operator: 200,
      macCanonical: 200,
      macOld: 200,
      wrongMacCanonical: 401,
      wrongRelay: 401,
      none: 401,
      both: 401,
      bothOperator: 401,
      pondToken: 403,
      pondTokenAndRelay: 200,
    },
  },
  "stream: POST /token": {
    method: "POST",
    url: "/token",
    body: { name: "n" },
    expect: {
      operator: 200,
      macCanonical: 200,
      macOld: 200,
      wrongMacCanonical: 401,
      wrongRelay: 401,
      none: 401,
      both: 401,
      bothOperator: 401,
      pondToken: 404,
      pondTokenAndRelay: 200,
    },
  },
  "mac-only: POST /account/macs/ask": {
    method: "POST",
    url: "/account/macs/ask",
    body: { askOwnDevices: true },
    expect: {
      operator: 401,
      macCanonical: 204,
      macOld: 204,
      wrongMacCanonical: 401,
      wrongRelay: 401,
      none: 401,
      both: 401,
      bothOperator: 401,
      pondToken: 401,
      pondTokenAndRelay: 401,
    },
  },
  "key routes: POST /pond-token for the Mac's own channel": {
    method: "POST",
    url: "/pond-token",
    body: { pondId: MAC_A, memberId: "m" },
    expect: {
      operator: 200,
      macCanonical: 200,
      macOld: 200,
      wrongMacCanonical: 401,
      wrongRelay: 401,
      none: 401,
      both: 401,
      bothOperator: 401,
      pondToken: 404,
      pondTokenAndRelay: 200,
    },
  },
  "account: GET /account/avatar?userId=": {
    method: "GET",
    url: "/account/avatar?userId=u9",
    expect: {
      operator: 404,
      macCanonical: 403,
      macOld: 403,
      wrongMacCanonical: 401,
      wrongRelay: 401,
      none: 404,
      both: 401,
      bothOperator: 401,
      pondToken: 401,
      pondTokenAndRelay: 404,
    },
  },
};

describe("authenticate: the outcome of each credential kind per route family", () => {
  for (const [label, fam] of Object.entries(FAMILIES)) {
    it(label, async () => {
      for (const who of WHOS) {
        const { f, macKey, pondToken } = await world();
        const r = await call(f.deps, fam.method, fam.url, headersFor(who, macKey, pondToken), fam.body);
        expect({ who, status: r.status }).toEqual({ who, status: fam.expect[who] });
      }
    });
  }

  it("a refusal is a bare 401 with no body, and the scoped token stays inside its pond", async () => {
    const { f, macKey, pondToken } = await world();
    const none = await call(f.deps, "GET", `/doc?path=channels/${MAC_A}/state/d1`, {});
    expect(none).toEqual({ status: 401, json: undefined });
    const wrong = await call(f.deps, "GET", `/doc?path=channels/${MAC_A}/state/d1`, {
      ...MAC,
      "x-squeak-mac-key": "nope",
    });
    expect(wrong).toEqual({ status: 401, json: undefined });
    const guest = (m: string, u: string, body?: unknown) =>
      call(f.deps, m, u, { "x-squeak-pond-token": pondToken }, body);
    expect((await guest("PUT", `/doc?path=channels/${POND}/holds/p1`, { doc })).status).toBe(204);
    expect((await guest("GET", `/doc?path=channels/${POND}/holds/p1`)).status).toBe(200);
    expect((await guest("GET", `/doc?path=channels/${MAC_B}/holds/p1`)).status).toBe(403);
    // the Mac's key never sees into another Mac's channel
    expect(
      (await call(f.deps, "GET", `/doc?path=channels/${MAC_B}/state/d1`, { ...MAC, "x-squeak-mac-key": macKey }))
        .status,
    ).toBe(403);
  });

  it("the old header (a Mac key in x-squeak-relay) and the canonical one answer identically, quota included", async () => {
    // DEPRECATION SHIM: remove this test with the shim, after the next relay release.
    const { f, macKey } = await world();
    const url = `/doc?path=channels/${MAC_A}/state/d1`;
    const put = (h: Record<string, string>) => call(f.deps, "PUT", url, h, { doc });
    expect((await put({ ...MAC, "x-squeak-mac-key": macKey })).status).toBe(204);
    expect((await put({ "x-squeak-relay": macKey })).status).toBe(204);
    expect(await call(f.deps, "GET", url, { ...MAC, "x-squeak-mac-key": macKey })).toEqual(
      await call(f.deps, "GET", url, { "x-squeak-relay": macKey }),
    );
  });
});
