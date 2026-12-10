// The login function's handler (cli/docs/adr/0003-catalyst-usage.md): the two routes that need Catalyst's hosted login and the
// browser's session cookie, which only exists on a function origin, so they stay here:
//   GET|POST /approve            the CLI sign-in's confirm page (cli/docs/api.md, "Sign-in")
//   GET      /account/handoff    the web app's sign-in: hosted login, then a 302 back with a web token in the fragment
//   GET      /account/logout     the web app's sign-out: ends the hosted-login session, then a 302 back to the app
// Everything else is the API server's. The function holds no state and makes no storage call: what it needs from the backend
// (a sign-in's code, approval, a web token) goes through bridge.js, signed.
const crypto = require("node:crypto");
const { confirmPage, donePage, messagePage } = require("./approve-page");
const { BridgeError } = require("./bridge");
const { isTransient } = require("./retry");

const NO_STORE = { "Cache-Control": "no-store" };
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

/**
 * deps = { key, bridge, currentUser: () -> {userId, email, name} | null (the hosted-login cookie of THIS request),
 *          webOrigins: [...], publicPath?, handoffPath?, log? }
 */
function createLoginFunction(deps) {
  if (!deps || !deps.key) throw new Error("createLoginFunction needs deps.key (SQUEAK_CLI_KEY)");
  const log = deps.log || (() => {});
  const webOrigins = (deps.webOrigins || []).map((o) => String(o).replace(/\/+$/, ""));

  /** The signed-in Catalyst user, null when nobody is; a transient lookup failure is thrown (busy), never read as signed out. */
  async function whoIsThis() {
    try {
      const u = deps.currentUser ? await deps.currentUser() : null;
      if (!u || typeof u.email !== "string" || !u.email || typeof u.userId !== "string" || !u.userId) return null;
      return { userId: u.userId, email: u.email, name: typeof u.name === "string" ? u.name.trim() : "" };
    } catch (e) {
      if (isTransient(e)) throw e;
      return null;
    }
  }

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

  /** Where Catalyst's hosted login ends its session (the accounts domain's logout for this project) and returns to `back`. */
  const logoutTo = (back) =>
    deps.logoutBase
      ? `${deps.logoutBase}?servicename=ZohoCatalyst&serviceurl=${encodeURIComponent(back)}`
      : `/__catalyst/auth/logout?redirect_url=${encodeURIComponent(back)}`;

  /**
   * The project-domain logout: the same URL the Catalyst Web SDK's signOut uses (`/accounts/p/<ZAID>/logout`, on THIS origin, so the
   * IAM proxy clears the project-domain session cookie, not just the portal's). Then on to `next`, an absolute URL.
   */
  const zaid = /\/accounts\/p\/(\d+)\/logout/.exec(String(deps.logoutBase || ""))?.[1];
  const projectOrigin = (() => {
    try {
      return new URL(String(deps.publicUrl)).origin;
    } catch {
      return "";
    }
  })();
  const projectLogout = (next) =>
    zaid
      ? `${projectOrigin}/accounts/p/${zaid}/logout?servicename=ZohoCatalyst&serviceurl=${encodeURIComponent(next)}`
      : next;
  const publicBase = () => `${deps.publicUrl || ""}${deps.publicUrl ? "" : deps.publicPath || ""}`;
  /** Sign-out chain: project-domain logout, then this function's stage=portal hop, then the portal logout, then `back`. */
  const signOutChain = (back) =>
    projectLogout(`${publicBase()}/account/logout?stage=portal&return=${encodeURIComponent(back)}`);

  /** Marks "this browser signed out"; the next handoff then ends any surviving session and shows the hosted login. */
  const GUARD = "squeak_signed_out";
  const hasGuard = (req) => new RegExp(`(?:^|;\\s*)${GUARD}=1`).test(String((req.headers || {}).cookie || ""));
  const guardCookie = (on) =>
    `${GUARD}=${on ? "1" : ""}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${on ? 3600 : 0}`;
  /** A sign-out may come back to the app, or to this function's own approve page. */
  const logoutReturn = (value) => {
    const back = handoffReturn(value);
    if (back) return back;
    const own = `${publicBase()}/approve?request=`;
    return deps.publicUrl && String(value).startsWith(own) && /^[\w=%.-]*$/.test(String(value).slice(own.length))
      ? String(value)
      : null;
  };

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
  const busyPage = (res) => html(res, 503, messagePage("Squeak is busy for a moment. Reload to try again."));
  const expiredPage = (res) => html(res, 410, messagePage("This sign-in expired. Ask your agent to start again."));

  /**
   * The link the terminal prints. Not signed in: straight to Catalyst's own hosted login and back here. Signed in: one confirm
   * ("Sign in the Squeak CLI with code ABCD-EFGH?" and an Approve button), then "Signed in."; the confirm stops a link sent to a
   * person from signing in somebody else's CLI.
   */
  async function approve(c) {
    const { req, res, url, method } = c;
    const form = method === "POST" ? new URLSearchParams(await readBody(req, 2048)) : null;
    const id = form ? form.get("request") || "" : url.searchParams.get("request") || "";
    let code;
    try {
      code = await deps.bridge.signinCode(id);
    } catch (e) {
      if (e instanceof BridgeError) return expiredPage(res);
      if (isTransient(e)) return busyPage(res);
      throw e;
    }
    if (method === "GET" && hasGuard(req) && url.searchParams.get("n") !== "1") {
      const again = `${deps.publicPath || ""}/approve?request=${encodeURIComponent(id)}&n=1`;
      return send(res, 302, undefined, {
        ...NO_STORE,
        "Set-Cookie": guardCookie(false),
        Location: projectLogout(`${projectOrigin}/__catalyst/auth/login?redirect_url=${encodeURIComponent(again)}`),
        "Referrer-Policy": "no-referrer",
      });
    }
    let user;
    try {
      user = await whoIsThis();
    } catch (e) {
      if (!isTransient(e)) throw e;
      return busyPage(res);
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
          signOutUrl: `${publicBase()}/account/logout?return=${encodeURIComponent(`${publicBase()}/approve?request=${encodeURIComponent(id)}`)}`,
        }),
      );
    const given = Buffer.from(form.get("token") || "");
    const have = Buffer.from(want);
    if (given.length !== have.length || !crypto.timingSafeEqual(given, have))
      return html(res, 400, messagePage("That did not work. Open the link from your agent again."));
    try {
      await deps.bridge.approve(id, code, user);
    } catch (e) {
      if (e instanceof BridgeError)
        return html(res, 400, messagePage("That did not work. Start again from your agent."));
      if (isTransient(e)) return busyPage(res);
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
    if (hasGuard(c.req) && url.searchParams.get("n") !== "1") {
      // This browser signed out: end any session that survived, then show the hosted login (never an instant return).
      const hint = HANDOFF_PROVIDERS.includes(url.searchParams.get("provider"))
        ? `&provider=${url.searchParams.get("provider")}`
        : "";
      const again = `${deps.handoffPath ?? url.pathname}?return=${encodeURIComponent(back)}${hint}&n=1`;
      const login = `${projectOrigin}/__catalyst/auth/login?redirect_url=${encodeURIComponent(again)}${hint}`;
      return send(res, 302, undefined, {
        ...NO_STORE,
        "Set-Cookie": guardCookie(false),
        Location: projectLogout(login),
        "Referrer-Policy": "no-referrer",
      });
    }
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
      const again = `${deps.handoffPath ?? url.pathname}?return=${encodeURIComponent(back)}${hint}&n=1`;
      return send(res, 302, undefined, {
        ...NO_STORE,
        Location: `/__catalyst/auth/login?redirect_url=${encodeURIComponent(again)}${hint}`,
        "Referrer-Policy": "no-referrer",
      });
    }
    let issued;
    try {
      issued = await deps.bridge.webToken(user);
    } catch (e) {
      if (e instanceof BridgeError) return backWith("failed");
      if (isTransient(e)) return backWith("busy");
      throw e;
    }
    return send(res, 302, undefined, {
      ...NO_STORE,
      Location: `${back}#squeak-token=${issued.token}&exp=${issued.expiresAt}`,
      "Referrer-Policy": "no-referrer",
    });
  }

  /** Sign out of the hosted login too (its session cookie lives on this origin, so the web app can only end it by passing through here). */
  function logout(c) {
    const { res, url } = c;
    const back = logoutReturn(url.searchParams.get("return"));
    if (!back)
      return send(res, 400, { error: "bad_request", message: "That return address is not allowed." }, NO_STORE);
    const portal = url.searchParams.get("stage") === "portal";
    return send(res, 302, undefined, {
      ...NO_STORE,
      "Set-Cookie": guardCookie(true),
      Location: portal ? logoutTo(back) : signOutChain(back),
      "Referrer-Policy": "no-referrer",
    });
  }

  return async function handle(req, res) {
    const url = new URL(req.url || "/", "http://cli");
    const route = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method || "GET";
    const c = { req, res, url, route, method };
    try {
      if (route === "/approve" && (method === "GET" || method === "POST")) return await approve(c);
      if (route === "/account/handoff" && method === "GET") return await handoff(c);
      if (route === "/account/logout" && method === "GET") return logout(c);
      // Squeak 0.2.x called its API on this function's address. It moved to AppSail; tell those clients plainly (not a bare 404).
      if (route === "/cli" || route.startsWith("/cli/"))
        return send(
          res,
          426,
          {
            error: "update_required",
            message: "This version of Squeak is out of date. Run `npx -y squeak-cli@latest`, then sign in again.",
          },
          NO_STORE,
        );
      return send(res, 404, { error: "not_found", message: "There is no such page." }, NO_STORE);
    } catch (e) {
      log(`login failed: ${route} ${(e && e.name) || "Error"} ${String((e && e.message) || "").slice(0, 120)}`);
      if (isTransient(e))
        return send(res, 503, { error: "busy", message: "Squeak is busy." }, { ...NO_STORE, "Retry-After": "2" });
      return send(res, 500, { error: "server", message: "Something went wrong on our side." }, NO_STORE);
    }
  };
}

module.exports = { createLoginFunction };
