// What "busy" means for the CLI backend, in one place. Catalyst rate-limits SDK calls ("429 Concurrency limit reached for the
// feature COMPONENT"); this server answers that with 503 busy + Retry-After and lets the CLI back off, instead of retrying
// inside the request and piling more calls on. Pure: no SDK, no clock.

const NETWORK = /^(ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EPIPE|UND_ERR_[A-Z_]+)$/;
const statusOf = (e) => {
  const raw = e && (e.statusCode ?? e.status ?? (typeof e.code === "number" ? e.code : undefined));
  const n = Number(raw);
  return Number.isInteger(n) && n >= 100 ? n : 0;
};

/** True for a failure that may pass by itself: 429, 5xx, a network error, or Catalyst's concurrency-limit message. */
function isTransient(e) {
  if (!e) return false;
  if (typeof e.transient === "boolean") return e.transient;
  const status = statusOf(e);
  if (status === 429 || status >= 500) return true;
  if (typeof e.code === "string" && NETWORK.test(e.code)) return true;
  return /concurrency limit|too many requests|fetch failed|socket hang up/i.test(String(e.message || ""));
}

/** True when the store says its table is not there ("404 No such table"): a missing console step, not a busy moment. */
function isStoreMissing(e) {
  if (!e) return false;
  if (e.storeMissing === true) return true;
  return statusOf(e) === 404 && /no such table|table.{0,40}(not found|does not exist)/i.test(String(e.message || ""));
}

/** An error the callers read as "busy, try again" (carries the cause for the log). */
function busyError(cause) {
  const e = new Error("busy");
  e.transient = true;
  e.status = 503;
  e.cause = cause;
  return e;
}

/**
 * Caps the storage calls of this process: at most `max` in flight. A call that would be the max+1th is refused at once with a
 * busy error (never queued, never retried here), so a burst turns into 503s the CLI backs off from, not a pile of calls.
 */
function createStoreGuard(store, { max = 8 } = {}) {
  let inFlight = 0;
  const run = async (fn) => {
    if (inFlight >= max) throw busyError(new Error("storage calls in flight at the cap"));
    inFlight++;
    try {
      return await fn();
    } finally {
      inFlight--;
    }
  };
  const guarded = {
    get: (pk, doc) => run(() => store.get(pk, doc)),
    put: (pk, doc, json, exists) => run(() => store.put(pk, doc, json, exists)),
    insert: (pk, items) => run(() => store.insert(pk, items)),
    del: (pk, doc) => run(() => store.del(pk, doc)),
    range: (pk, after, limit) => run(() => store.range(pk, after, limit)),
    probe: () => run(() => store.probe()),
  };
  Object.defineProperty(guarded, "inFlight", { get: () => inFlight });
  return guarded;
}

/** What the catch-all logs for a failure: the route and the error, never a body, header or token. */
function failureLine(route, e) {
  const clean = String(route).replace(/[^/]{20,}/g, "*");
  const name = (e && e.name) || "Error";
  const code = (e && (e.statusCode || e.status || e.code)) || "";
  const msg = String((e && e.message) || "")
    .replace(/\s+/g, " ")
    .replace(/\b(zapikey|auth|access_token|token|ticket|nonce|key|secret)=[^&\s"']+/gi, "$1=*")
    .replace(/[A-Za-z0-9_-]{20,}/g, "*")
    .slice(0, 160);
  return `request failed: ${clean} ${name} ${code} ${msg}`.trimEnd();
}

module.exports = { isTransient, isStoreMissing, busyError, createStoreGuard, failureLine };
