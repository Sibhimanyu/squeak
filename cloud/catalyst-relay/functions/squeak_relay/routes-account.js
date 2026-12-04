// The account family's routes: /me, the sign-in handoff, the Mac-key admin calls and the cookie account routes. It owns
// matching and the small bodies only; it never reads a raw header (it takes the principal `c.who`) and never answers
// outside the order handler.js runs the stages in.
const { ASK_PK } = require("./relay-keys");
const { isTransient } = require("./retry");

const NAMES_MAX = 50;
/** The only places a sign-in handoff may return to (exact origin, no wildcard): the web app's Slate home. */
const HANDOFF_ORIGINS = ["https://squeak.onslate.in"];
/** Home, or the invite page (an emailed link opens /invite?code=<invite id>). */
const HANDOFF_PROVIDERS = ["zoho", "google", "email"];
const HANDOFF_PATHS = ["/", "/index.html", "/invite"];
const handoffReturn = (value) => {
  try {
    const u = new URL(String(value));
    if (u.protocol !== "https:" || u.username || u.password || u.port || u.search || u.hash) return null;
    if (!HANDOFF_ORIGINS.includes(u.origin) || !HANDOFF_PATHS.includes(u.pathname)) return null;
    return `${u.origin}${u.pathname}`;
  } catch {
    return null;
  }
};

