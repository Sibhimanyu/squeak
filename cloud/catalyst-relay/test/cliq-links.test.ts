// "Connect Squeak" (cliq-links.js, routes-cliq.js): a Cliq user becomes one Squeak account only through a Mac's ticket, a
// signed-in person's confirm screen and the same Cliq user's own Yes. Runs over the relay's in-memory doubles.
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { wrapCreateRelay } from "./transport";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const createRelay = wrapCreateRelay(require(`${fn}handler.js`).createRelay);
const { createPeople } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const { runUpkeep } = require(`${fn}upkeep.js`);
const schema = require(`${fn}people-schema.json`);

const KEY = "k".repeat(43);
const MAC_A = "A".repeat(30);
const MAC_B = "B".repeat(30);
const MIN = 60_000;

type Who = { userId: string; email: string; name: string } | null;
const ANN: Who = { userId: "u-ann", email: "ann@example.com", name: "Ann" };
const BOB: Who = { userId: "u-bob", email: "bob@example.com", name: "Bob" };

function world() {
  const rows = new Map<string, string>();
  const clock = { t: 1_000_000_000 };
  const state: { who: Who } = { who: ANN };
  const k = (pk: string, doc: string) => `${pk}\u0000${doc}`;
  const inPk = (pk: string) =>
    [...rows]
      .filter(([key]) => key.startsWith(`${pk}\u0000`))
      .map(([key, json]) => ({ doc: key.split("\u0000")[1]!, json }))
      .sort((a, b) => (a.doc < b.doc ? -1 : 1));
  const store = {
    ready: async () => true,
    get: async (pk: string, doc: string) => rows.get(k(pk, doc)) ?? null,
    put: async (pk: string, doc: string, json: string) => void rows.set(k(pk, doc), json),
    del: async (pk: string, doc: string) => void rows.delete(k(pk, doc)),
    list: async (pk: string) => inPk(pk),
    claim: async (pk: string, doc: string, json: string) =>
      rows.has(k(pk, doc)) ? false : (rows.set(k(pk, doc), json), true),
    range: async (pk: string, after: string | null, limit: number) =>
      inPk(pk)
        .filter((r) => after === null || r.doc > after)
        .slice(0, limit),
  };
  const deps: any = {
    key: KEY,
    now: () => clock.t,
    handoffPath: "/server/squeak_relay/account/handoff",
    people: createPeople({ tables: createMemoryTables(schema) }),
    currentUser: async () => state.who,
    store,
    streams: {
      channelId: async () => "shared",
      publish: async () => {},
      token: async () => ({ url: "u", key: "k", "wss-id": "w" }),
    },
  };
  return { deps, rows, store, state, clock };
}
type World = ReturnType<typeof world>;

async function call(
  w: World,
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body?: unknown,
  form?: Record<string, string>,
) {
  const req: any = new EventEmitter();
  req.method = method;
  req.url = `/server/squeak_relay${url}`;
  req.headers = form ? { "content-type": "application/x-www-form-urlencoded", ...headers } : headers;
  let status = 0;
  let outHeaders: Record<string, string> = {};
  let text = "";
  const res: any = {
    writeHead: (s: number, h?: Record<string, string>) => ((status = s), (outHeaders = h ?? {})),
    end: (t?: string | Buffer) => (text = t === undefined ? "" : String(t)),
  };
  const done = createRelay(w.deps)(req, res);
  setImmediate(() => {
    if (form) req.emit("data", Buffer.from(new URLSearchParams(form).toString()));
    else if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body)));
    req.emit("end");
  });
  await done;
  let json: any;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status, json, text, headers: outHeaders };
}

async function provision(w: World, macId: string, who: Who) {
  const before = w.state.who;
  w.state.who = who;
  const r = await call(w, "POST", "/account/macs/provision", {}, { macId });
  w.state.who = before;
  const mac = { "x-squeak-client": "mac/2.35.0", "x-squeak-mac-key": r.json.key as string };
  // The Mac's Cliq bot: its handlers' ingest token is registered for its own channel.
  await call(w, "POST", "/account/macs/cliq-token", mac, { channel: macId, token: macId.charAt(0).repeat(43) });
  return mac;
}

const person = { channel: MAC_A, cliqUserId: "9001", orgId: "60001", dc: "in", name: "Sib Dev" };
const NONCE_FROM = (text: string) => /name="t" value="([^"]+)"/.exec(text)![1]!;
const CSRF_FROM = (text: string) => /name="csrf" value="([^"]+)"/.exec(text)![1]!;

