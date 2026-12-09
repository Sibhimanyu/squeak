// "Connect Squeak": a Cliq user becomes one Squeak account (docs/cliq.md, "Linking people"). The relay is the only place
// that knows who is who; the Mac asks it with its own key and never learns more than the links its own account was given.
//
// Relay-owned partitions (none has the `channels/<id>/<kind>` shape, so /doc and /list can never name them):
//   cliq-link-nonces   doc <nonce> = {macUserId, macId, channel, cliqUserId, orgId, dc, name, exp}   a ticket, 5 minutes
//                      doc used.<nonce> = {exp}                                                      its single-use mark
//   cliq-links-pending doc <nonce> = {ticket fields, userId, email, accountName, exp}                a Link waiting for the Cliq-side Yes
//   cliq-links         doc <sha256(dc, org, cliqUserId)> = {dc, orgId, cliqUserId, name, userId, method, at, grants}
//                      `grants`: the Mac accounts (owners) this link was made through; only they may look it up
//   cliq-user-links    doc <userId> = {ids: [link doc id]}                                           an account's links
//   cliq-audit         doc <userId> = {events: [{at, event, name, orgId}]}                           last 50 events per account
//
// The ticket is made by a Mac holding the Cliq bot (its own key, and the channel must be one of its own), so a ticket proves
// "this Mac's bot saw this Cliq user". The page then proves a signed-in person, and the Cliq-side Yes proves the Cliq user is
// the one who asked. Nothing is bound on an email.
const crypto = require("node:crypto");
const {
  CLIQ_NONCES_PK,
  CLIQ_PENDING_PK,
  CLIQ_LINKS_PK,
  CLIQ_USER_LINKS_PK,
  CLIQ_AUDIT_PK,
  CLIQ_TOKENS,
} = require("./relay-keys");
const { CHANNEL } = require("./rules");

const TICKET_TTL_MS = 5 * 60 * 1000;
const PENDING_TTL_MS = 5 * 60 * 1000;
const AUDIT_MAX = 50;
const LINKS_MAX_PER_USER = 20;
const LOOKUP_MAX = 50;
/** Zoho's data centres, as the photo flow's accounts hosts spell them (handler.js ZOHO_ACCOUNTS). */
const DC = /^(com|in|eu|com\.au|jp|com\.cn|sa|ca|uk)$/;
const CLIQ_ID = /^[A-Za-z0-9_.-]{1,64}$/;
const NONCE = /^[A-Za-z0-9_-]{32}$/;
const LINK_ID = /^[A-Za-z0-9_-]{43}$/;
const NAME = /^[^\u0000-\u001f\u007f]{0,80}$/u;
const METHOD = "cliq-confirm";

const parse = (json) => {
  if (json === null || json === undefined) return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
};
const linkId = (dc, orgId, cliqUserId) =>
  crypto.createHash("sha256").update(`squeak-cliq-link\n${dc}\n${orgId}\n${cliqUserId}`).digest("base64url");
const onlyKeys = (body, keys) =>
  body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).every((k) => keys.includes(k));

