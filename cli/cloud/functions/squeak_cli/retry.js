// What "busy" means for the login function: one place that knows which failures may pass by themselves, and how the hosted-login
// lookup is retried. Pure: no SDK, no clock of its own (tests inject `sleep`).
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

/** An error the callers read as "busy, try again" (carries the cause for the log). */
function busyError(cause) {
  const e = new Error("busy");
  e.transient = true;
  e.status = 503;
  e.cause = cause;
  return e;
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs `fn`, retrying transient failures after each delay (ms, jittered by up to 30%). Other errors are thrown as they are. */
async function withRetry(fn, { delays = [250, 750], sleep = defaultSleep, random = Math.random } = {}) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= delays.length || !isTransient(e)) throw e;
      await sleep(Math.round(delays[i] * (0.7 + random() * 0.6)));
    }
  }
}

module.exports = { isTransient, busyError, withRetry };
