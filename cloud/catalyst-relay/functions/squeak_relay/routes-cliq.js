// The Cliq linking family ("Connect Squeak", docs/cliq.md): the browser page (the signed-in person's cookie, so it stays on
// the function and never on AppSail) and the Mac's own-key calls. Matching and the small bodies only; the rules are in
// cliq-links.js and the page in cliq-connect-page.js. It never reads a raw header: it takes the principal `c.mac`.
const crypto = require("node:crypto");
const page = require("./cliq-connect-page");
const { isTransient } = require("./retry");

const FORM_MAX = 2048;
const LINK_PATH = /^\/account\/cliq\/links\/([A-Za-z0-9_-]{1,64})$/;

/** The public path of the connect page, from the handoff path the transport supplies (the gateway strips the function prefix). */
const connectPathOf = (deps, url) =>
  typeof deps.handoffPath === "string" && deps.handoffPath.endsWith("/account/handoff")
    ? deps.handoffPath.replace(/\/account\/handoff$/, "/cliq/connect")
    : url.pathname;

const html = (x, res, status, body) => {
  res.writeHead(status, page.PAGE_HEADERS);
  res.end(body);
};

/** The session's CSRF token for one ticket: only this signed-in account, for this ticket, can post the form. */
const csrfOf = (key, userId, nonce) =>
  crypto.createHmac("sha256", String(key)).update(`squeak-cliq-csrf\n${userId}\n${nonce}`).digest("base64url");
const sameToken = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** The calls only a Mac's own key may make: a cookie, the operator's key and a pond token have no Mac account to speak for. */
const macRoute = (id, method, route, run) => ({
  id: `${method} ${id}`,
  stage: "account",
  match: (c) => (typeof route === "string" ? c.route === route : route.test(c.route)),
  async run(x, c) {
    const { send } = x;
    if (c.method !== method) return send(c.res, 405, {});
    if (!c.mac) return send(c.res, 401);
    const r = await run(x, c);
    return send(c.res, r.status, r.body, x.NO_STORE);
  },
});

const ROUTES = [
  {
    id: "GET|POST /cliq/connect",
    stage: "open",
    match: (c) => c.route === "/cliq/connect",
    async run(x, c) {
      const { send, deps, whoIsThis, cliqLinks, NO_STORE } = x;
      const { req, res, url, method } = c;
      // The person's own browser session only: never a Mac key, the relay key or a pond token.
      if (c.who.relayGiven || c.who.pondToken !== undefined) return send(res, 401, undefined, NO_STORE);
      if (method !== "GET" && method !== "POST") return send(res, 405, {}, NO_STORE);
      let user;
      try {
        user = await whoIsThis();
      } catch (e) {
        if (!isTransient(e)) throw e;
        return html(x, res, 503, page.busyPage());
      }
      const action = connectPathOf(deps, url);
      if (method === "GET") {
        const nonce = url.searchParams.get("t") || "";
        if (!user) {
          // One hosted-login round trip, as the sign-in handoff does: a second signed-out arrival stops here.
          if (url.searchParams.get("n") === "1") return html(x, res, 200, page.signinFailedPage());
          const again = `${action}?t=${encodeURIComponent(nonce)}&n=1`;
          return send(res, 302, undefined, {
            ...NO_STORE,
            Location: `/__catalyst/auth/login?redirect_url=${encodeURIComponent(again)}`,
            "Referrer-Policy": "no-referrer",
          });
        }
        const ticket = await cliqLinks.ticketOf(nonce);
        if (!ticket) return html(x, res, 410, page.expiredPage());
        // Always shown, even when already signed in: nothing is ever linked silently.
        return html(
          x,
          res,
          200,
          page.confirmPage({
            name: ticket.name,
            orgId: ticket.orgId,
            email: user.email,
            nonce,
            csrf: csrfOf(deps.key, user.userId, nonce),
            action,
          }),
        );
      }
      if (!user) return html(x, res, 401, page.signinFailedPage());
      const form = await x.readForm(req, FORM_MAX);
      const nonce = form.get("t") || "";
      if (!sameToken(form.get("csrf") || "", csrfOf(deps.key, user.userId, nonce)))
        return html(x, res, 403, page.signinFailedPage());
      if (form.get("do") !== "link") return html(x, res, 200, page.cancelledPage());
      const r = await cliqLinks.startLink(user, nonce);
      return r.status === 200 ? html(x, res, 200, page.doneLinkPage()) : html(x, res, 410, page.expiredPage());
    },
  },
  macRoute("/account/cliq/ticket", "POST", "/account/cliq/ticket", async (x, c) =>
    x.cliqLinks.issueTicket(c.mac, await x.readJson(c.req, 1024)),
  ),
  macRoute("/account/cliq/status", "POST", "/account/cliq/status", async (x, c) =>
    x.cliqLinks.status(c.mac, await x.readJson(c.req, 512)),
  ),
  macRoute("/account/cliq/confirm", "POST", "/account/cliq/confirm", async (x, c) =>
    x.cliqLinks.confirm(c.mac, await x.readJson(c.req, 512)),
  ),
  macRoute("/account/cliq/lookup", "POST", "/account/cliq/lookup", async (x, c) =>
    x.cliqLinks.lookup(c.mac, await x.readJson(c.req, 8192)),
  ),
  macRoute("/account/cliq/unlink-cliq", "POST", "/account/cliq/unlink-cliq", async (x, c) =>
    x.cliqLinks.unlinkFromCliq(c.mac, await x.readJson(c.req, 512)),
  ),
  macRoute("/account/cliq/links", "GET", "/account/cliq/links", (x, c) => x.cliqLinks.list(c.mac)),
  macRoute("/account/cliq/links/<id>", "DELETE", LINK_PATH, (x, c) =>
    x.cliqLinks.unlink(c.mac, LINK_PATH.exec(c.route)[1]),
  ),
];

module.exports = { ROUTES, csrfOf };
