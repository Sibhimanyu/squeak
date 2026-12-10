// Catalyst rate-limits SDK calls on the Development environment ("429 Concurrency limit reached for the feature COMPONENT"),
// and any component can fail for a moment. This file is the one place that knows what "transient" means and how a call is
// retried: index.js wraps every SDK port with a gate, handler.js only asks `isTransient` to answer 503 instead of 500.
// Pure: no SDK, no clock of its own (tests inject `sleep` and `random`).

const NETWORK = /^(ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EPIPE|UND_ERR_[A-Z_]+)$/;
const statusOf = (e) => {
  const raw = e && (e.statusCode ?? e.status ?? (typeof e.code === "number" ? e.code : undefined));
  const n = Number(raw);
  return Number.isInteger(n) && n >= 100 ? n : 0;
};

/** True for a failure that may pass by itself: 429, 5xx, a network error, or Catalyst's concurrency-limit message. */
function isTransient(e) {
  if (!e) return false;
  if (typeof e.transient === "boolean") return e.transient; // an error that says so itself (a missing setup is not a busy moment)
  const status = statusOf(e);
  if (status === 429 || status >= 500) return true;
  if (typeof e.code === "string" && NETWORK.test(e.code)) return true;
  return /concurrency limit|too many requests|fetch failed|socket hang up/i.test(String(e.message || ""));
}

/** An error the callers read as "busy, try again" (carries the cause for the log). */
function busyError(cause) {
  const e = new Error("busy");
  e.transient = true;
  e.status = 503;
  e.cause = cause;
  return e;
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs `fn`, retrying transient failures after each delay (ms, jittered by up to 30% either way). Other errors, and the
 * last transient one, are thrown as they are.
 */
async function withRetry(fn, { delays = [150, 400, 900], sleep = defaultSleep, random = Math.random } = {}) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= delays.length || !isTransient(e)) throw e;
      await sleep(Math.round(delays[i] * (0.7 + random() * 0.6)));
    }
  }
}

/**
 * One gate per function instance: at most `max` SDK calls in flight (the rest wait their turn), each retried by withRetry.
 * Wrap leaf SDK calls only: a call made from inside a running one could wait on itself.
 */
function createGate({ max = 8, ...retryOpts } = {}) {
  let active = 0;
  const queue = [];
  const release = () => {
    const next = queue.shift();
    if (next) next();
    else active--;
  };
  const enter = () => {
    if (active < max) {
      active++;
      return Promise.resolve();
    }
    return new Promise((resolve) => queue.push(resolve));
  };
  return {
    async run(fn) {
      await enter();
      try {
        return await withRetry(fn, retryOpts);
      } finally {
        release();
      }
    },
    get inFlight() {
      return active;
    },
  };
}

/** An SDK object (built fresh by `target()` per call) whose every method runs through the gate. */
function guard(gate, target) {
  return new Proxy(
    {},
    {
      get: (_, name) => {
        const v = target()[name];
        return typeof v === "function" ? (...args) => gate.run(() => target()[name](...args)) : v;
      },
    },
  );
}

/** What the catch-all logs for a failure: the route and the error, never a body, header or token. */
function failureLine(route, e) {
  const clean = String(route).replace(/[^/]{20,}/g, "*");
  const name = (e && e.name) || "Error";
  const code = (e && (e.statusCode || e.status || e.code)) || "";
  // A store or SDK error can echo the row key it failed on (a Connect ticket, a token): long id-like runs and key/value
  // pairs are masked before the clip, the same way route ids are.
  const msg = String((e && e.message) || "")
    .replace(/\s+/g, " ")
    .replace(/\b(zapikey|auth|access_token|token|ticket|nonce|key|secret)=[^&\s"']+/gi, "$1=*")
    .replace(/[A-Za-z0-9_-]{20,}/g, "*")
    .slice(0, 120);
  return `request failed: ${clean} ${name} ${code} ${msg}`.trimEnd();
}

module.exports = { isTransient, busyError, withRetry, createGate, guard, failureLine };
