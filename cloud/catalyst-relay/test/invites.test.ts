// Invitations over the relay's routes (issue #126, docs/spec.md "People and remote"): the invite is one relay record, email
// only, and every surface draws it. The people-table rules (every transition, the cap) are in people.test.ts; this proves the
// routes: who may call them, the plain refusals, the email, the masked wrong-address answer, and that the old code, link and
// guest paths are gone.
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const { createRelay } = require(`${fn}handler.js`);
const { createPeople } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const scoped = require(`${fn}scoped.js`);
const schema = require(`${fn}people-schema.json`);

const KEY = "k".repeat(43);
const POND = "P".repeat(32);
const OTHER = "Q".repeat(32);
const DAY = 24 * 60 * 60 * 1000;

function world(opts: { mail?: boolean; failMail?: boolean } = {}) {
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
  const published: string[] = [];
  const clock = { t: Date.now() };
  const people = createPeople({ tables: createMemoryTables(schema), now: () => clock.t });
  const sent: Array<{ to: string; subject: string; text: string; html: string }> = [];
  const deps: Record<string, unknown> = {
    key: KEY,
    store,
    people,
    now: () => clock.t,
    mailRetryMs: 0,
    streams: {
      channelId: async () => "chan",
      publish: async (_id: string, text: string) => void published.push(text),
      token: async () => ({}),
    },
    ...(opts.mail === false
      ? {}
      : {
          mail: {
            send: async (m: (typeof sent)[number]) => {
              if (opts.failMail) throw new Error("SDK secret detail");
              sent.push(m);
            },
          },
        }),
  };
  return { rows, deps, people, sent, clock, published };
}

async function call(deps: unknown, method: string, url: string, headers: Record<string, string>, body?: unknown) {
  const req: any = new EventEmitter();
  req.method = method;
  req.url = `/server/squeak_relay${url}`;
  req.headers = headers;
  let status = 0;
  let text = "";
  const res: any = { writeHead: (s: number) => void (status = s), end: (t?: string) => void (text = t ?? "") };
  const done = createRelay(deps)(req, res);
  setImmediate(() => {
    if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body)));
    req.emit("end");
  });
  await done;
  return { status, text, json: text ? JSON.parse(text) : undefined };
}

/** An account's token: the user id is the local part, its address `<id>@example.com`. */
const as = (userId: string, email = `${userId}@example.com`) => ({
  "x-squeak-account": scoped.issueAppToken(KEY, userId, email, Date.now(), 3_600_000).token,
});

const invite = (deps: unknown, from: string, emails: string[], role = "member", pondId = POND) =>
  call(deps, "POST", `/ponds/${pondId}/invites`, as(from), { emails, role, pondName: "greenroom" });
const listing = (deps: unknown, from: string, pondId = POND) =>
  call(deps, "GET", `/ponds/${pondId}/invites`, as(from), undefined);
const act = (deps: unknown, from: string, inviteId: string, action: string, body: unknown = {}) =>
  call(deps, "POST", `/ponds/${POND}/invites/${inviteId}/${action}`, as(from), body);
const mine = (deps: unknown, who: string, email?: string) => call(deps, "GET", "/invites", as(who, email), undefined);
const answer = (deps: unknown, who: string, id: string, what: "accept" | "decline", email?: string) =>
  call(deps, "POST", `/account/invitations/${id}/${what === "accept" ? "join" : "decline"}`, as(who, email), {});

