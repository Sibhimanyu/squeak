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

const MAX_BUSY_RETRIES = 3;

/** The relay client. Retries `busy` (503) three times: Retry-After, doubled each time, with +-30% jitter so a crowd does not return together. */
export function createApi(c: Ctx, token?: string): Api {
  const base = (c.env["SQUEAK_RELAY_URL"] ?? c.env["SQUEAK_RELAY"] ?? DEFAULT_RELAY).replace(/\/+$/, "");
  return {
    async call<T>(method: string, path: string, opts: CallOptions = {}) {
      const headers: Record<string, string> = { accept: "application/json" };
      if (token) headers["x-squeak-cli"] = token;
      if (opts.duck) headers["x-squeak-duck"] = opts.duck;
      const init: RequestInit = { method, headers };
      if (opts.body !== undefined) {
        headers["content-type"] = "application/json";
        init.body = JSON.stringify(opts.body);
      }
      for (let attempt = 0; ; attempt++) {
        let res: Response;
        try {
          res = await c.fetch(base + path, init);
        } catch {
          throw serviceUnavailable();
        }
        if (res.status === 503 && attempt < MAX_BUSY_RETRIES) {
          const wait = Number(res.headers.get("retry-after"));
          const base = (Number.isFinite(wait) && wait > 0 ? wait : 1) * 1000 * 2 ** attempt;
          await c.sleep(Math.round(base * (0.7 + (c.random ?? Math.random)() * 0.6)));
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
          const code = typeof body["error"] === "string" ? body["error"] : res.status === 503 ? "busy" : "error";
          const message = typeof body["message"] === "string" ? body["message"] : "Squeak could not do that.";
          throw new ApiError(res.status, code, message, body);
        }
        return { status: res.status, body: body as T };
      }
    },
  };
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
      return new CliError("Squeak is busy right now.", "Wait a minute and run the command again.", err.code);
    default:
      if (err.status >= 502) return serviceUnavailable();
      return new CliError(err.message, undefined, err.code);
  }
}