async function ticket(w: World, mac: Record<string, string>, over: Record<string, unknown> = {}) {
  const r = await call(w, "POST", "/account/cliq/ticket", mac, { ...person, ...over });
  return r;
}

/** The signed-in person opens the link and presses Link: returns the nonce. */
async function linkAs(w: World, mac: Record<string, string>, who: Who, over: Record<string, unknown> = {}) {
  const t = await ticket(w, mac, over);
  const nonce = t.json.nonce as string;
  w.state.who = who;
  const page = await call(w, "GET", `/cliq/connect?t=${nonce}`);
  const posted = await call(w, "POST", "/cliq/connect", {}, undefined, {
    t: nonce,
    csrf: CSRF_FROM(page.text),
    do: "link",
  });
  return { nonce, page, posted };
}

describe("tickets", () => {
  it("are made only by a Mac's own key, for its own channel, with a data centre from the list", async () => {
    const w = world();
    const mac = await provision(w, MAC_A, ANN);
    expect((await call(w, "POST", "/account/cliq/ticket", {}, person)).status).toBe(401);
    expect((await call(w, "POST", "/account/cliq/ticket", { "x-squeak-relay": KEY }, person)).status).toBe(401);
    const ok = await ticket(w, mac);
    expect(ok.status).toBe(200);
    expect(ok.json.nonce).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect((await ticket(w, mac, { dc: "evil.example" })).json).toEqual({ error: "dc" });
    expect((await ticket(w, mac, { cliqUserId: "a b" })).json).toEqual({ error: "cliqUserId" });
    // A channel with no Cliq token of this Mac's (unregistered, or another Mac's) cannot carry a ticket.
    expect((await ticket(w, mac, { channel: "C".repeat(30) })).json).toEqual({ error: "channel" });
    const other = await provision(w, MAC_B, BOB);
    expect((await ticket(w, mac, { channel: MAC_B })).json).toEqual({ error: "channel" });
    expect((await ticket(w, other, { channel: MAC_B })).status).toBe(200);
    expect((await ticket(w, mac, { extra: 1 })).json).toEqual({ error: "body" });
  });
});