describe("invitations by email (routes)", () => {
  it("the first invite makes the Pond exist in the cloud with the caller as Owner, and sends the email", async () => {
    const { deps, people, sent } = world();
    const r = await invite(deps, "sibhi", ["Asha@Example.com"]);
    expect(r.status).toBe(200);
    expect(r.json.results).toHaveLength(1);
    const made = r.json.results[0];
    expect(made).toMatchObject({ email: "asha@example.com", ok: true, mailed: true });
    expect(made.invite).toMatchObject({ state: "pending", role: "member", invitedBy: "sibhi" });
    expect(made.invite.expiresAt - made.invite.createdAt).toBe(7 * DAY);
    expect(await people.getPond(POND)).toMatchObject({ name: "greenroom", ownerUserId: "sibhi" });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("asha@example.com");
    expect(sent[0]!.text).toContain(`https://squeak.onslate.in/invite?code=${made.invite.inviteId}`);
    expect(sent[0]!.text).not.toContain("/join#");
    // Only the To line has the address; the body shows it masked, with the new subject and an Open invitation button.
    expect(sent[0]!.subject).toMatch(/ invited you to greenroom on Squeak$/);
    for (const body of [sent[0]!.text, sent[0]!.html]) expect(body).not.toContain("asha@example.com");
    expect(sent[0]!.html).toContain("Open invitation");
    expect(sent[0]!.text).toContain("a***@e***.com");
  });

  it("only the Owner invites, lists and acts: everyone else is refused", async () => {
    const { deps } = world();
    const made = (await invite(deps, "sibhi", ["asha@example.com"])).json.results[0].invite;
    expect((await invite(deps, "eve", ["x@example.com"])).status).toBe(403);
    expect((await listing(deps, "eve")).status).toBe(403);
    expect((await act(deps, "eve", made.inviteId, "withdraw")).status).toBe(403);
    expect(
      (await call(deps, "POST", `/ponds/${POND}/invites`, {}, { emails: ["x@example.com"], role: "member" })).status,
    ).toBe(401);
    expect((await listing(deps, "sibhi")).json.invites).toHaveLength(1);
    // A Pond nobody has shared yet lists nothing.
    expect((await listing(deps, "sibhi", OTHER)).json).toEqual({ invites: [], invitations: [] });
  });

  it("the Owner sees the one record: states and times, Joined, Declined, Expired, Withdrawn, then clears after 7 days", async () => {
    const { deps, clock, people } = world();
    await people.upsertAccount({ userId: "asha", email: "asha@example.com", name: "Asha Rao" });
    const ids: Record<string, string> = {};
    for (const who of ["asha", "bea", "cy", "di"]) {
      const r = await invite(deps, "sibhi", [`${who}@example.com`], who === "cy" ? "viewer" : "member");
      ids[who] = r.json.results[0].invite.inviteId;
    }
    clock.t += 1000;
    expect((await answer(deps, "asha", ids.asha!, "accept")).json.invitation.state).toBe("joined");
    clock.t += 1000;
    expect((await answer(deps, "bea", ids.bea!, "decline")).json.invitation).toMatchObject({ state: "declined" });
    expect((await act(deps, "sibhi", ids.cy!, "withdraw")).json.invite).toMatchObject({ state: "withdrawn" });
    const states = Object.fromEntries(
      (await listing(deps, "sibhi")).json.invites.map((i: any) => [i.email.split("@")[0], i.state]),
    );
    expect(states).toEqual({ asha: "joined", bea: "declined", cy: "withdrawn", di: "pending" });
    const asha = (await listing(deps, "sibhi")).json.invites.find((i: any) => i.email.startsWith("asha"));
    expect(asha).toMatchObject({ name: "Asha Rao", settledAt: expect.any(Number) });
    clock.t += 7 * DAY;
    const after = (await listing(deps, "sibhi")).json.invites;
    expect(after.map((i: any) => [i.email.split("@")[0], i.state])).toEqual([["di", "expired"]]);
    clock.t += 8 * DAY;
    expect((await listing(deps, "sibhi")).json.invites).toEqual([]);
  });

  it("Resend sends the email again for a pending invite only; Withdraw ends it; Invite again replaces a finished one", async () => {
    const { deps, sent } = world();
    const first = (await invite(deps, "sibhi", ["asha@example.com"])).json.results[0].invite;
    const resent = await act(deps, "sibhi", first.inviteId, "resend");
    expect(resent.json).toMatchObject({ mailed: true, invite: { inviteId: first.inviteId, state: "pending" } });
    expect(sent.map((m) => m.to)).toEqual(["asha@example.com", "asha@example.com"]);
    expect((await act(deps, "sibhi", first.inviteId, "again")).json).toMatchObject({ error: "still-pending" });
    expect((await act(deps, "sibhi", first.inviteId, "withdraw")).json.invite.state).toBe("withdrawn");
    const gone = await act(deps, "sibhi", first.inviteId, "resend");
    expect(gone.status).toBe(409);
    expect(gone.json.message).toBe("That invitation is no longer waiting.");
    expect(gone.json.invitation).toMatchObject({ state: "withdrawn" }); // a refusal carries the fresh view
    // Withdraw is safe to repeat: it answers the withdrawn invitation again.
    expect((await act(deps, "sibhi", first.inviteId, "withdraw")).json.invitation.state).toBe("withdrawn");
    const again = await act(deps, "sibhi", first.inviteId, "again", { role: "viewer" });
    expect(again.json.invite).toMatchObject({ email: "asha@example.com", role: "viewer", state: "pending" });
    expect(again.json.invite.inviteId).not.toBe(first.inviteId);
    expect(sent).toHaveLength(3);
    const list = (await listing(deps, "sibhi")).json.invites;
    expect(list).toHaveLength(1);
    expect(list[0].inviteId).toBe(again.json.invite.inviteId);
    expect((await act(deps, "sibhi", "nope", "resend")).status).toBe(404);
    expect((await act(deps, "sibhi", again.json.invite.inviteId, "nonsense")).status).toBe(401);
  });

  it("a mail that fails leaves the invite pending (Resend tries again) and never shows the provider's words", async () => {
    const { deps } = world({ failMail: true });
    const r = await invite(deps, "sibhi", ["asha@example.com"]);
    expect(r.status).toBe(200);
    // The answer does not wait for the email: it says the row is written and the email is queued.
    expect(r.json.results[0]).toMatchObject({ ok: true, status: "invited", queued: true });
    expect(r.text).not.toContain("SDK secret");
    // After the retries gave up the Owner's list says so ("Email not delivered · Resend").
    const failed = (await listing(deps, "sibhi")).json.invites[0];
    expect(failed).toMatchObject({ state: "pending", emailFailed: true });
    const none = world({ mail: false });
    await invite(none.deps, "sibhi", ["asha@example.com"]);
    expect((await listing(none.deps, "sibhi")).json.invites[0]).toMatchObject({ emailFailed: true });
  });

  it("the invited person sees pending invitations for their verified address and Joins: a Member at once", async () => {
    const { deps, people, rows } = world();
    const made = (await invite(deps, "sibhi", ["asha@example.com"], "viewer")).json.results[0].invite;
    await people.upsertAccount({ userId: "sibhi", email: "sibhi@example.com", name: "Sibhi" });
    const waiting = await mine(deps, "asha");
    // The old rows (inviter as a string) stay for older apps; the views ride in `invitations` and in each row.
    expect(waiting.json.invites).toEqual([
      {
        inviteId: made.inviteId,
        pondId: POND,
        pond: "greenroom",
        inviter: "Sibhi",
        role: "viewer",
        state: "pending",
        expiresAt: made.expiresAt,
        invitation: waiting.json.invitations[0],
      },
    ]);
    expect(waiting.json.invitations[0]).toEqual({
      inviteId: made.inviteId,
      pondId: POND,
      pondName: "greenroom",
      inviter: { name: "Sibhi" },
      role: "viewer",
      state: "pending",
      youAreMember: false,
      expiresAt: made.expiresAt,
      createdAt: made.createdAt,
    });
    const viaNew = await call(deps, "GET", "/account/invitations", as("asha"), undefined);
    expect(viaNew.json.invitations).toEqual(waiting.json.invitations);
    expect((await mine(deps, "bea")).json.invites).toEqual([]);
    const joined = await answer(deps, "asha", made.inviteId, "accept");
    expect(joined.json.invitation).toMatchObject({ state: "joined" });
    expect(await people.membershipOf(POND, "asha")).toMatchObject({ role: "viewer" });
    // Joined, but the Owner's Mac has not opened the Pond to the account yet: still listed, as Connecting (state "joined").
    expect((await mine(deps, "asha")).json.invites).toEqual([
      expect.objectContaining({ inviteId: made.inviteId, pondId: POND, state: "joined", inviter: "Sibhi" }),
    ]);
    // The Owner's Mac lists the account in the Pond's index: the Pond is the account's now, so the invitation goes.
    rows.set(`acctponds/asha\u0000${POND}`, JSON.stringify({ v: 1, ownerKey: "A".repeat(87) }));
    expect((await mine(deps, "asha")).json.invites).toEqual([]);
    // Joining again (a retry, a second device) is the same success, not "already used".
    const again = await answer(deps, "asha", made.inviteId, "accept");
    expect([again.status, again.json.invitation.state, again.json.pondId]).toEqual([200, "joined", POND]);
  });
});

