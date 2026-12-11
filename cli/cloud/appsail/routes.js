// The CLI backend's routes (cli/docs/api.md): sign-in by device flow, Ponds, invites, Ducks, events and reading. Each row
// is [method, pattern, needsToken, handler(x, ctx, user, match) -> {status, body?}, web?]; `web: true` rows also take a signed-in
// browser person (x-squeak-account, the CLI web app). handler.js owns CORS, /me, the handoff and the approve page.
const { CliError } = require("./events");
const { isTransient, isStoreMissing, failureLine } = require("./retry");

const ID = "[A-Za-z0-9_-]{1,80}";
const BUSY_MESSAGE = "Squeak is busy for a moment. Try again shortly.";
const MISSING_MESSAGE =
  "Squeak's storage is not set up yet (the squeak_docs table is missing). Tell the person who runs Squeak.";
/** `?wait=<seconds>` on a long-poll: 0 (answer now) to 50, in milliseconds. */
const waitMs = (q) => Math.min(50, Math.max(0, Number.parseInt(q.get("wait") || "0", 10) || 0)) * 1000;

const first = (v) => (Array.isArray(v) ? v[0] : v);

const TABLE = [
  [
    "POST",
    /^\/cli\/signin$/,
    false,
    async (x, c) => ({ status: 200, body: await x.signin.start(x.publicBase(c.req)) }),
  ],
  ["GET", new RegExp(`^/cli/signin/(${ID})$`), false, (x, c, _u, m) => x.signin.poll(m[1])],
  ["GET", /^\/cli\/me$/, true, (_x, _c, user) => ({ status: 200, body: user })],
  [
    "PUT",
    /^\/cli\/me\/github$/,
    true,
    async (x, c, user) => ({ status: 200, body: await x.ponds.setGithub(user, String((await c.body()).login || "")) }),
  ],
  [
    "DELETE",
    /^\/cli\/me\/github$/,
    true,
    async (x, _c, user) => ({ status: 200, body: await x.ponds.setGithub(user, "") }),
  ],
  ["POST", /^\/cli\/ponds$/, true, async (x, c, user) => x.ponds.createPond(user, await c.body())],
  [
    "GET",
    /^\/cli\/ponds$/,
    true,
    async (x, c, user) => ({
      status: 200,
      body: { ponds: await x.ponds.listPonds(user, c.url.searchParams.get("remote") || "") },
    }),
    true,
  ],
  [
    "GET",
    new RegExp(`^/cli/ponds/(${ID})$`),
    true,
    async (x, _c, user, m) => ({ status: 200, body: await x.ponds.detail(m[1], user) }),
    true,
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/invites$`),
    true,
    async (x, c, user, m) => ({ status: 201, body: await x.ponds.invite(m[1], user, await c.body()) }),
    true,
  ],
  [
    "GET",
    new RegExp(`^/cli/ponds/(${ID})/invites$`),
    true,
    async (x, _c, user, m) => ({ status: 200, body: await x.ponds.listPondInvites(m[1], user) }),
    true,
  ],
  [
    "DELETE",
    new RegExp(`^/cli/ponds/(${ID})/invites/([^/]{1,254})$`),
    true,
    async (x, _c, user, m) => {
      await x.ponds.cancelInvite(m[1], user, decodeURIComponent(m[2]));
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
      body: { invites: await x.ponds.myInvites(user, c.url.searchParams.get("remote") || "") },
    }),
  ],
  [
    "GET",
    new RegExp(`^/cli/ponds/(${ID})/invitee$`),
    true,
    async (x, c, user, m) => ({
      status: 200,
      body: await x.ponds.inviteeGithub(m[1], user, c.url.searchParams.get("email") || ""),
    }),
  ],
  [
    "GET",
    new RegExp(`^/cli/ponds/(${ID})/access-requests$`),
    true,
    async (x, _c, user, m) => ({ status: 200, body: await x.ponds.accessRequests(m[1], user) }),
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/access-request$`),
    true,
    async (x, c, user, m) => ({ status: 200, body: await x.ponds.accessRequest(m[1], user, await c.body()) }),
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/join$`),
    true,
    async (x, c, user, m) => ({ status: 200, body: await x.ponds.join(m[1], user, await c.body()) }),
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/access-given$`),
    true,
    async (x, c, user, m) => ({ status: 200, body: await x.ponds.accessGiven(m[1], user, await c.body()) }),
  ],
  [
    "GET",
    new RegExp(`^/cli/ponds/(${ID})/access-wait$`),
    true,
    async (x, c, user, m) => {
      const after = Math.max(0, Number.parseInt(c.url.searchParams.get("after") || "0", 10) || 0);
      return { status: 200, body: await x.ponds.accessWait(m[1], user, after, waitMs(c.url.searchParams)) };
    },
  ],
  [
    "DELETE",
    new RegExp(`^/cli/ponds/(${ID})/members/(${ID})$`),
    true,
    async (x, _c, user, m) => {
      await x.ponds.removeMember(m[1], user, m[2]);
      return { status: 204 };
    },
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/leave$`),
    true,
    async (x, _c, user, m) => {
      await x.ponds.leave(m[1], user);
      return { status: 204 };
    },
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/ducks$`),
    true,
    async (x, c, user, m) => ({ status: 201, body: await x.ponds.hello(m[1], user, await c.body()) }),
  ],
  [
    "DELETE",
    new RegExp(`^/cli/ponds/(${ID})/ducks/(${ID})$`),
    true,
    async (x, _c, user, m) => {
      await x.ponds.goodbye(m[1], user, m[2]);
      return { status: 204 };
    },
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/ducks/(${ID})/away$`),
    true,
    async (x, _c, user, m) => {
      await x.ponds.away(m[1], user, m[2]);
      return { status: 204 };
    },
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/ducks/(${ID})/beat$`),
    true,
    async (x, c, user, m) => {
      await x.ponds.beat(m[1], user, m[2], await c.body());
      return { status: 204 };
    },
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/events$`),
    true,
    async (x, c, user, m) => ({
      status: 201,
      body: await x.ponds.postEvent(m[1], user, c.duck, await c.body(), c.viaWeb === true),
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
      return { status: 200, body: await x.ponds.events(m[1], user, after, limit, c.duck, waitMs(q)) };
    },
    true,
  ],
  [
    "GET",
    new RegExp(`^/cli/ponds/(${ID})/state$`),
    true,
    async (x, c, user, m) => ({
      status: 200,
      body: { ...(await x.ponds.stateOf(m[1], user, c.duck)), ...(await x.cliq.stateField(m[1])) },
    }),
    true,
  ],
  [
    "GET",
    new RegExp(`^/cli/ponds/(${ID})/cliq$`),
    true,
    async (x, c, user, m) => {
      const wait = waitMs(c.url.searchParams);
      return { status: 200, body: wait > 0 ? await x.cliq.check(m[1], user, wait) : await x.cliq.status(m[1], user) };
    },
  ],
  [
    "GET",
    new RegExp(`^/cli/ponds/(${ID})/cliq/handlers$`),
    true,
    async (x, _c, user, m) => ({ status: 200, body: await x.cliq.handlers(m[1], user) }),
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/cliq/bot$`),
    true,
    async (x, c, user, m) => ({ status: 200, body: await x.cliq.setBot(m[1], user, await c.body()) }),
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/cliq/key$`),
    true,
    async (x, c, user, m) => ({ status: 200, body: await x.cliq.setKey(m[1], user, await c.body()) }),
  ],
  [
    "POST",
    new RegExp(`^/cli/ponds/(${ID})/cliq/channel$`),
    true,
    async (x, c, user, m) => ({ status: 200, body: await x.cliq.setChannel(m[1], user, await c.body()) }),
  ],
  [
    "DELETE",
    new RegExp(`^/cli/ponds/(${ID})/cliq$`),
    true,
    async (x, _c, user, m) => ({ status: 200, body: await x.cliq.disconnect(m[1], user) }),
  ],
  [
    "GET",
    new RegExp(`^/cli/ponds/(${ID})/inbox$`),
    true,
    async (x, c, user, m) => {
      const after = Math.max(0, Number.parseInt(c.url.searchParams.get("after") || "0", 10) || 0);
      const duck = c.url.searchParams.get("duck") || c.duck;
      return { status: 200, body: await x.ponds.inbox(m[1], user, duck, after, waitMs(c.url.searchParams)) };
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
      return { status: 200, body: await x.ponds.check(m[1], user, c.duck, paths) };
    },
  ],
  [
    "PUT",
    new RegExp(`^/cli/devices/(${ID})$`),
    true,
    async (x, c, user, m) => ({ status: 200, body: await x.ponds.registerDevice(user, m[1], await c.body()) }),
  ],
  [
    "DELETE",
    new RegExp(`^/cli/devices/(${ID})$`),
    true,
    async (x, _c, user, m) => {
      await x.ponds.removeDevice(user, m[1]);
      return { status: 204 };
    },
  ],
  [
    "GET",
    new RegExp(`^/cli/devices/(${ID})/launches$`),
    true,
    async (x, c, user, m) => ({
      status: 200,
      body: await x.ponds.deviceLaunches(user, m[1], waitMs(c.url.searchParams)),
    }),
  ],
  [
    "POST",
    new RegExp(`^/cli/launches/(${ID})$`),
    true,
    async (x, c, user, m) => ({ status: 200, body: await x.ponds.launchResult(user, m[1], await c.body()) }),
  ],
];

/** True when a browser person (web token) may call this method and path: the only routes that ever get a CORS header (besides /me). */
const isBrowserRoute = (method, route) =>
  TABLE.some(([m, re, , , web]) => web === true && m === method && re.test(route));

/** Runs the /cli/* route for this request, or returns null when none matches. `x` = { send, NO_STORE, signin, ponds, scoped, key, now, namesOf, publicBase, readJson, log }. */
async function runCli(x, c) {
  const hit = c.route.startsWith("/cli/") && TABLE.find(([method, re]) => method === c.method && re.test(c.route));
  if (!hit) return null;
  const { send, NO_STORE } = x;
  const [, re, needsToken, handler, web] = hit;
  const out = (status, body, headers) => send(c.res, status, body, { ...NO_STORE, ...headers });
  const fail = (e) => {
    if (e instanceof CliError) return out(e.status, { error: e.code, message: e.message, ...(e.extra || {}) });
    if (e && e.status === 400) return out(400, { error: "bad_request", message: "That request could not be read." });
    if (e && e.status === 413) return out(413, { error: "bad_request", message: "That request is too large." });
    if (isStoreMissing(e)) {
      x.log(failureLine(c.route, e));
      return out(503, { error: "store_missing", message: MISSING_MESSAGE });
    }
    if (isTransient(e)) {
      x.log(failureLine(c.route, e));
      return out(503, { error: "busy", message: BUSY_MESSAGE }, { "Retry-After": "2" });
    }
    throw e;
  };
  try {
    let user = null;
    let viaWeb = false;
    if (needsToken) {
      // A person in a browser (web routes only): the web token the handoff gave the web app. It wins over x-squeak-cli when
      // present, and a bad one is a 401, never a fall back; it never acts as a Duck.
      const account = first(c.req.headers["x-squeak-account"]);
      const given = first(c.req.headers["x-squeak-cli"]);
      viaWeb = web === true && account !== undefined;
      const t = viaWeb
        ? typeof account === "string"
          ? x.scoped.verifyWebToken(x.key, account, x.now())
          : null
        : typeof given === "string"
          ? x.scoped.verifyCliToken(x.key, given, x.now())
          : null;
      if (!t) return out(401, { error: "not_signed_in", message: "Sign in first: run squeak login." });
      const rec = await x.namesOf(t.userId);
      user = {
        userId: t.userId,
        email: t.email,
        name: (rec && rec.name) || t.email.split("@")[0],
        ...(rec && rec.github ? { github: rec.github } : {}),
      };
    }
    const duck = first(c.req.headers["x-squeak-duck"]);
    let parsed;
    const ctx = {
      ...c,
      duck: !viaWeb && typeof duck === "string" && duck ? duck : undefined,
      viaWeb,
      body: async () => (parsed ??= await x.readJson(c.req, 64 * 1024)),
    };
    const r = await handler(x, ctx, user, re.exec(c.route));
    return out(r.status, r.body);
  } catch (e) {
    return fail(e);
  }
}

module.exports = { runCli, isBrowserRoute };
