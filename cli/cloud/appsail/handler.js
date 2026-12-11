// The Squeak CLI backend's request handler: the API server that runs on AppSail (cli/docs/adr/0003-catalyst-usage.md). Pure
// behaviour, wired to Catalyst only in server.js, so tests run it over a real local HTTP server with an in-memory store.
// Routes: the CLI contract (cli/docs/api.md, routes.js), `/me` for the web app, `/health`, and the signed `/internal/*` calls
// the login function makes (it owns the browser's Catalyst session; this server owns everything else).
const { createCliPonds } = require("./ponds");
const { createCliSignin } = require("./signin");
const { createCliqMirror } = require("./cliq");
const { duckPng } = require("./cliq-avatar");
const scoped = require("./scoped");
const { runCli, isBrowserRoute } = require("./routes");
const { CliError } = require("./events");
const { verify } = require("./internal-auth");
const { createStoreGuard, isTransient, isStoreMissing, failureLine } = require("./retry");

const NO_STORE = { "Cache-Control": "no-store" };
const first = (v) => (Array.isArray(v) ? v[0] : v);
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

const send = (res, status, body, headers) => {
  if (body === undefined) {
    res.writeHead(status, headers);
    res.end();
    return;
  }
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

const readBody = (req, max) =>
  new Promise((resolve, reject) => {
    let raw = "";
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > max) return reject(Object.assign(new Error("too large"), { status: 413 }));
      raw += chunk;
    });
    req.on("end", () => resolve(raw));
    req.on("error", reject);
  });
const parseJson = (raw) => {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw Object.assign(new Error("bad json"), { status: 400 });
  }
};
const readJson = async (req, max) => parseJson(await readBody(req, max));

/**
 * deps = {
 *   key: SQUEAK_CLI_KEY (the only secret; tokens and the function's calls are signed under it),
 *   store: { get(pk,doc), put(pk,doc,json,exists), insert(pk,[{doc,json}]), del, range(pk,afterDoc|null,limit), probe() },
 *   mail?: { send({to, subject, text, html}) },
 *   webOrigins?: ["https://..."],   // CORS only, when this server answers it (cors: true)
 *   cors?: boolean,                 // default false: the platform answers CORS from the project's Authorized Domains
 *   approveBase?: string | () => string,   // the login function's public URL: the sign-in link's origin
 *   apiUrl?: string | () => string,  // this server's own public URL: where the Cliq handlers send their records
 *   cliqFetch?: fetch,               // how Squeak calls Cliq's bot webhook (a test passes a fake Cliq)
 *   cliqTune?: {...},                // timeouts and backoff of the Cliq mirror (tests shorten them)
 *   maxStorageCalls?: 8, now?, random?, log?
 * }
 * The returned handler also has flush() (presence into the state items; call about once a minute) and close() (frees waiters).
 */