describe("the connect page", () => {
  it("sends a signed-out person to sign in once, and never loops", async () => {
    const w = world();
    const mac = await provision(w, MAC_A, ANN);
    const nonce = (await ticket(w, mac)).json.nonce;
    w.state.who = null;
    const first = await call(w, "GET", `/cliq/connect?t=${nonce}`);
    expect(first.status).toBe(302);
    expect(first.headers.Location).toContain("/__catalyst/auth/login?redirect_url=");
    expect(decodeURIComponent(first.headers.Location)).toContain(`/server/squeak_relay/cliq/connect?t=${nonce}&n=1`);
    const again = await call(w, "GET", `/cliq/connect?t=${nonce}&n=1`);
    expect(again.status).toBe(200);
    expect(again.text).toContain("Could not sign in");
  });

  it("always shows the confirm screen, leading with the Cliq name and organisation and the warning", async () => {
    const w = world();
    const mac = await provision(w, MAC_A, ANN);
    const nonce = (await ticket(w, mac)).json.nonce;
    const page = await call(w, "GET", `/cliq/connect?t=${nonce}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('<p class="who">Sib Dev</p>');
    expect(page.text).toContain("60001");
    expect(page.text).toContain("Only continue if this is your own Cliq account.");
    expect(page.text).toContain("ann@example.com");
    expect(page.headers["Content-Security-Policy"]).toContain("default-src 'none'");
    // Nothing linked by looking.
    const lookup = await call(w, "POST", "/account/cliq/lookup", mac, {
      dc: "in",
      users: [{ orgId: "60001", userId: "9001" }],
    });
    expect(lookup.json).toEqual({ links: {} });
  });

  it("escapes what the Cliq side supplies", async () => {
    const w = world();
    const mac = await provision(w, MAC_A, ANN);
    const nonce = (await ticket(w, mac, { name: '<script>alert("x")</script>' })).json.nonce;
    const page = await call(w, "GET", `/cliq/connect?t=${nonce}`);
    expect(page.text).not.toContain("<script>");
    expect(page.text).toContain("&lt;script&gt;");
  });

  it("refuses an expired ticket with a plain sentence", async () => {
    const w = world();
    const mac = await provision(w, MAC_A, ANN);
    const nonce = (await ticket(w, mac)).json.nonce;
    w.clock.t += 5 * MIN + 1;
    const page = await call(w, "GET", `/cliq/connect?t=${nonce}`);
    expect(page.status).toBe(410);
    expect(page.text).toContain("Tap Connect again in Cliq.");
  });

  it("is for the person's browser only: a Mac key or the relay key gets a bare 401", async () => {
    const w = world();
    const mac = await provision(w, MAC_A, ANN);
    const nonce = (await ticket(w, mac)).json.nonce;
    expect((await call(w, "GET", `/cliq/connect?t=${nonce}`, { "x-squeak-relay": KEY })).status).toBe(401);
  });
});

describe("the Link press", () => {
  it("needs the CSRF token of this session and this ticket", async () => {
    const w = world();
    const mac = await provision(w, MAC_A, ANN);
    const nonce = (await ticket(w, mac)).json.nonce;
    const page = await call(w, "GET", `/cliq/connect?t=${nonce}`);
    const csrf = CSRF_FROM(page.text);
    const post = (who: Who, token: string, t = nonce) => {
      w.state.who = who;
      return call(w, "POST", "/cliq/connect", {}, undefined, { t, csrf: token, do: "link" });
    };
    expect((await post(ANN, "")).status).toBe(403);
    expect((await post(ANN, "forged")).status).toBe(403);
    // Another signed-in person with Ann's token, or Ann's token for another ticket: no.
    expect((await post(BOB, csrf)).status).toBe(403);
    const other = (await ticket(w, mac, { cliqUserId: "9002" })).json.nonce;
    expect((await post(ANN, csrf, other)).status).toBe(403);
    // Nothing was linked or made pending by any of it.
    expect((await call(w, "POST", "/account/cliq/status", mac, { nonce })).json).toEqual({ state: "waiting" });
  });

  it("Cancel links nothing", async () => {
    const w = world();
    const mac = await provision(w, MAC_A, ANN);
    const nonce = (await ticket(w, mac)).json.nonce;
    const page = await call(w, "GET", `/cliq/connect?t=${nonce}`);
    const r = await call(w, "POST", "/cliq/connect", {}, undefined, {
      t: nonce,
      csrf: CSRF_FROM(page.text),
      do: "cancel",
    });
    expect(r.text).toContain("Nothing was linked.");
    expect((await call(w, "POST", "/account/cliq/status", mac, { nonce })).json.state).toBe("waiting");
  });

  it("makes a pending link the Mac can see, and spends the ticket: a second press finds it expired", async () => {
    const w = world();
    const mac = await provision(w, MAC_A, ANN);
    const { nonce, posted } = await linkAs(w, mac, ANN);
    expect(posted.status).toBe(200);
    expect(posted.text).toContain("Now answer in Cliq");
    expect((await call(w, "POST", "/account/cliq/status", mac, { nonce })).json).toEqual({
      state: "pending",
      email: "ann@example.com",
      cliqUserId: "9001",
    });
    // The same ticket again, with a fresh valid token, is spent.
    const page = await call(w, "GET", `/cliq/connect?t=${nonce}`);
    expect(page.status).toBe(410);
    const replay = await call(w, "POST", "/cliq/connect", {}, undefined, {
      t: nonce,
      csrf: require(`${fn}routes-cliq.js`).csrfOf(KEY, "u-ann", nonce),
      do: "link",
    });
    expect(replay.status).toBe(410);
  });

  it("is invisible to another Mac's account", async () => {
    const w = world();
    const macA = await provision(w, MAC_A, ANN);
    const macB = await provision(w, MAC_B, BOB);
    const { nonce } = await linkAs(w, macA, ANN);
    expect((await call(w, "POST", "/account/cliq/status", macB, { nonce })).json).toEqual({ state: "gone" });
    expect(
      (await call(w, "POST", "/account/cliq/confirm", macB, { nonce, cliqUserId: "9001", answer: "yes" })).status,
    ).toBe(410);
  });
});

describe("the Cliq-side Yes", () => {
  it("links only on a Yes from the same Cliq user, within five minutes", async () => {
    const w = world();
    const mac = await provision(w, MAC_A, ANN);
    const lookup = () =>
      call(w, "POST", "/account/cliq/lookup", mac, { dc: "in", users: [{ orgId: "60001", userId: "9001" }] });
    const { nonce } = await linkAs(w, mac, ANN);
    // Someone else's tap is not an answer, and leaves the pending link alone.
    expect(
      (await call(w, "POST", "/account/cliq/confirm", mac, { nonce, cliqUserId: "7777", answer: "yes" })).status,
    ).toBe(403);
    expect((await lookup()).json).toEqual({ links: {} });
    const yes = await call(w, "POST", "/account/cliq/confirm", mac, { nonce, cliqUserId: "9001", answer: "yes" });
    expect(yes.json).toEqual({ ok: true, linked: true, name: "Sib Dev" });
    expect((await lookup()).json).toEqual({ links: { "60001:9001": "u-ann" } });
    // Spent: a second Yes finds nothing.
    expect(
      (await call(w, "POST", "/account/cliq/confirm", mac, { nonce, cliqUserId: "9001", answer: "yes" })).status,
    ).toBe(410);
  });

  it("No deletes the pending link and links nothing", async () => {
    const w = world();
    const mac = await provision(w, MAC_A, ANN);
    const { nonce } = await linkAs(w, mac, ANN);
    const no = await call(w, "POST", "/account/cliq/confirm", mac, { nonce, cliqUserId: "9001", answer: "no" });
    expect(no.json).toEqual({ ok: true, linked: false });
    const lookup = await call(w, "POST", "/account/cliq/lookup", mac, {
      dc: "in",
      users: [{ orgId: "60001", userId: "9001" }],
    });
    expect(lookup.json).toEqual({ links: {} });
    expect((await call(w, "POST", "/account/cliq/status", mac, { nonce })).json.state).toBe("gone");
  });

  it("a Yes after five minutes links nothing", async () => {
    const w = world();
    const mac = await provision(w, MAC_A, ANN);
    const { nonce } = await linkAs(w, mac, ANN);
    w.clock.t += 5 * MIN + 1;
    expect(
      (await call(w, "POST", "/account/cliq/confirm", mac, { nonce, cliqUserId: "9001", answer: "yes" })).status,
    ).toBe(410);
    expect(
      (await call(w, "POST", "/account/cliq/lookup", mac, { dc: "in", users: [{ orgId: "60001", userId: "9001" }] }))
        .json,
    ).toEqual({ links: {} });
  });
});

describe("who may look a link up", () => {
  it("only a Mac whose account the link was made through; another Mac learns nothing", async () => {
    const w = world();
    const macA = await provision(w, MAC_A, ANN);
    const macB = await provision(w, MAC_B, BOB);
    const { nonce } = await linkAs(w, macA, ANN);
    await call(w, "POST", "/account/cliq/confirm", macA, { nonce, cliqUserId: "9001", answer: "yes" });
    const ask = { dc: "in", users: [{ orgId: "60001", userId: "9001" }] };
    expect((await call(w, "POST", "/account/cliq/lookup", macA, ask)).json.links).toEqual({ "60001:9001": "u-ann" });
    expect((await call(w, "POST", "/account/cliq/lookup", macB, ask)).json.links).toEqual({});
    expect(
      (await call(w, "POST", "/account/cliq/lookup", macA, { dc: "in", users: Array(51).fill(ask.users[0]) })).status,
    ).toBe(400);
    expect((await call(w, "POST", "/account/cliq/lookup", macA, { dc: "nope", users: [] })).status).toBe(400);
  });
});

it("returns only current Pond members linked through the owner's grant, with no email or organisation", async () => {
  const w = world();
  const mac = await provision(w, MAC_A, ANN);
  const other = await provision(w, MAC_B, BOB);
  const pondId = "P".repeat(32);
  await w.deps.people.upsertAccount(BOB);
  await w.deps.people.createPond({ pondId, ownerUserId: ANN!.userId, name: "Test Pond" });
  const { nonce } = await linkAs(w, mac, BOB);
  expect(
    (await call(w, "POST", "/account/cliq/confirm", mac, { nonce, cliqUserId: "9001", answer: "yes" })).status,
  ).toBe(200);
  const read = (headers: Record<string, string>) =>
    call(w, "POST", "/account/cliq/lookup", headers, { dc: "in", pondId });
  expect((await read(mac)).json).toEqual({ links: [] });
  await w.deps.people.addMember({ pondId, userId: BOB!.userId, role: "member" });
  expect((await read(mac)).json).toEqual({ links: [{ accountId: "u-bob", name: "Bob", cliqUserId: "9001" }] });
  expect((await read(other)).status).toBe(403);
});

describe("re-linking and unlinking", () => {
  async function linked(w: World, mac: Record<string, string>, who: Who) {
    const { nonce } = await linkAs(w, mac, who);
    return call(w, "POST", "/account/cliq/confirm", mac, { nonce, cliqUserId: "9001", answer: "yes" });
  }

  it("lists an account's links with how they were verified, newest first, and unlinks from the Mac app", async () => {
    const w = world();
    const mac = await provision(w, MAC_A, ANN);
    await linked(w, mac, ANN);
    const list = await call(w, "GET", "/account/cliq/links", mac);
    expect(list.json.links).toEqual([
      expect.objectContaining({ name: "Sib Dev", orgId: "60001", dc: "in", method: "cliq-confirm" }),
    ]);
    expect(list.json.audit.map((e: any) => e.event)).toEqual(["linked", "link-started"]);
    const id = list.json.links[0].id;
    expect((await call(w, "DELETE", `/account/cliq/links/${id}`, mac)).json).toEqual({ ok: true });
    expect((await call(w, "GET", "/account/cliq/links", mac)).json.links).toEqual([]);
    expect(
      (await call(w, "POST", "/account/cliq/lookup", mac, { dc: "in", users: [{ orgId: "60001", userId: "9001" }] }))
        .json.links,
    ).toEqual({});
    expect((await call(w, "GET", "/account/cliq/links", mac)).json.audit[0].event).toBe("unlinked");
  });

  it("cannot unlink another account's link", async () => {
    const w = world();
    const macA = await provision(w, MAC_A, ANN);
    const macB = await provision(w, MAC_B, BOB);
    await linked(w, macA, ANN);
    const id = (await call(w, "GET", "/account/cliq/links", macA)).json.links[0].id;
    expect((await call(w, "DELETE", `/account/cliq/links/${id}`, macB)).status).toBe(404);
    expect((await call(w, "GET", "/account/cliq/links", macA)).json.links).toHaveLength(1);
  });

  it("unlinks from the Cliq side, but only through a Mac the link was made through", async () => {
    const w = world();
    const macA = await provision(w, MAC_A, ANN);
    const macB = await provision(w, MAC_B, BOB);
    await linked(w, macA, ANN);
    const who = { dc: "in", orgId: "60001", cliqUserId: "9001" };
    expect((await call(w, "POST", "/account/cliq/unlink-cliq", macB, who)).json).toEqual({ ok: true, unlinked: false });
    expect((await call(w, "GET", "/account/cliq/links", macA)).json.links).toHaveLength(1);
    expect((await call(w, "POST", "/account/cliq/unlink-cliq", macA, who)).json).toEqual({ ok: true, unlinked: true });
    expect((await call(w, "GET", "/account/cliq/links", macA)).json.links).toEqual([]);
    expect((await call(w, "GET", "/account/cliq/links", macA)).json.audit[0].event).toBe("unlinked-from-cliq");
  });

  it("re-linking to another account replaces the old one, and both are told", async () => {
    const w = world();
    const macA = await provision(w, MAC_A, ANN);
    const macB = await provision(w, MAC_B, BOB);
    await linked(w, macA, ANN);
    // The same Cliq user links again, to Bob, through Bob's Mac (channel MAC_B).
    const { nonce } = await linkAs(w, macB, BOB, { channel: MAC_B });
    await call(w, "POST", "/account/cliq/confirm", macB, { nonce, cliqUserId: "9001", answer: "yes" });
    expect((await call(w, "GET", "/account/cliq/links", macA)).json.links).toEqual([]);
    expect((await call(w, "GET", "/account/cliq/links", macA)).json.audit[0].event).toBe("replaced");
    expect((await call(w, "GET", "/account/cliq/links", macB)).json.links).toHaveLength(1);
    // Ann's Mac no longer resolves that Cliq user to anyone.
    expect(
      (await call(w, "POST", "/account/cliq/lookup", macA, { dc: "in", users: [{ orgId: "60001", userId: "9001" }] }))
        .json.links,
    ).toEqual({});
    expect(
      (await call(w, "POST", "/account/cliq/lookup", macB, { dc: "in", users: [{ orgId: "60001", userId: "9001" }] }))
        .json.links,
    ).toEqual({ "60001:9001": "u-bob" });
  });

  it("keeps the audit to the last 50 events", async () => {
    const w = world();
    const mac = await provision(w, MAC_A, ANN);
    for (let i = 0; i < 30; i++) await linked(w, mac, ANN);
    expect((await call(w, "GET", "/account/cliq/links", mac)).json.audit).toHaveLength(50);
  });
});

describe("upkeep", () => {
  it("sweeps expired tickets, their single-use marks and expired pending links", async () => {
    const w = world();
    const mac = await provision(w, MAC_A, ANN);
    await linkAs(w, mac, ANN);
    await ticket(w, mac, { cliqUserId: "9005" });
    const count = (pk: string) => [...w.rows.keys()].filter((key) => key.startsWith(`${pk}\u0000`)).length;
    expect(count("cliq-link-nonces")).toBe(2);
    expect(count("cliq-links-pending")).toBe(1);
    w.clock.t += 6 * MIN;
    await runUpkeep({ store: w.store, people: w.deps.people, now: () => w.clock.t, job: "hourly" });
    expect(count("cliq-link-nonces")).toBe(0);
    expect(count("cliq-links-pending")).toBe(0);
  });
});
