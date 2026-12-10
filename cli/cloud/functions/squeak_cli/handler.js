// The Squeak CLI backend's request handler (cli/cloud). Pure behaviour, wired to Catalyst only in index.js, so tests run it over a
// real local HTTP server with in-memory stores. Routes: the CLI contract (cli/docs/api.md, routes.js), the approve page, the
// browser person's /me and sign-in handoff, and CORS for the configured web origin on exactly the browser routes.
const { createFeed } = require("./feed");
const { createCliPonds } = require("./ponds");
const { createCliSignin } = require("./signin");
const { prefixed } = require("./db");
const scoped = require("./scoped");
const { runCli, isBrowserRoute } = require("./routes");
const crypto = require("node:crypto");
const { CliError } = require("./events");
const { confirmPage, donePage, messagePage } = require("./approve-page");
const { isTransient, failureLine } = require("./retry");

const NO_STORE = { "Cache-Control": "no-store" };
const NAMES_PK = "names";
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The only paths a sign-in handoff may return to on the web app's origin. */
const HANDOFF_PATHS = ["/", "/index.html"];
const HANDOFF_PROVIDERS = ["zoho", "google", "email"];
const first = (v) => (Array.isArray(v) ? v[0] : v);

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
const readJson = async (req, max) => {
  const raw = await readBody(req, max);
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw Object.assign(new Error("bad json"), { status: 400 });
  }
};

/**
 * deps = {
 *   key: SQUEAK_CLI_KEY (the only secret; tokens are signed under it),
 *   store: { get, put, del, list, claim, range, ready },   // NoSQL port; every key is prefixed here (db.js)
 *   currentUser?: () -> {userId, email, name} | null,       // the signed-in Catalyst user of THIS request (hosted login cookie)
 *   mail?: { send({to, subject, text, html}) },
 *   webOrigins?: ["https://..."],                           // the web app's origin(s): CORS and the handoff return, nothing else
 *   cors?: false,                                           // the platform answers CORS itself (Catalyst's project CORS list): send none, so no header is doubled
 *   publicBase?: string, publicPath?: string, handoffPath?: string,
 *   now?, random?, log?
 * }
 */