const ROUTES = [
  {
    id: "GET /me",
    stage: "open",
    match: (c) => c.route === "/me",
    async run(x, c) {
      const { send, NO_STORE } = x;
      if (c.method !== "GET") return send(c.res, 405, {});
      const user = await x.accountUser(c.req, true);
      if (!user) return send(c.res, 401, undefined);
      const photo = await x.avatarOf(user.userId).catch(() => null);
      const avatarAt = photo && typeof photo.at === "number" && typeof photo.data === "string" ? photo.at : undefined;
      return send(
        c.res,
        200,
        { userId: user.userId, email: user.email, name: user.name.trim(), ...(avatarAt ? { avatarAt } : {}) },
        NO_STORE,
      );
    },
  },
  {
    id: "GET /account/handoff",
    stage: "open",
    match: (c) => c.route === "/account/handoff",
    async run(x, c) {
      const { send, NO_STORE, scoped, deps } = x;
      const { res, url, method } = c;
      if (method !== "GET") return send(res, 405, {}, NO_STORE);
      const back = handoffReturn(url.searchParams.get("return"));
      if (!back) return send(res, 400, { error: "return" }, NO_STORE);
      // Back to the web app with a word in the address; the app shows one sentence and never redirects on its own.
      const backWith = (word) =>
        send(res, 302, undefined, {
          ...NO_STORE,
          Location: `${back}#squeak-signin=${word}`,
          "Referrer-Policy": "no-referrer",
        });
      let user;
      try {
        user = await x.whoIsThis();
      } catch (e) {
        // The lookup failed (Catalyst busy), which is not "signed out": sending the person to login again would only loop.
        if (!isTransient(e)) throw e;
        return backWith("busy");
      }
      if (!user) {
        // One hosted-login round trip: a second signed-out arrival (the session was not recognised) stops here, never loops.
        if (url.searchParams.get("n") === "1") return backWith("failed");
        // The sign-in button the person pressed (zoho, google or email) rides along as a hint; anything else is dropped.
        const hint = HANDOFF_PROVIDERS.includes(url.searchParams.get("provider"))
          ? `&provider=${url.searchParams.get("provider")}`
          : "";
        // Catalyst strips /server/squeak_relay from req.url. The transport supplies the public callback path;
        // deriving it from the internal URL sends hosted login to an address the gateway does not serve.
        const again = `${deps.handoffPath ?? url.pathname}?return=${encodeURIComponent(back)}${hint}&n=1`;
        return send(res, 302, undefined, {
          ...NO_STORE,
          Location: `/__catalyst/auth/login?redirect_url=${encodeURIComponent(again)}${hint}`,
          "Referrer-Policy": "no-referrer",
        });
      }
      const issued = scoped.issueAppToken(deps.key, user.userId, user.email, Date.now(), x.APP_TOKEN_TTL_MS);
      if (!issued) return send(res, 400, { error: "user" }, NO_STORE);
      return send(res, 302, undefined, {
        ...NO_STORE,
        Location: `${back}#squeak-token=${issued.token}&exp=${issued.expiresAt}`,
        "Referrer-Policy": "no-referrer",
      });
    },
  },
  {
    id: "POST /account/macs/ask",
    stage: "account",
    match: (c) => c.route === "/account/macs/ask",
    async run(x, c) {
      const { send } = x;
      // The Mac's own key only: it says whether its owner asks before adding their own devices.
      if (c.method !== "POST") return send(c.res, 405, {});
      if (!c.mac) return send(c.res, 401);
      const body = await x.readJson(c.req, 256);
      if (!body || typeof body.askOwnDevices !== "boolean" || Object.keys(body).length !== 1)
        return send(c.res, 400, { error: "ask" });
      await x.deps.store.put(ASK_PK, c.mac.macId, JSON.stringify({ ask: body.askOwnDevices }));
      return send(c.res, 204);
    },
  },
  {
    id: "POST /account/macs/hist-token",
    stage: "account",
    match: (c) => c.route === "/account/macs/hist-token",
    async run(x, c) {
      const { send } = x;
      // The Mac's own key only, like cliq-token. The first token wins; changing it needs the current one.
      if (c.method !== "POST") return send(c.res, 405, {});
      if (!c.mac) return send(c.res, 401);
      const r = await x.tenants.registerHistToken(c.mac, await x.readJson(c.req, 1024));
      return send(c.res, r.status, r.body);
    },
  },
  {
    id: "POST /account/macs/cliq-token",
    stage: "account",
    match: (c) => c.route === "/account/macs/cliq-token",
    async run(x, c) {
      const { send } = x;
      // The Mac's own key only: the operator's key and a cookie have no Mac to bind the token to.
      if (c.method !== "POST") return send(c.res, 405, {});
      if (!c.mac) return send(c.res, 401);
      const r = await x.tenants.registerCliqToken(c.mac, await x.readJson(c.req, 1024));
      return send(c.res, r.status, r.body);
    },
  },
  {
    id: "/account/{link-ticket,app-token,macs,macs/*,device-request}",
    stage: "account",
    match: ({ route }) =>
      route === "/account/link-ticket" ||
      route === "/account/app-token" ||
      route === "/account/macs" ||
      route === "/account/macs/provision" ||
      route.startsWith("/account/macs/") ||
      route === "/account/device-request",
    run: (x, c) => x.handleAccountCookie(c.req, c.res, c.url, c.route, c.method),
  },
  {
    id: "/account/{link,unlink}",
    stage: "keyed",
    match: ({ route }) => route === "/account/link" || route === "/account/unlink",
    run: (x, c) => x.handleAccountMac(c.req, c.res, c.route, c.method, c.mac),
  },
  {
    id: "POST /account/names",
    stage: "keyed",
    match: (c) => c.route === "/account/names",
    async run(x, c) {
      const { send, NO_STORE } = x;
      const { req, res, method, mac } = c;
      // An owner's Mac resolves account ids to their display names; a Mac key also gets its own account's back as `self`.
      if (method !== "POST") return send(res, 405, {});
      const body = await x.readJson(req, 4096);
      const ids = Array.isArray(body.ids) ? body.ids : [];
      if (ids.length > NAMES_MAX || !ids.every((id) => typeof id === "string" && x.USER_ID.test(id)))
        return send(res, 400, { error: "ids" }, NO_STORE);
      const names = {};
      const row = (r) => ({ name: r.name, ...(typeof r.email === "string" && r.email ? { email: r.email } : {}) });
      await Promise.all(
        [...new Set(ids)].map(async (id) => {
          const r = await x.namesOf(id);
          if (r && typeof r.name === "string" && r.name) names[id] = row(r);
        }),
      );
      let self;
      if (mac) {
        const r = await x.namesOf(mac.userId);
        self = { userId: mac.userId, ...(r && r.name ? row(r) : {}) };
      }
      return send(res, 200, { names, ...(self ? { self } : {}) }, NO_STORE);
    },
  },
];

module.exports = { ROUTES };
