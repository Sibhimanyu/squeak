// The Squeak CLI's routes (cli/docs/api.md): sign-in by device flow, Ponds, invites, Ducks, events and reading. They all run
// before `authenticate` (stage "open"): a CLI token (x-squeak-cli) is their own credential, never the relay key or a Mac's.
// This file matches, authenticates and shapes answers; cli-signin.js, cli-ponds.js and cli-events.js hold the logic.
const { CliError } = require("./cli-events");
const { isTransient } = require("./retry");

const ID = "[A-Za-z0-9_-]{1,80}";
const BUSY_MESSAGE = "Squeak is busy for a moment. Try again shortly.";

const first = (v) => (Array.isArray(v) ? v[0] : v);

/**
 * [method, pattern, auth, handler(x, c, user, m) -> {status, body?}, web?]; the handler sees the parsed body lazily via
 * c.body(). `web: true` routes also take a signed-in browser person (x-squeak-account, see WEB below).
 */
const TABLE = [
  [
    "POST",
    /^\/cli\/signin$/,
    false,
    async (x, c) => ({ status: 200, body: await x.cliSignin.start(originOf(x, c.req)) }),
  ],
  ["GET", new RegExp(`^/cli/signin/(${ID})$`), false, (x, c, _u, m) => x.cliSignin.poll(m[1])],
  [
    "POST",
    new RegExp(`^/cli/signin/(${ID})/approve$`),
    false,
    async (x, c, _u, m) => {
      // The browser session, as /account/app-token reads it: the signed-in Catalyst user, never a token.
      const user = await x.accountUser(c.req, false);
      if (!user) throw new CliError(401, "not_signed_in", "Sign in to Squeak in this browser first.");
      const body = await c.body();
      await x.cliSignin.approve(m[1], body.code, user);
      return { status: 204 };
    },
  ],
  ["GET", /^\/cli\/me$/, true, (_x, _c, user) => ({ status: 200, body: user })],
  ["POST", /^\/cli\/ponds$/, true, async (x, c, user) => x.cliPonds.createPond(user, await c.body())],
  [
    "GET",
    /^\/cli\/ponds$/,
    true,
    async (x, c, user) => ({
      status: 200,
      body: { ponds: await x.cliPonds.listPonds(user, c.url.searchParams.get("remote") || "") },
    }),
    true,
  ],
  [
    "GET",
    new RegExp(`^/cli/ponds/(${ID})$`),
    true,
    async (x, _c, user, m) => ({ status: 200, body: await x.cliPonds.detail(m[1], user) }),
    true,
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/invites$`),
    true,
    async (x, c, user, m) => ({ status: 201, body: await x.cliPonds.invite(m[1], user, await c.body()) }),
    true,
  ],
  [
    "GET",
    new RegExp(`^/cli/ponds/(${ID})/invites$`),
    true,
    async (x, _c, user, m) => ({ status: 200, body: await x.cliPonds.listPondInvites(m[1], user) }),
    true,
  ],
  [
    "DELETE",
    new RegExp(`^/cli/ponds/(${ID})/invites/([^/]{1,254})$`),
    true,
    async (x, _c, user, m) => {
      await x.cliPonds.cancelInvite(m[1], user, decodeURIComponent(m[2]));
      return { status: 204 };
    },
    true,
  ],
  [
    "GET",
    /^\/cli\/invites$/,
    true,
    async (x, c, user) => ({
      status: 200,
      body: { invites: await x.cliPonds.myInvites(user, c.url.searchParams.get("remote") || "") },
    }),
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/join$`),
    true,
    async (x, _c, user, m) => ({ status: 200, body: await x.cliPonds.join(m[1], user) }),
  ],
  [
    "DELETE",
    new RegExp(`^/cli/ponds/(${ID})/members/(${ID})$`),
    true,
    async (x, _c, user, m) => {
      await x.cliPonds.removeMember(m[1], user, m[2]);
      return { status: 204 };
    },
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/leave$`),
    true,
    async (x, _c, user, m) => {
      await x.cliPonds.leave(m[1], user);
      return { status: 204 };
    },
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/ducks$`),
    true,
    async (x, c, user, m) => ({ status: 201, body: await x.cliPonds.hello(m[1], user, await c.body()) }),
  ],
  [
    "DELETE",
    new RegExp(`^/cli/ponds/(${ID})/ducks/(${ID})$`),
    true,
    async (x, _c, user, m) => {
      await x.cliPonds.goodbye(m[1], user, m[2]);
      return { status: 204 };
    },
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/ducks/(${ID})/beat$`),
    true,
    async (x, c, user, m) => {
      await x.cliPonds.beat(m[1], user, m[2], await c.body());
      return { status: 204 };
    },
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/events$`),
    true,
    async (x, c, user, m) => ({
      status: 201,
      body: await x.cliPonds.postEvent(m[1], user, c.duck, await c.body(), c.viaWeb === true),
    }),
    true,
  ],
  [
    "GET",
    new RegExp(`^/cli/ponds/(${ID})/events$`),
    true,
    async (x, c, user, m) => {
      const q = c.url.searchParams;
      const after = Math.max(0, Number.parseInt(q.get("after") || "0", 10) || 0);
      const limit = Math.min(200, Math.max(1, Number.parseInt(q.get("limit") || "50", 10) || 50));
      return { status: 200, body: await x.cliPonds.events(m[1], user, after, limit, c.duck) };
    },
    true,
  ],
  [
    "GET",
    new RegExp(`^/cli/ponds/(${ID})/state$`),
    true,
    async (x, c, user, m) => ({ status: 200, body: await x.cliPonds.stateOf(m[1], user, c.duck) }),
    true,
  ],
  [
    "GET",
    new RegExp(`^/cli/ponds/(${ID})/inbox$`),
    true,
    async (x, c, user, m) => {
      const after = Math.max(0, Number.parseInt(c.url.searchParams.get("after") || "0", 10) || 0);
      const duck = c.url.searchParams.get("duck") || c.duck;
      return { status: 200, body: await x.cliPonds.inbox(m[1], user, duck, after) };
    },
  ],
  [
    "GET",
    new RegExp(`^/cli/ponds/(${ID})/check$`),
    true,
    async (x, c, user, m) => {
      const paths = (c.url.searchParams.get("paths") || "")
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean)
        .slice(0, 50);
      return { status: 200, body: await x.cliPonds.check(m[1], user, c.duck, paths) };
    },
  ],
];