function createCliBackend(deps) {
  if (!deps || !deps.key) throw new Error("createCliBackend needs deps.key (SQUEAK_CLI_KEY)");
  const log = deps.log || (() => {});
  const now = () => (deps.now ? deps.now() : Date.now());
  const store = prefixed(deps.store);
  const webOrigins = (deps.webOrigins || []).map((o) => String(o).replace(/\/+$/, ""));
  const feed = createFeed(store);
  const ponds = createCliPonds({ store, feed, now: deps.now, mail: deps.mail, log, random: deps.random });
  const signin = createCliSignin({ store, scoped, key: deps.key, now: deps.now });

  const parseOr = (json) => {
    try {
      return JSON.parse(json);
    } catch {
      return null;
    }
  };
  const namesOf = async (userId) => parseOr(await store.get(NAMES_PK, userId));
  /** The display name a signed-in browser has, kept so a token (which carries only an email) can name its person. */
  async function rememberName(user) {
    const name = typeof user.name === "string" ? user.name.trim().slice(0, 100) : "";
    if (!name || !USER_ID.test(String(user.userId))) return;
    try {
      const had = await namesOf(user.userId);
      if (had && had.name === name && had.email === user.email) return;
      await store.put(NAMES_PK, user.userId, JSON.stringify({ name, email: user.email, at: now() }));
    } catch {
      // a name that cannot be remembered stays as it was
    }
  }

  /** The signed-in Catalyst user, null when nobody is; a transient lookup failure is thrown (busy), never read as signed out. */
  async function whoIsThis() {
    try {
      const u = deps.currentUser ? await deps.currentUser() : null;
      if (!u || typeof u.email !== "string" || !u.email || typeof u.userId !== "string" || !u.userId) return null;
      return { userId: u.userId, email: u.email, name: typeof u.name === "string" ? u.name : "" };
    } catch (e) {
      if (isTransient(e)) throw e;
      return null;
    }
  }
  /** A browser session (cookie) signs in the approve step; the web token (header) names a person on /me. */
  async function accountUser(req, allowToken) {
    const given = first(req.headers["x-squeak-account"]);
    if (allowToken && given !== undefined) {
      const t = typeof given === "string" ? scoped.verifyWebToken(deps.key, given, now()) : null;
      if (!t) return null;
      const rec = await namesOf(t.userId).catch(() => null);
      return { userId: t.userId, email: t.email, name: (rec && rec.name) || t.email.split("@")[0] };
    }
    const user = await whoIsThis();
    if (user) await rememberName(user);
    return user;
  }

  /** This function's public URL: configured, else this request's host plus the function's path. */
  function publicBase(req) {
    if (deps.publicBase) return String(deps.publicBase).replace(/\/+$/, "");
    const host = first(req.headers["x-forwarded-host"]) || first(req.headers.host) || "localhost";
    const proto =
      first(req.headers["x-forwarded-proto"]) || (/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? "http" : "https");
    return `${proto}://${host}${deps.publicPath || ""}`;
  }

  const x = { send, NO_STORE, signin, ponds, scoped, key: deps.key, now, namesOf, accountUser, publicBase, readJson };

  const handoffReturn = (value) => {
    try {
      const u = new URL(String(value));
      if (u.protocol !== "https:" && !(u.protocol === "http:" && u.hostname === "localhost")) return null;
      if (u.username || u.password || u.search || u.hash) return null;
      if (!webOrigins.includes(u.origin) || !HANDOFF_PATHS.includes(u.pathname)) return null;
      return `${u.origin}${u.pathname}`;
    } catch {
      return null;
    }
  };

  /** The confirm step's guard: only this person's own page (it carries it in a hidden field) can post it. */
  const confirmToken = (request, userId) =>
    crypto
      .createHmac("sha256", String(deps.key))
      .update(`squeak-cli-approve\n${request}\n${userId}`)
      .digest("base64url");

  /** html(res, status, body): one plain page, never cached, never framed, no scripts. */
  const html = (res, status, body) => {
    res.writeHead(status, {
      ...NO_STORE,
      "Content-Type": "text/html; charset=utf-8",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    });
    res.end(body);
  };

  /**
   * The link the terminal prints. Not signed in: straight to Catalyst's own hosted login and back here. Signed in: one confirm
   * ("Sign in the Squeak CLI with code ABCD-EFGH?" and an Approve button), then "Signed in."; the confirm stops a link sent to a
   * person from signing in somebody else's CLI.
   */
  async function approve(c) {
    const { res, url, method } = c;
    const request = method === "POST" ? "" : url.searchParams.get("request") || "";
    let form = null;
    if (method === "POST") {
      form = new URLSearchParams(await readBody(c.req, 2048));
    }
    const id = method === "POST" ? form.get("request") || "" : request;
    let code;
    try {
      code = await signin.show(id);
    } catch (e) {
      if (e instanceof CliError)
        return html(res, e.status, messagePage("This sign-in expired. Ask your agent to start again."));
      throw e;
    }
    let user;
    try {
      user = await whoIsThis();
    } catch (e) {
      if (!isTransient(e)) throw e;
      return html(res, 503, messagePage("Squeak is busy for a moment. Reload to try again."));
    }
    if (!user) {
      if (method === "POST")
        return html(res, 401, messagePage("Sign in first, then open the link from your agent again."));
      if (url.searchParams.get("n") === "1")
        return html(res, 401, messagePage("Squeak could not sign you in. Open the link from your agent again."));
      const again = `${deps.publicPath || ""}/approve?request=${encodeURIComponent(id)}&n=1`;
      return send(res, 302, undefined, {
        ...NO_STORE,
        Location: `/__catalyst/auth/login?redirect_url=${encodeURIComponent(again)}`,
        "Referrer-Policy": "no-referrer",
      });
    }
    await rememberName(user);
    const want = confirmToken(id, user.userId);
    if (method === "GET")
      return html(
        res,
        200,
        confirmPage({
          code,
          request: id,
          token: want,
          who: user.email || user.name || "",
          signOutUrl: `/__catalyst/auth/logout?redirect_url=${encodeURIComponent(`${deps.publicPath || ""}/approve?request=${encodeURIComponent(id)}`)}`,
        }),
      );
    const given = Buffer.from(form.get("token") || "");
    const have = Buffer.from(want);
    if (given.length !== have.length || !crypto.timingSafeEqual(given, have))
      return html(res, 400, messagePage("That did not work. Open the link from your agent again."));
    try {
      await signin.approve(id, code, user);
    } catch (e) {
      if (e instanceof CliError)
        return html(res, e.status, messagePage("That did not work. Start again from your agent."));
      throw e;
    }
    return html(res, 200, donePage());
  }

  async function handoff(c) {
    const { res, url } = c;
    const back = handoffReturn(url.searchParams.get("return"));
    if (!back)
      return send(res, 400, { error: "bad_request", message: "That return address is not allowed." }, NO_STORE);
    const backWith = (word) =>
      send(res, 302, undefined, {
        ...NO_STORE,
        Location: `${back}#squeak-signin=${word}`,
        "Referrer-Policy": "no-referrer",
      });
    let user;
    try {
      user = await whoIsThis();
    } catch (e) {
      if (!isTransient(e)) throw e;
      return backWith("busy"); // a busy lookup is not "signed out": another login would only loop
    }
    if (!user) {
      // One hosted-login round trip: a second signed-out arrival stops here, never loops.
      if (url.searchParams.get("n") === "1") return backWith("failed");
      const hint = HANDOFF_PROVIDERS.includes(url.searchParams.get("provider"))
        ? `&provider=${url.searchParams.get("provider")}`
        : "";
      // Catalyst strips the function's prefix from req.url, so the public callback path is configuration.
      const again = `${deps.handoffPath ?? url.pathname}?return=${encodeURIComponent(back)}${hint}&n=1`;
      return send(res, 302, undefined, {
        ...NO_STORE,
        Location: `/__catalyst/auth/login?redirect_url=${encodeURIComponent(again)}${hint}`,
        "Referrer-Policy": "no-referrer",
      });
    }
    await rememberName(user);
    const issued = scoped.issueWebToken(deps.key, user.userId, user.email, now());
    if (!issued) return send(res, 400, { error: "bad_request", message: "That account can't sign in." }, NO_STORE);
    return send(res, 302, undefined, {
      ...NO_STORE,
      Location: `${back}#squeak-token=${issued.token}&exp=${issued.expiresAt}`,
      "Referrer-Policy": "no-referrer",
    });
  }

  return async function handle(req, res) {
    const url = new URL(req.url || "/", "http://cli");
    const route = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method || "GET";
    const c = { req, res, url, route, method };
    try {
      // CORS: the web app's configured origin only, and only where a browser person may call (never `*`, never credentials).
      const origin = first(req.headers.origin);
      if (deps.cors !== false && typeof origin === "string" && webOrigins.includes(origin)) {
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
      if (route === "/approve" && (method === "GET" || method === "POST")) return await approve(c);
      if (route === "/me" && method === "GET") {
        const user = await accountUser(req, true);
        if (!user) return send(res, 401, { error: "not_signed_in", message: "Sign in first." }, NO_STORE);
        return send(res, 200, { userId: user.userId, email: user.email, name: user.name.trim() }, NO_STORE);
      }
      if (route === "/account/handoff" && method === "GET") return await handoff(c);
      if ((await runCli(x, c)) !== null) return;
      return send(res, 404, { error: "not_found", message: "There is no such page." }, NO_STORE);
    } catch (e) {
      if (isTransient(e)) {
        log(failureLine(route, e));
        return send(
          res,
          503,
          { error: "busy", message: "Squeak is busy for a moment. Try again shortly." },
          { ...NO_STORE, "Retry-After": "2" },
        );
      }
      log(failureLine(route, e));
      return send(res, 500, { error: "server", message: "Something went wrong on our side." }, NO_STORE);
    }
  };
}

module.exports = { createCliBackend };
