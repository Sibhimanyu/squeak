// The stream family's routes: /ping, the live service's token and publish, and /token (the notice stream's token pair).
// Bodies only; it never reads a raw header (it takes the principal `c.mac`).
const { NAME } = require("./rules");

const ROUTES = [
  {
    id: "GET /ping",
    stage: "keyed",
    match: (c) => c.route === "/ping",
    async run(x, c) {
      const { send, deps } = x;
      if (c.method !== "GET") return send(c.res, 405, {});
      const store = (await deps.store.ready().catch(() => false)) ? "ready" : "missing";
      const channelId = await deps.streams.channelId().catch(() => null);
      return send(c.res, 200, {
        ok: true,
        store,
        channel: channelId ? "ready" : "missing",
        // the shared stream's id is the operator's business, not a tenant's
        ...(channelId && !c.mac ? { channelId } : {}),
        version: x.VERSION,
      });
    },
  },
  {
    id: "POST /live/token, /live/publish",
    stage: "keyed",
    // The live service (cloud/catalyst-relay/live) holds no Data Streams grant of its own: with the relay key it asks this
    // function for its token pair and has its messages published (instance to instance, nothing a device sends).
    match: ({ route }) => route === "/live/token" || route === "/live/publish",
    async run(x, c) {
      const { send, deps } = x;
      const { res, route, method, mac } = c;
      if (method !== "POST" || mac) return send(res, mac ? 403 : 405, {});
      const body = await x.readJson(c.req, 4096);
      if (route === "/live/publish") {
        if (typeof body.text !== "string" || body.text.length > 2048) return send(res, 400, { error: "text" });
        await x.live.raw(body.text);
        return send(res, 204);
      }
      if (typeof body.name !== "string" || !NAME.test(body.name)) return send(res, 400, { error: "name" });
      const id = deps.streams.liveChannelId ? await deps.streams.liveChannelId() : null;
      if (!id) return send(res, 503, { error: "channel" });
      const pair = await deps.streams.token(id, body.name);
      return send(res, 200, { url: pair.url, key: pair.key, wssId: pair["wss-id"] });
    },
  },
  {
    id: "POST /token",
    stage: "keyed",
    match: (c) => c.route === "/token",
    async run(x, c) {
      const { send, deps, scoped, tenants } = x;
      const { res, mac } = c;
      if (c.method !== "POST") return send(res, 405, {});
      const body = await x.readJson(c.req, 1024);
      if (typeof body.name !== "string" || !NAME.test(body.name)) return send(res, 400, { error: "name" });
      // `channel` (optional; an old client sends none and gets the shared stream): the caller's own channel id. When that
      // channel has a stream of its own (a name from scoped.pondStreamName, made in the console, cached with the list),
      // the token is for it, so the client is woken by its own writes only and not by every tenant's. Otherwise shared.
      let own = null;
      if (typeof body.channel === "string" && scoped.POND.test(body.channel) && deps.streams.pondChannelId) {
        if (mac && !(await tenants.channelAllowed(mac, body.channel))) return send(res, 403, {});
        own = await deps.streams.pondChannelId(body.channel, false).catch(() => null);
      }
      const channelId = own ?? (await deps.streams.channelId());
      if (!channelId) return send(res, 503, { error: "channel" });
      const pair = await deps.streams.token(channelId, body.name);
      return send(res, 200, { url: pair.url, key: pair.key, wssId: pair["wss-id"] });
    },
  },
];

module.exports = { ROUTES };
