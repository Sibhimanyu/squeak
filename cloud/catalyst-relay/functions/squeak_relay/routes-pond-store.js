// The pond-store family's routes: the /doc and /list store, the /changes feed, and the pond-scoped tokens (/pond-token,
// /pond-revoke). It owns matching and these bodies; it never reads a raw header (it takes the principal `c.who`).
const { MAX_BODY, parseDocPath, parseKindPath, validDoc } = require("./rules");
const { NO_KEY_PUT_KINDS: NO_KEY_PUT } = require("./kinds");

/** The one history document that wakes readers (the index); pages are read by id from it, so they stay quiet. */
const HIST_INDEX = "idx";

const ROUTES = [
  {
    id: "GET /changes (account token)",
    stage: "scoped",
    // A signed-in account reads its Pond's changes if the people tables say it is a member (people.js isMember); a Pond
    // that is not theirs, a removed member and a Relay without the tables all read as 403, never as an empty feed.
    match: (c) => c.route === "/changes" && !c.mac && c.who.accountToken && !c.who.relay,
    async run(x, c) {
      const { send, NO_STORE, scoped } = x;
      if (c.method !== "GET") return send(c.res, 405, {});
      const user = await x.accountUser(c.req, true);
      if (!user) return send(c.res, 401, undefined, NO_STORE);
      const pondId = c.url.searchParams.get("pond");
      if (!scoped.POND.test(pondId || "") || !(await x.deps.people.isMember(pondId, user.userId)))
        return send(c.res, 403, {}, NO_STORE);
      return await x.sendChanges(c.res, c.url, pondId);
    },
  },
  {
    id: "POST /pond-token, /pond-revoke",
    stage: "keyed",
    match: ({ route }) => route === "/pond-token" || route === "/pond-revoke",
    async run(x, c) {
      const { send, scoped, deps, tenants, pondAccess } = x;
      const { req, res, route, method, mac } = c;
      if (method !== "POST") return send(res, 405, {});
      const body = await x.readJson(req, 1024);
      if (typeof body.pondId !== "string" || typeof body.memberId !== "string") return send(res, 400, { error: "ids" });
      if (mac && !(await tenants.channelAllowed(mac, body.pondId))) return send(res, 403, {});
      if (route === "/pond-revoke") {
        if (!scoped.POND.test(body.pondId) || !scoped.MEMBER.test(body.memberId))
          return send(res, 400, { error: "ids" });
        await pondAccess.refuseMember(body.pondId, body.memberId);
        return send(res, 204);
      }
      const issued = scoped.issue(
        deps.key,
        body.pondId,
        body.memberId,
        Date.now(),
        body.ttlSec,
        body.scope === undefined ? "guest" : body.scope,
      );
      if (!issued) return send(res, 400, { error: "ids" });
      // A new token for a member lifts an earlier revocation (a removed guest who is invited again).
      await pondAccess.admitMember(body.pondId, body.memberId);
      if (deps.streams.pondChannelId) await deps.streams.pondChannelId(body.pondId, true).catch(() => null);
      return send(res, 200, issued);
    },
  },
  {
    id: "/doc",
    stage: "keyed",
    match: (c) => c.route === "/doc",
    async run(x, c) {
      const { send, deps, tenants, roomCloud, blobs } = x;
      const { req, res, url, method, who, mac } = c;
      const parsed = parseDocPath(url.searchParams.get("path"));
      if (!parsed) return send(res, 400, { error: "path" });
      if (mac && !(await tenants.channelAllowed(mac, parsed.channel))) return send(res, 403, {});
      if (method === "GET") {
        const json = await deps.store.get(parsed.pk, parsed.doc);
        if (json === null || json === undefined) return send(res, 404, {});
        return send(res, 200, { doc: JSON.parse(json) });
      }
      if ((method === "PUT" || method === "DELETE") && parsed.kind === "hist") {
        // History in the cloud: written and deleted only by the Mac holding the channel's write token (the operator's
        // key too), capped per account. A device that merely holds the channel's key reads, and cannot write.
        const hg = who.hist;
        const writer = mac ? await tenants.authenticateHist(parsed.channel, Array.isArray(hg) ? "" : hg) : null;
        if (mac && !writer) return send(res, 403, {});
        const owner = writer ? writer.userId : null;
        const was = await deps.store.get(parsed.pk, parsed.doc);
        const before = was === null || was === undefined ? null : Buffer.byteLength(was);
        if (method === "DELETE") {
          await deps.store.del(parsed.pk, parsed.doc);
          if (owner && before !== null) await tenants.histApply(owner, -before, -1);
          await x.channelWrote(parsed);
          if (parsed.doc === HIST_INDEX) await x.publishNotice(parsed.pk, parsed.doc);
          return send(res, 204);
        }
        const body = await x.readJson(req, MAX_BODY);
        if (!validDoc(body.doc)) return send(res, 400, { error: "doc" });
        const stored = JSON.stringify(body.doc);
        const size = Buffer.byteLength(stored);
        if (mac && !(await tenants.chargeRequest(mac))) return send(res, 429, { error: "quota" });
        if (owner && !(await tenants.histApply(owner, size - (before ?? 0), before === null ? 1 : 0)))
          return send(res, 413, { error: "cap" });
        await deps.store.put(parsed.pk, parsed.doc, stored);
        await x.channelWrote(parsed);
        if (parsed.doc === HIST_INDEX) await x.publishNotice(parsed.pk, parsed.doc);
        return send(res, 204);
      }
      if (method === "PUT") {
        if (NO_KEY_PUT.has(parsed.kind)) return send(res, 403, {});
        const body = await x.readJson(req, MAX_BODY);
        // A Mac's answer to a device request is a sealed box or a bare refusal `{denied: true}`.
        const deniedAnswer =
          parsed.kind === "devresults" && body.doc && Object.keys(body.doc).length === 1 && body.doc.denied === true;
        if (!deniedAnswer && !validDoc(body.doc)) return send(res, 400, { error: "doc" });
        const stored = JSON.stringify(body.doc);
        if (mac && !(await tenants.chargeBytes(mac, Buffer.byteLength(stored))))
          return send(res, 429, { error: "quota" });
        const kept = JSON.stringify(await x.stamp(parsed, body.doc));
        await deps.store.put(parsed.pk, parsed.doc, kept);
        if (roomCloud.isRoomKind(parsed.kind)) await roomCloud.wrote(parsed.channel, Buffer.byteLength(kept));
        await x.channelWrote(parsed);
        await x.publishNotice(parsed.pk, parsed.doc);
        // A Cliq handler (Deluge) reads the answer's body to tell success from a bare 401, and a 204 has none.
        return parsed.kind === "cliq" ? send(res, 200, { ok: true }) : send(res, 204);
      }
      if (method === "DELETE") {
        await x.stamp(parsed, null);
        await deps.store.del(parsed.pk, parsed.doc);
        // A removed post takes its pictures and files with it.
        if (blobs.enabled && roomCloud.isRoomKind(parsed.kind))
          await blobs.dropFor(parsed.channel, parsed.kind, parsed.doc).catch(() => undefined);
        await x.channelWrote(parsed);
        await x.publishNotice(parsed.pk, parsed.doc);
        return send(res, 204);
      }
      return send(res, 405, {});
    },
  },
  {
    id: "GET /changes",
    stage: "keyed",
    match: (c) => c.route === "/changes",
    async run(x, c) {
      const { send, NO_STORE, scoped, tenants } = x;
      if (c.method !== "GET") return send(c.res, 405, {});
      const pondId = c.url.searchParams.get("pond");
      if (!scoped.POND.test(pondId || "")) return send(c.res, 400, { error: "pond" }, NO_STORE);
      if (c.mac && !(await tenants.channelAllowed(c.mac, pondId))) return send(c.res, 403, {});
      return await x.sendChanges(c.res, c.url, pondId);
    },
  },
  {
    id: "GET /list",
    stage: "keyed",
    match: (c) => c.route === "/list",
    async run(x, c) {
      const { send, deps, tenants } = x;
      if (c.method !== "GET") return send(c.res, 405, {});
      const parsed = parseKindPath(c.url.searchParams.get("prefix"));
      if (!parsed) return send(c.res, 400, { error: "prefix" });
      if (c.mac && !(await tenants.channelAllowed(c.mac, parsed.channel))) return send(c.res, 403, {});
      // Stored history is read page by page by id (the index names them); a list would return every page's box.
      if (parsed.kind === "hist") return send(c.res, 403, {});
      const rows = await deps.store.list(parsed.pk);
      return send(c.res, 200, { items: rows.map((r) => ({ id: r.doc, doc: JSON.parse(r.json) })) });
    },
  },
];

module.exports = { ROUTES };
