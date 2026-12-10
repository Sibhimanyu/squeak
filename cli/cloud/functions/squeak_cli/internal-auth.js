// The signed calls between the login function and this server (cli/docs/adr/0003-catalyst-usage.md). The function sees the
// browser's Catalyst session; this server owns everything else. The function proves itself with an HMAC over the method, path,
// body and a timestamp under SQUEAK_CLI_KEY (the only shared secret). This file is copied verbatim into the function.
const crypto = require("node:crypto");

const WINDOW_MS = 60 * 1000;
const bodyHash = (body) =>
  crypto
    .createHash("sha256")
    .update(body || "")
    .digest("hex");
const mac = (key, ts, method, path, body) =>
  crypto
    .createHmac("sha256", String(key))
    .update(`squeak-cli-internal\n${ts}\n${method}\n${path}\n${bodyHash(body)}`)
    .digest("base64url");

/** The `x-squeak-internal` header value for one call. */
const sign = (key, { method, path, body = "", now }) => `${now}.${mac(key, now, method, path, body)}`;

/** True when `header` is a fresh, correct signature for exactly this method, path and body. */
function verify(key, header, { method, path, body = "", now }) {
  if (typeof header !== "string") return false;
  const dot = header.indexOf(".");
  const ts = Number(header.slice(0, dot));
  if (dot < 1 || !Number.isFinite(ts) || Math.abs(now - ts) > WINDOW_MS) return false;
  const want = Buffer.from(mac(key, ts, method, path, body));
  const have = Buffer.from(header.slice(dot + 1));
  return want.length === have.length && crypto.timingSafeEqual(want, have);
}

module.exports = { sign, verify };