describe("invitations from the Owner's Mac (its own key)", () => {
  const MAC = "M".repeat(30);
  const MAC_KEY = "m".repeat(43);
  const mac = () => {
    const w = world();
    const hash = require("node:crypto").createHash("sha256").update(MAC_KEY).digest("base64url");
    w.rows.set(`mac-keys\u0000${hash}`, JSON.stringify({ userId: "sibhi", macId: MAC, createdAt: 1 }));
    w.rows.set(`mac-owners\u0000${MAC}`, JSON.stringify({ userId: "sibhi", channels: 0 }));
    w.rows.set(`maclinks\u0000${MAC}`, JSON.stringify({ userId: "sibhi", email: "sibhi@example.com" }));
    w.rows.set(`names\u0000sibhi`, JSON.stringify({ name: "Sibhi", email: "sibhi@example.com" }));
    return w;
  };
  const asMac = (deps: unknown, method: string, url: string, body?: unknown) =>
    call(deps, method, url, { "x-squeak-mac-key": MAC_KEY, "x-squeak-client": "mac/2.35.0" }, body);

  it("the Mac's account becomes the Owner, the email names who invited, and the same Mac lists, withdraws and invites again", async () => {
    const { deps, people, sent } = mac();
    const r = await asMac(deps, "POST", `/ponds/${POND}/invites`, {
      emails: ["asha@example.com"],
      role: "viewer",
      pondName: "greenroom",
    });
    expect(r.status).toBe(200);
    expect(await people.getPond(POND)).toMatchObject({ ownerUserId: "sibhi" });
    expect(sent[0]!.subject).toBe("Sibhi invited you to greenroom on Squeak");
    const id = r.json.results[0].invite.inviteId;
    expect((await asMac(deps, "GET", `/ponds/${POND}/invites`)).json.invites[0]).toMatchObject({
      inviteId: id,
      role: "viewer",
    });
    expect((await asMac(deps, "POST", `/ponds/${POND}/invites/${id}/withdraw`, {})).json.invite.state).toBe(
      "withdrawn",
    );
    const again = await asMac(deps, "POST", `/ponds/${POND}/invites/${id}/again`, {});
    expect(again.json.invite).toMatchObject({ state: "pending", role: "viewer" });
  });

  it("an unknown Mac key is refused, and the operator's key has no account to invite as", async () => {
    const { deps } = mac();
    await asMac(deps, "POST", `/ponds/${POND}/invites`, {
      emails: ["asha@example.com"],
      role: "member",
      pondName: "g",
    });
    expect((await call(deps, "GET", `/ponds/${POND}/invites`, { "x-squeak-relay": KEY })).status).toBe(401);
    expect(
      (
        await call(deps, "GET", `/ponds/${POND}/invites`, {
          "x-squeak-mac-key": "z".repeat(43),
          "x-squeak-client": "mac/2.35.0",
        })
      ).status,
    ).toBe(401);
  });
});