/** `createCliqLinks({store, tenants, now?})`. Every method answers `{status, body}` (the routes send it as it is). */
function createCliqLinks({ store, tenants, people, now = Date.now }) {
  const put = (pk, doc, value) => store.put(pk, doc, JSON.stringify(value));
  const read = async (pk, doc) => parse(await store.get(pk, doc));

  async function audit(userId, event, link) {
    if (typeof userId !== "string" || !userId) return;
    const row = (await read(CLIQ_AUDIT_PK, userId)) || { events: [] };
    const events = Array.isArray(row.events) ? row.events : [];
    events.push({ at: now(), event, name: link.name || "", orgId: link.orgId || "", dc: link.dc || "" });
    await put(CLIQ_AUDIT_PK, userId, { events: events.slice(-AUDIT_MAX) });
  }

  async function userLinks(userId) {
    const row = await read(CLIQ_USER_LINKS_PK, userId);
    return row && Array.isArray(row.ids) ? row.ids.filter((id) => LINK_ID.test(id)) : [];
  }
  const setUserLinks = (userId, ids) =>
    ids.length === 0 ? store.del(CLIQ_USER_LINKS_PK, userId) : put(CLIQ_USER_LINKS_PK, userId, { ids });

  /** A Mac asks for a ticket for a Cliq user its bot just heard. */
  async function issueTicket(mac, body) {
    if (!onlyKeys(body, ["channel", "cliqUserId", "orgId", "dc", "name"]))
      return { status: 400, body: { error: "body" } };
    if (typeof body.channel !== "string" || !CHANNEL.test(body.channel))
      return { status: 400, body: { error: "channel" } };
    if (typeof body.cliqUserId !== "string" || !CLIQ_ID.test(body.cliqUserId))
      return { status: 400, body: { error: "cliqUserId" } };
    if (typeof body.orgId !== "string" || !CLIQ_ID.test(body.orgId)) return { status: 400, body: { error: "orgId" } };
    // The data centre is chosen from a list, never taken as a host from the request.
    if (typeof body.dc !== "string" || !DC.test(body.dc)) return { status: 400, body: { error: "dc" } };
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!NAME.test(name)) return { status: 400, body: { error: "name" } };
    // The channel must be one this Mac registered a Cliq ingest token for: a ticket means "this Mac's own bot saw this user".
    const registered = await read(CLIQ_TOKENS, body.channel);
    if (!registered || registered.macId !== mac.macId || !(await tenants.channelAllowed(mac, body.channel)))
      return { status: 403, body: { error: "channel" } };
    const nonce = crypto.randomBytes(24).toString("base64url");
    const exp = now() + TICKET_TTL_MS;
    await put(CLIQ_NONCES_PK, nonce, {
      macUserId: mac.userId,
      macId: mac.macId,
      channel: body.channel,
      cliqUserId: body.cliqUserId,
      orgId: body.orgId,
      dc: body.dc,
      name,
      exp,
    });
    return { status: 200, body: { nonce, expiresAt: exp } };
  }

  /** The ticket behind a nonce while it is unused and unexpired, else null. Reading changes nothing. */
  async function ticketOf(nonce) {
    if (typeof nonce !== "string" || !NONCE.test(nonce)) return null;
    const t = await read(CLIQ_NONCES_PK, nonce);
    if (!t || typeof t.exp !== "number" || t.exp <= now()) return null;
    if (await store.get(CLIQ_NONCES_PK, `used.${nonce}`)) return null;
    return t;
  }

  /**
   * Spends a ticket: false when another request already did. The mark is claimed atomically where the store can
   * (Catalyst NoSQL insert), so two clicks at once cannot both link.
   */
  async function spend(nonce, ticket) {
    const mark = JSON.stringify({ exp: ticket.exp });
    if (typeof store.claim === "function") {
      if (!(await store.claim(CLIQ_NONCES_PK, `used.${nonce}`, mark))) return false;
    } else {
      if (await store.get(CLIQ_NONCES_PK, `used.${nonce}`)) return false;
      await store.put(CLIQ_NONCES_PK, `used.${nonce}`, mark);
    }
    await store.del(CLIQ_NONCES_PK, nonce);
    return true;
  }

  /** The signed-in person pressed Link on the confirm screen: a pending link, waiting for the Cliq-side Yes. */
  async function startLink(user, nonce) {
    const ticket = await ticketOf(nonce);
    if (!ticket) return { status: 410, body: { error: "expired" } };
    if (!(await spend(nonce, ticket))) return { status: 410, body: { error: "expired" } };
    const existing = await userLinks(user.userId);
    const id = linkId(ticket.dc, ticket.orgId, ticket.cliqUserId);
    if (existing.length >= LINKS_MAX_PER_USER && !existing.includes(id))
      return { status: 409, body: { error: "limit" } };
    await put(CLIQ_PENDING_PK, nonce, {
      macUserId: ticket.macUserId,
      macId: ticket.macId,
      channel: ticket.channel,
      cliqUserId: ticket.cliqUserId,
      orgId: ticket.orgId,
      dc: ticket.dc,
      name: ticket.name,
      userId: user.userId,
      email: user.email,
      accountName: user.name || "",
      exp: now() + PENDING_TTL_MS,
    });
    await audit(user.userId, "link-started", ticket);
    return { status: 200, body: { ok: true } };
  }

  /** What a Mac may know about a ticket it asked for. */
  async function status(mac, body) {
    if (!onlyKeys(body, ["nonce"]) || typeof body.nonce !== "string" || !NONCE.test(body.nonce))
      return { status: 400, body: { error: "nonce" } };
    const pending = await read(CLIQ_PENDING_PK, body.nonce);
    if (pending && pending.macUserId === mac.userId && typeof pending.exp === "number" && pending.exp > now())
      return { status: 200, body: { state: "pending", email: pending.email, cliqUserId: pending.cliqUserId } };
    const ticket = await read(CLIQ_NONCES_PK, body.nonce);
    if (ticket && ticket.macUserId === mac.userId && ticket.exp > now())
      return { status: 200, body: { state: "waiting" } };
    return { status: 200, body: { state: "gone" } };
  }

  /** The Cliq user answered "Was this you?". Only the same Cliq user's Yes, inside the five minutes, links. */
  async function confirm(mac, body) {
    if (!onlyKeys(body, ["nonce", "cliqUserId", "answer"])) return { status: 400, body: { error: "body" } };
    if (typeof body.nonce !== "string" || !NONCE.test(body.nonce)) return { status: 400, body: { error: "nonce" } };
    if (typeof body.cliqUserId !== "string" || !CLIQ_ID.test(body.cliqUserId))
      return { status: 400, body: { error: "cliqUserId" } };
    if (body.answer !== "yes" && body.answer !== "no") return { status: 400, body: { error: "answer" } };
    const p = await read(CLIQ_PENDING_PK, body.nonce);
    if (!p || p.macUserId !== mac.userId || typeof p.exp !== "number" || p.exp <= now())
      return { status: 410, body: { error: "expired" } };
    // Someone else's tap on this card is not an answer: it leaves the pending link alone.
    if (p.cliqUserId !== body.cliqUserId) return { status: 403, body: { error: "cliq-user" } };
    await store.del(CLIQ_PENDING_PK, body.nonce);
    if (body.answer === "no") {
      await audit(p.userId, "declined", p);
      return { status: 200, body: { ok: true, linked: false } };
    }
    const id = linkId(p.dc, p.orgId, p.cliqUserId);
    const before = await read(CLIQ_LINKS_PK, id);
    const grants = { ...(before && before.userId === p.userId && before.grants ? before.grants : {}) };
    grants[p.macUserId] = now();
    await put(CLIQ_LINKS_PK, id, {
      dc: p.dc,
      orgId: p.orgId,
      cliqUserId: p.cliqUserId,
      name: p.name,
      userId: p.userId,
      method: METHOD,
      at: now(),
      grants,
    });
    const mine = await userLinks(p.userId);
    if (!mine.includes(id)) await setUserLinks(p.userId, [...mine, id]);
    // Re-linking replaces the old account, and both are told.
    if (before && before.userId !== p.userId) {
      await setUserLinks(
        before.userId,
        (await userLinks(before.userId)).filter((x) => x !== id),
      );
      await audit(before.userId, "replaced", before);
    }
    await audit(p.userId, "linked", p);
    return { status: 200, body: { ok: true, linked: true, name: p.name } };
  }

  // Start at the owned Pond's current memberships and follow the same grants as the live lookup.
  async function directory(mac, body) {
    if (
      !onlyKeys(body, ["dc", "pondId"]) ||
      !DC.test(body.dc) ||
      typeof body.pondId !== "string" ||
      !CHANNEL.test(body.pondId)
    )
      return { status: 400, body: { error: "pond" } };
    const pond = await people?.getPond(body.pondId);
    if (!pond || pond.ownerUserId !== mac.userId) return { status: 403, body: { error: "pond" } };
    const links = [];
    for (const member of await people.membersOf(body.pondId)) {
      for (const id of await userLinks(member.userId)) {
        const row = await read(CLIQ_LINKS_PK, id);
        if (row?.userId === member.userId && row.dc === body.dc && typeof row.grants?.[mac.userId] === "number")
          links.push({ accountId: member.userId, name: member.name, cliqUserId: row.cliqUserId });
      }
    }
    return { status: 200, body: { links } };
  }

  /** Who are these Cliq users, among the links this Mac's account was given. A Mac never learns of any other. */
  async function lookup(mac, body) {
    if (body?.pondId !== undefined) return directory(mac, body);
    if (!onlyKeys(body, ["dc", "users"]) || typeof body.dc !== "string" || !DC.test(body.dc))
      return { status: 400, body: { error: "dc" } };
    const users = Array.isArray(body.users) ? body.users : null;
    if (!users || users.length > LOOKUP_MAX) return { status: 400, body: { error: "users" } };
    const links = {};
    for (const u of users) {
      if (
        !u ||
        typeof u.orgId !== "string" ||
        !CLIQ_ID.test(u.orgId) ||
        typeof u.userId !== "string" ||
        !CLIQ_ID.test(u.userId)
      )
        return { status: 400, body: { error: "users" } };
      const row = await read(CLIQ_LINKS_PK, linkId(body.dc, u.orgId, u.userId));
      if (row && row.grants && typeof row.grants[mac.userId] === "number") links[`${u.orgId}:${u.userId}`] = row.userId;
    }
    return { status: 200, body: { links } };
  }

  async function removeLink(id, row, event) {
    await store.del(CLIQ_LINKS_PK, id);
    await setUserLinks(
      row.userId,
      (await userLinks(row.userId)).filter((x) => x !== id),
    );
    await audit(row.userId, event, row);
  }

  /** `/squeak unlink-me` typed in Cliq (its record is signed by this Mac's handlers): the Cliq user's own link goes. */
  async function unlinkFromCliq(mac, body) {
    if (!onlyKeys(body, ["dc", "orgId", "cliqUserId"])) return { status: 400, body: { error: "body" } };
    if (typeof body.dc !== "string" || !DC.test(body.dc)) return { status: 400, body: { error: "dc" } };
    if (typeof body.orgId !== "string" || !CLIQ_ID.test(body.orgId)) return { status: 400, body: { error: "orgId" } };
    if (typeof body.cliqUserId !== "string" || !CLIQ_ID.test(body.cliqUserId))
      return { status: 400, body: { error: "cliqUserId" } };
    const id = linkId(body.dc, body.orgId, body.cliqUserId);
    const row = await read(CLIQ_LINKS_PK, id);
    // Only through a Mac the link was made through: any other Mac's bot has no say.
    if (!row || !row.grants || typeof row.grants[mac.userId] !== "number")
      return { status: 200, body: { ok: true, unlinked: false } };
    await removeLink(id, row, "unlinked-from-cliq");
    return { status: 200, body: { ok: true, unlinked: true } };
  }

  /** Settings, Account, "Linked accounts": this account's links and what happened to them. */
  async function list(mac) {
    const links = [];
    for (const id of await userLinks(mac.userId)) {
      const row = await read(CLIQ_LINKS_PK, id);
      if (row && row.userId === mac.userId)
        links.push({ id, name: row.name, orgId: row.orgId, dc: row.dc, method: row.method, at: row.at });
    }
    links.sort((a, b) => b.at - a.at);
    const log = await read(CLIQ_AUDIT_PK, mac.userId);
    const audit = (log && Array.isArray(log.events) ? log.events : []).slice().reverse();
    return { status: 200, body: { links, audit } };
  }

  /** Unlink from the Mac app: only the account's own links. */
  async function unlink(mac, id) {
    if (typeof id !== "string" || !LINK_ID.test(id)) return { status: 400, body: { error: "id" } };
    const row = await read(CLIQ_LINKS_PK, id);
    if (!row || row.userId !== mac.userId) return { status: 404, body: { error: "link" } };
    await removeLink(id, row, "unlinked");
    return { status: 200, body: { ok: true } };
  }

  return { issueTicket, ticketOf, startLink, status, confirm, lookup, unlinkFromCliq, list, unlink, TICKET_TTL_MS };
}

module.exports = { createCliqLinks, TICKET_TTL_MS, PENDING_TTL_MS, DC };