function originOf(x, req) {
  if (x.deps.cliApproveBase) return String(x.deps.cliApproveBase).replace(/\/+$/, "");
  // On AppSail the approve page (a browser-session page) lives on the account origin, the function, not on this host.
  try {
    if (process.env.SQUEAK_ACCOUNT_URL) return new URL(process.env.SQUEAK_ACCOUNT_URL).origin;
  } catch {
    // an unusable setting falls back to this host
  }
  const host = first(req.headers["x-forwarded-host"]) || first(req.headers.host) || "localhost";
  const proto =
    first(req.headers["x-forwarded-proto"]) || (/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}

const ROUTES = [
  {
    id: "/cli/*",
    stage: "open",
    match: (c) => c.route.startsWith("/cli/") && TABLE.find(([method, re]) => method === c.method && re.test(c.route)),
    async run(x, c) {
      const { send, NO_STORE } = x;
      const hit = c.m;
      const [, re, needsToken, handler, web] = hit;
      const out = (status, body, headers) => send(c.res, status, body, { ...NO_STORE, ...headers });
      const fail = (e) => {
        if (e instanceof CliError) return out(e.status, { error: e.code, message: e.message, ...(e.extra || {}) });
        if (e && e.status === 400)
          return out(400, { error: "bad_request", message: "That request could not be read." });
        if (isTransient(e)) return out(503, { error: "busy", message: BUSY_MESSAGE }, { "Retry-After": "2" });
        throw e;
      };
      try {
        let user = null;
        let viaWeb = false;
        if (needsToken) {
          // A person in a browser (web routes only): the account token the hosted-login handoff gave the web app. It wins
          // over x-squeak-cli when present, and a bad one is a 401, never a fall back; it never acts as a Duck.
          const account = first(c.req.headers["x-squeak-account"]);
          const given = first(c.req.headers["x-squeak-cli"]);
          viaWeb = web === true && account !== undefined;
          const t = viaWeb
            ? typeof account === "string"
              ? x.scoped.verifyAppToken(x.deps.key, account, x.now())
              : null
            : typeof given === "string"
              ? x.scoped.verifyCliToken(x.deps.key, given, x.now())
              : null;
          if (!t) return out(401, { error: "not_signed_in", message: "Sign in first: run squeak login." });
          const rec = await x.namesOf(t.userId).catch(() => null);
          user = { userId: t.userId, email: t.email, name: (rec && rec.name) || t.email.split("@")[0] };
        }
        const duck = first(c.req.headers["x-squeak-duck"]);
        let parsed;
        const ctx = {
          ...c,
          duck: !viaWeb && typeof duck === "string" && duck ? duck : undefined,
          viaWeb,
          body: async () => (parsed ??= await x.readJson(c.req, 64 * 1024)),
        };
        const m = re.exec(c.route);
        const r = await handler(x, ctx, user, m);
        return out(r.status, r.body);
      } catch (e) {
        return fail(e);
      }
    },
  },
];

module.exports = { ROUTES };