describe("the web's Ponds-screen verbs use the same lifecycle", () => {
  it("/account/invitations join and decline settle the one record, wake the Owner's Mac, and keep the address check", async () => {
    const { deps, published, people } = world();
    const [a, b] = (await invite(deps, "sibhi", ["asha@example.com", "bea@example.com"])).json.results;
    published.length = 0;
    const join = await call(deps, "POST", `/account/invitations/${a.invite.inviteId}/join`, as("asha"), {});
    expect([join.status, join.json]).toMatchObject([
      200,
      { pondId: POND, pond: { pondId: POND, name: "greenroom" }, invitation: { state: "joined", youAreMember: true } },
    ]);
    expect(published.length).toBeGreaterThan(0);
    expect(await people.membershipOf(POND, "asha")).toMatchObject({ role: "member" });
    published.length = 0;
    const eve = await call(deps, "POST", `/account/invitations/${b.invite.inviteId}/decline`, as("eve"), {});
    expect(eve.status).toBe(403);
    expect(published).toEqual([]);
    const declined = await call(deps, "POST", `/account/invitations/${b.invite.inviteId}/decline`, as("bea"), {});
    expect([declined.status, declined.json.invitation.state]).toEqual([200, "declined"]);
    expect(published.length).toBeGreaterThan(0);
    const again = await call(deps, "POST", `/account/invitations/${b.invite.inviteId}/join`, as("bea"), {});
    expect([again.status, again.json]).toMatchObject([
      409,
      { error: "state", state: "declined", code: "was-declined", invitation: { state: "declined" } },
    ]);
  });
});

