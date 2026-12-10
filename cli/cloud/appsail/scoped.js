// The CLI backend's tokens, signed under its own secret (SQUEAK_CLI_KEY), never the app relay's. One shape, two jobs, told apart
// by prefix and by the domain tag inside the MAC, so neither verifies as the other, nor as any app token:
//
//   ct.<userId>.<expMs>.<emailBase64url>.<mac>   a CLI token (x-squeak-cli), 90 days: the terminal, a person's agents
//   at.<userId>.<expMs>.<emailBase64url>.<mac>   a web token (x-squeak-account), 30 days: the CLI web app in a browser
const crypto = require("node:crypto");

const USER = /^[A-Za-z0-9_-]{1,64}$/;
const DOMAINS = { ct: "squeak-cli-token", at: "squeak-cli-web-token" };
const CLI_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const WEB_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const mac = (key, prefix, userId, exp, emailB64) =>
  crypto
    .createHmac("sha256", String(key))
    .update(`${DOMAINS[prefix]}\n${userId}\n${exp}\n${emailB64}`)
    .digest("base64url");

function issue(prefix, key, userId, email, nowMs, ttlMs) {
  if (!key || typeof userId !== "string" || !USER.test(userId) || typeof email !== "string" || !email) return null;
  const exp = nowMs + ttlMs;
  const emailB64 = Buffer.from(email, "utf8").toString("base64url");
  return {
    token: `${prefix}.${userId}.${exp}.${emailB64}.${mac(key, prefix, userId, exp, emailB64)}`,
    expiresAt: exp,
  };
}

/** { userId, email } for a genuine, unexpired value of this prefix, else null. */
function verify(prefix, key, text, nowMs) {
  if (!key || typeof text !== "string") return null;
  const p = text.split(".");
  if (p.length !== 5 || p[0] !== prefix) return null;
  const [, userId, expText, emailB64, given] = p;
  if (!USER.test(userId) || !/^\d{1,15}$/.test(expText) || !/^[A-Za-z0-9_-]{1,400}$/.test(emailB64)) return null;
  const exp = Number(expText);
  if (exp <= nowMs) return null;
  const want = Buffer.from(mac(key, prefix, userId, exp, emailB64));
  const have = Buffer.from(given);
  if (want.length !== have.length || !crypto.timingSafeEqual(want, have)) return null;
  return { userId, email: Buffer.from(emailB64, "base64url").toString("utf8") };
}

const issueCliToken = (key, userId, email, nowMs, ttlMs = CLI_TOKEN_TTL_MS) =>
  issue("ct", key, userId, email, nowMs, ttlMs);
const verifyCliToken = (key, token, nowMs) => verify("ct", key, token, nowMs);
const issueWebToken = (key, userId, email, nowMs, ttlMs = WEB_TOKEN_TTL_MS) =>
  issue("at", key, userId, email, nowMs, ttlMs);
const verifyWebToken = (key, token, nowMs) => verify("at", key, token, nowMs);

module.exports = { issueCliToken, verifyCliToken, issueWebToken, verifyWebToken, CLI_TOKEN_TTL_MS, WEB_TOKEN_TTL_MS };
