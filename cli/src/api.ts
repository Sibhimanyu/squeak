import type { Ctx } from "./context.js";
import { DEFAULT_RELAY } from "./context.js";
import { CliError, ExpiredSignIn, RemovedFromPond, serviceUnavailable } from "./errors.js";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface CallOptions {
  body?: unknown;
  duck?: string;
}

export interface Api {
  call: <T = Record<string, unknown>>(
    method: string,
    path: string,
    opts?: CallOptions,
  ) => Promise<{ status: number; body: T }>;
}

const MAX_RETRIES = 4;

/** Answers that mean "not now", not "no": the platform's rate limit (429), a request timeout, a busy server. */
const BUSY_STATUS = new Set([408, 429, 503]);
/** A server hiccup. Asking again is safe only when asking changes nothing (a read). */
const HICCUP_STATUS = new Set([500, 502, 504]);

/**
 * The relay client. A transient failure is retried here and never reaches the agent: a busy answer (503, 429, 408) for any
 * call, and a server hiccup (500, 502, 504) or a dropped connection for a read. Each wait doubles (Retry-After first when the
 * server gave one) with +-30% jitter so a crowd does not return together.
 */
export function createApi(c: Ctx, token?: string): Api {
  const base = (c.env["SQUEAK_RELAY_URL"] ?? c.env["SQUEAK_RELAY"] ?? DEFAULT_RELAY).replace(/\/+$/, "");
  return {
    async call<T>(method: string, path: string, opts: CallOptions = {}) {
      const headers: Record<string, string> = { accept: "application/json" };
      if (token) headers["x-squeak-cli"] = token;
      if (opts.duck) headers["x-squeak-duck"] = opts.duck;
      const init: RequestInit = { method, headers };
      const isRead = method === "GET";
      if (opts.body !== undefined) {
        headers["content-type"] = "application/json";
        init.body = JSON.stringify(opts.body);
      }
      const backoff = async (attempt: number, header: string | null) => {
        const asked = Number(header);
        const secs = Number.isFinite(asked) && asked > 0 ? asked : 1;
        await c.sleep(Math.round(secs * 1000 * 2 ** attempt * (0.7 + (c.random ?? Math.random)() * 0.6)));
      };
      for (let attempt = 0; ; attempt++) {
        let res: Response;
        try {
          res = await c.fetch(base + path, init);
        } catch {
          if (isRead && attempt < MAX_RETRIES) {
            await backoff(attempt, null);
            continue;
          }
          throw serviceUnavailable();
        }
        const retryable = BUSY_STATUS.has(res.status) || (isRead && HICCUP_STATUS.has(res.status));
        if (retryable && attempt < MAX_RETRIES) {
          await backoff(attempt, res.headers.get("retry-after"));
          continue;
        }
        const text = await res.text();
        let body: Record<string, unknown>;
        try {
          body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        } catch {
          body = {};
        }
        // A sign-in route needs no token; if the relay answers it with 401/404 the route isn't served at all.
        if (!token && (res.status === 401 || res.status === 404 || (res.status >= 502 && res.status !== 503)))
          throw serviceUnavailable();
        if (res.status >= 400) {
          const busy = BUSY_STATUS.has(res.status);
          const code = typeof body["error"] === "string" ? body["error"] : busy ? "busy" : "error";
          const message =
            typeof body["message"] === "string"
              ? body["message"]
              : busy
                ? "Squeak is busy right now."
                : `Squeak's service answered with an error it did not explain (HTTP ${res.status}).`;
          throw new ApiError(res.status, code, message, body);
        }
        return { status: res.status, body: body as T };
      }
    },
  };
}

/** True for a failure that passes by itself: the caller may wait and ask again. */
export function isTransient(err: unknown): boolean {
  return err instanceof CliError && (err.code === "busy" || err.code === "service_unavailable");
}

/** Turn a relay error into a plain sentence and the fix. */
export function explain(err: unknown): unknown {
  if (!(err instanceof ApiError)) return err;
  switch (err.code) {
    case "not_signed_in":
      return new ExpiredSignIn();
    case "not_member":
      return new CliError(err.message, "Ask the Owner to invite you, then run `squeak join <owner/repo>`.", err.code);
    case "removed_from_pond":
      return new RemovedFromPond(err.message);
    case "not_owner":
      return new CliError(err.message, "Only the Pond's Owner can do that.", err.code);
    case "invite_required":
      return new CliError(err.message, "Ask the Owner to run `squeak invite <your email>`, then join again.", err.code);
    case "wrong_email": {
      const invited = typeof err.body["invitedEmail"] === "string" ? ` (${err.body["invitedEmail"]})` : "";
      return new CliError(
        err.message,
        `The invite is for another account${invited}. Run \`squeak logout\`, then \`squeak login\` with that email.`,
        err.code,
      );
    }
    case "busy":
      return new CliError("Squeak is busy right now.", "Run the same command again in a minute.", err.code);
    default:
      if (err.status >= 500) return serviceUnavailable();
      return new CliError(err.message, undefined, err.code);
  }
}