describe("one Join route, no old aliases, batch invite, instant send (issue #141)", () => {
  it("a Mac's own key can Join and read the list through the one route", async () => {
    const w = world();
    const MACID = "N".repeat(30);
    const MKEY = "n".repeat(43);
    const hash = require("node:crypto").createHash("sha256").update(MKEY).digest("base64url");
    w.rows.set(`mac-keys\u0000${hash}`, JSON.stringify({ userId: "asha", macId: MACID, createdAt: 1 }));
    w.rows.set(`mac-owners\u0000${MACID}`, JSON.stringify({ userId: "asha", channels: 0 }));
    w.rows.set(`maclinks\u0000${MACID}`, JSON.stringify({ userId: "asha", email: "asha@example.com" }));
    const made = (await invite(w.deps, "sibhi", ["asha@example.com"])).json.results[0].invite;
    const hdr = {
      "x-squeak-mac-key": MKEY,
      "x-squeak-client": "mac/2.36.0",
      "x-squeak-account-name": encodeURIComponent("Asha Rao"),
    };
    const list = await call(w.deps, "GET", "/account/invitations", hdr, undefined);
    expect(list.json.invitations.map((v: any) => v.inviteId)).toEqual([made.inviteId]);
    const joined = await call(w.deps, "POST", `/account/invitations/${made.inviteId}/join`, hdr, {});
    expect(joined.json).toMatchObject({ pondId: POND, invitation: { state: "joined", youAreMember: true } });
    // The name the Mac sent is kept, and an empty one later never blanks it.
    expect((await w.people.getAccount("asha")).name).toBe("Asha Rao");
    await call(w.deps, "GET", "/account/invitations", { ...hdr, "x-squeak-account-name": "" }, undefined);
    expect((await w.people.getAccount("asha")).name).toBe("Asha Rao");
  });
});

const mine_ = (deps: unknown, who: string) => call(deps, "GET", "/invites", as(who), undefined);

describe("sharing a Pond before inviting (issue #143)", () => {
  const share = (deps: unknown, from: string, name = "greenroom", pondId = POND) =>
    call(deps, "POST", `/ponds/${pondId}/share`, as(from), { name });
  const bare = (deps: unknown, from: string, emails: string[], pondId = POND) =>
    call(deps, "POST", `/ponds/${pondId}/invites`, as(from), { emails, role: "member" });

  it("refuses an invite to a Pond the relay was not told about, until the Owner's Mac shares it", async () => {
    const { deps, people, sent } = world();
    const refused = await bare(deps, "sibhi", ["asha@example.com"]);
    expect(refused.status).toBe(404);
    expect(refused.json).toMatchObject({ error: "unknown-pond" });
    expect(await people.getPond(POND)).toBeNull();
    expect(sent).toHaveLength(0);

    const shared = await share(deps, "sibhi");
    expect(shared.status).toBe(200);
    expect(await people.getPond(POND)).toMatchObject({ name: "greenroom", ownerUserId: "sibhi" });
    const after = await bare(deps, "sibhi", ["asha@example.com"]);
    expect(after.json.results[0]).toMatchObject({ ok: true, status: "invited" });
  });
});
