// Squeak CLI sign-in, the device flow (cli/docs/api.md, "Sign-in"). The CLI asks for a request and a short code, the person
// approves it in a browser signed in to their Squeak account, and the CLI collects a CLI token once.
// Requests live in this process's memory only (10 minutes): the CLI polls them every few seconds, so keeping them out of
// storage costs nothing and saves hundreds of calls. A restart loses pending requests; the person starts sign-in again.
const crypto = require("node:crypto");
const { CliError } = require("./events");

const REQUEST_TTL_MS = 10 * 60 * 1000;
const POLL_SECONDS = 3;
const MAX_WRONG_CODES = 5;
const MAX_OPEN = 2000;
/** No 0/O, 1/I/L: a code read off a terminal and typed on a phone. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const normCode = (c) =>
  String(c || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
const codeHash = (request, code) =>
  crypto
    .createHash("sha256")
    .update(`${request}\n${normCode(code)}`)
    .digest("hex");
const newCode = () => {
  let out = "";
  for (const b of crypto.randomBytes(8)) out += ALPHABET[b % ALPHABET.length];
  return out;
};
const expired = () => new CliError(410, "expired", "This sign-in expired. Start again from your agent.");

function createCliSignin({ scoped, key, now }) {
  const clock = () => (now ? now() : Date.now());
  const requests = new Map();

  const purge = () => {
    const t = clock();
    for (const [id, row] of requests) if (row.expiresAt <= t) requests.delete(id);
  };

  /** `base` is the login function's public URL (the approve page is one of its routes). */
  async function start(base) {
    purge();
    if (requests.size >= MAX_OPEN) throw new CliError(503, "busy", "Squeak is busy for a moment. Try again shortly.");
    const request = crypto.randomBytes(24).toString("base64url");
    const code = newCode();
    const expiresAt = clock() + REQUEST_TTL_MS;
    requests.set(request, { state: "pending", code, codeHash: codeHash(request, code), expiresAt, wrong: 0 });
    return {
      request,
      code: `${code.slice(0, 4)}-${code.slice(4)}`,
      url: `${base}/approve?request=${encodeURIComponent(request)}`,
      interval: POLL_SECONDS,
      expiresAt,
    };
  }

  function load(request) {
    if (typeof request !== "string" || !/^[A-Za-z0-9_-]{16,80}$/.test(request)) throw expired();
    const row = requests.get(request);
    if (!row) throw expired();
    if (row.expiresAt <= clock()) {
      requests.delete(request);
      throw expired();
    }
    return row;
  }

  /** { status: 202 } while pending; { status: 200, body } once, with the token. */
  async function poll(request) {
    const row = load(request);
    if (row.state !== "approved") return { status: 202, body: { state: "pending" } };
    requests.delete(request);
    const issued = scoped.issueCliToken(key, row.user.userId, row.user.email, clock());
    if (!issued) throw new CliError(400, "bad_request", "That account can't sign in to the CLI.");
    return {
      status: 200,
      body: {
        state: "done",
        token: issued.token,
        email: row.user.email,
        name: row.user.name,
        expiresAt: issued.expiresAt,
      },
    };
  }

  /** The signed-in person `user` approves `request` by its code. */
  async function approve(request, code, user) {
    const row = load(request);
    if (row.state === "approved") return;
    if (codeHash(request, code) !== row.codeHash) {
      row.wrong += 1;
      if (row.wrong >= MAX_WRONG_CODES) requests.delete(request);
      throw new CliError(400, "bad_request", "That code does not match. Check the code in your terminal.");
    }
    row.state = "approved";
    row.user = { userId: user.userId, email: user.email, name: user.name };
  }

  /** The code to show on the confirm page ("ABCD-EFGH") for a live, still-pending request; 410 when it is gone. */
  async function show(request) {
    const row = load(request);
    if (row.state === "approved") throw expired();
    return `${row.code.slice(0, 4)}-${row.code.slice(4)}`;
  }

  return { start, poll, approve, show };
}

module.exports = { createCliSignin, REQUEST_TTL_MS };
