// The login function's one way to the API server (AppSail): signed calls (internal-auth.js) for the three things only the
// browser's session can prove: "this person approves this sign-in", "what is this sign-in's code" and "give this person a web
// token". The function keeps no state and makes no storage call of its own.
const { sign } = require("./internal-auth");

/** Thrown for an answer the function should show as a plain page or status: { status, error }. */
class BridgeError extends Error {
  constructor(status, error) {
    super(error);
    this.status = status;
    this.error = error;
  }
}

function createBridge({ apiUrl, key, now, fetchImpl = fetch }) {
  const base = String(apiUrl || "").replace(/\/+$/, "");
  async function call(method, path, body) {
    const raw = body === undefined ? "" : JSON.stringify(body);
    const header = sign(key, { method, path, body: raw, now: now() });
    const r = await fetchImpl(`${base}${path}`, {
      method,
      headers: { "x-squeak-internal": header, ...(raw ? { "content-type": "application/json" } : {}) },
      ...(raw ? { body: raw } : {}),
    });
    if (r.status === 503 || r.status === 429 || r.status >= 500)
      throw Object.assign(new Error(`api ${r.status}`), { status: r.status, transient: true });
    if (r.status >= 400) throw new BridgeError(r.status, "refused");
    const text = await r.text();
    return text ? JSON.parse(text) : undefined;
  }
  return {
    signinCode: async (request) => (await call("GET", `/internal/signin/${encodeURIComponent(request)}`)).code,
    approve: (request, code, user) =>
      call("POST", `/internal/signin/${encodeURIComponent(request)}/approve`, { code, user }),
    webToken: (user) => call("POST", "/internal/web-token", { user }),
  };
}

module.exports = { createBridge, BridgeError };