function createCliBackend(deps) {
  if (!deps || !deps.key) throw new Error("createCliBackend needs deps.key (SQUEAK_CLI_KEY)");
  const log = deps.log || (() => {});
  const now = () => (deps.now ? deps.now() : Date.now());
  const store = createStoreGuard(deps.store, { max: deps.maxStorageCalls ?? 8 });
  const webOrigins = (deps.webOrigins || []).map((o) => String(o).replace(/\/+$/, ""));
  const ponds = createCliPonds({ store, now: deps.now, mail: deps.mail, log, random: deps.random });
  const signin = createCliSignin({ scoped, key: deps.key, now: deps.now });
  const cliq = createCliqMirror({
    ponds,
    store,
    key: deps.key,
    now: deps.now,
    fetch: deps.cliqFetch,
    publicBase: () => String(typeof deps.apiUrl === "function" ? deps.apiUrl() : deps.apiUrl || "").replace(/\/+$/, ""),
    log,
    tune: deps.cliqTune,
  });
  const approveBase = () =>
    String(typeof deps.approveBase === "function" ? deps.approveBase() : deps.approveBase || "").replace(/\/+$/, "");
  const x = {
    send,
    NO_STORE,
    signin,
    ponds,
    cliq,
    scoped,
    key: deps.key,
    now,
    namesOf: ponds.nameOf,
    publicBase: approveBase,
    readJson,
    log,
  };

  /** The login function's signed calls. */
  async function internal(c) {
    const { req, res, route, method } = c;
    const raw = await readBody(req, 4096);
    const ok = verify(deps.key, first(req.headers["x-squeak-internal"]), {
      method,
      path: route,
      body: raw,
      now: now(),
    });
    if (!ok) return send(res, 401, { error: "not_signed_in", message: "Not allowed." }, NO_STORE);
    const body = parseJson(raw);
    const person = (u) =>
      u && typeof u.userId === "string" && USER_ID.test(u.userId) && typeof u.email === "string" && u.email
        ? { userId: u.userId, email: u.email, name: typeof u.name === "string" ? u.name : "" }
        : null;
    let m = /^\/internal\/signin\/([A-Za-z0-9_-]{1,80})$/.exec(route);
    if (m && method === "GET") return send(res, 200, { code: await signin.show(m[1]) }, NO_STORE);
    m = /^\/internal\/signin\/([A-Za-z0-9_-]{1,80})\/approve$/.exec(route);
    if (m && method === "POST") {
      const user = person(body.user);
      if (!user) throw new CliError(400, "bad_request", "That request could not be read.");
      await signin.approve(m[1], String(body.code || ""), user);
      await ponds.rememberName(user);
      return send(res, 204, undefined, NO_STORE);
    }
    if (route === "/internal/web-token" && method === "POST") {
      const user = person(body.user);
      const issued = user && scoped.issueWebToken(deps.key, user.userId, user.email, now());
      if (!issued) throw new CliError(400, "bad_request", "That account can't sign in.");
      await ponds.rememberName(user);
      return send(res, 200, { token: issued.token, expiresAt: issued.expiresAt }, NO_STORE);
    }
    return send(res, 404, { error: "not_found", message: "There is no such page." }, NO_STORE);
  }

  async function me(c) {
    const given = first(c.req.headers["x-squeak-account"]);
    const t = typeof given === "string" ? scoped.verifyWebToken(deps.key, given, now()) : null;
    if (!t) return send(c.res, 401, { error: "not_signed_in", message: "Sign in first." }, NO_STORE);
    const rec = await ponds.nameOf(t.userId);
    const name = ((rec && rec.name) || t.email.split("@")[0]).trim();
    return send(c.res, 200, { userId: t.userId, email: t.email, name }, NO_STORE);
  }

  /** The pasted Cliq handlers' calls (signed by the Pond's own secret, not a token) and the Ducks' pictures. */
  async function cliqHttp(c) {
    const { req, res, route, method } = c;
    let m = /^\/cliq\/in\/([A-Za-z0-9_-]{1,80})$/.exec(route);
    if (m && method === "POST") {
      const r = await cliq.ingest(m[1], await readBody(req, 64 * 1024));
      return send(res, r.status, r.body, NO_STORE);
    }
    m = /^\/cliq\/duck\/([0-9a-f]{6})\.png$/.exec(route);
    if (m && method === "GET") {
      const png = duckPng(m[1]);
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" });
      return res.end(png);
    }
    return send(res, 404, { error: "not_found", message: "There is no such page." }, NO_STORE);
  }

  const storeProblem = (res, e) =>
    isStoreMissing(e)
      ? send(
          res,
          503,
          { error: "store_missing", message: "Squeak's storage is not set up yet (the squeak_docs table is missing)." },
          NO_STORE,
        )
      : send(
          res,
          503,
          { error: "busy", message: "Squeak is busy for a moment. Try again shortly." },
          { ...NO_STORE, "Retry-After": "2" },
        );

  /** 200 when the store answers; 503 store_missing / busy otherwise, with the real error in the log. */
  async function health(c) {
    try {
      await store.probe();
      return send(c.res, 200, { ok: true }, NO_STORE);
    } catch (e) {
      log(failureLine("/health", e));
      return storeProblem(c.res, e);
    }
  }

  const handle = async function handle(req, res) {
    const url = new URL(req.url || "/", "http://cli");
    const route = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method || "GET";
    const c = { req, res, url, route, method };
    try {
      const origin = first(req.headers.origin);
      if (deps.cors === true && typeof origin === "string" && webOrigins.includes(origin)) {
        const asked = method === "OPTIONS" ? first(req.headers["access-control-request-method"]) : method;
        if (route === "/me" ? asked === "GET" : typeof asked === "string" && isBrowserRoute(asked, route)) {
          res.setHeader("Access-Control-Allow-Origin", origin);
          res.setHeader("Vary", "Origin");
          if (method === "OPTIONS") {
            res.writeHead(204, {
              "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
              "Access-Control-Allow-Headers": "x-squeak-account, content-type",
              "Access-Control-Max-Age": "600",
              ...NO_STORE,
            });
            return res.end();
          }
        }
      }
      if (route === "/health" && method === "GET") return await health(c);
      if (route.startsWith("/internal/")) return await internal(c);
      if (route.startsWith("/cliq/")) return await cliqHttp(c);
      if (route === "/me" && method === "GET") return await me(c);
      if ((await runCli(x, c)) !== null) return;
      return send(res, 404, { error: "not_found", message: "There is no such page." }, NO_STORE);
    } catch (e) {
      if (e instanceof CliError) return send(res, e.status, { error: e.code, message: e.message }, NO_STORE);
      log(failureLine(route, e));
      if (isStoreMissing(e) || isTransient(e)) return storeProblem(res, e);
      return send(res, 500, { error: "server", message: "Something went wrong on our side." }, NO_STORE);
    }
  };
  handle.flush = (opts) => ponds.flush(opts);
  handle.tick = () => cliq.tick().catch((e) => log("cliq tick failed", String((e && e.message) || e).slice(0, 200)));
  handle.close = () => {
    cliq.close();
    ponds.close();
  };
  return handle;
}

module.exports = { createCliBackend };
