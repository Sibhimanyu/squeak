// The node:http side of the NativeServer's route tables: registers token-gated routes on the shared Router and answers a
// request from one when a route matches, else says so and the server's ladder carries on. It writes the same bytes the
// ladder did (`content-type: application/json`, no cache-control, no CORS header), re-throws a handler's error to the
// server's own mapper, and must never answer a request no route matches or read a body the handler did not ask for.
import crypto from "node:crypto";
import type http from "node:http";

import {
  HttpError,
  Router,
  json,
  type HandlerResult,
  type RouteMethod,
  type RouteRequest,
} from "../../shared/router.js";

export const TOKEN_HEADER = "x-squeak-token";

export function safeEquals(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** A non-empty string, else null (the ladder's `str`). */
export const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/** A project key from a path segment, percent-decoded; a bad escape is the ladder's 400. */
export function decodeKey(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, "bad project key");
  }
}

/** What a native route handler sees: the request, its path params (raw, as the ladder read them), query and body. */
export interface NativeCall {
  req: http.IncomingMessage;
  params: Record<string, string>;
  query: URLSearchParams;
  /** The JSON object body, read on demand with the server's own checks (415, 413, bad JSON). */
  body(maxBytes?: number): Promise<Record<string, unknown>>;
}

export interface NativeRoutesIo {
  token(): string;
  readBody(req: http.IncomingMessage, maxBytes?: number): Promise<Record<string, unknown>>;
}

type Settled = { ok: true; result: HandlerResult } | { ok: false; error: unknown };

export class NativeRoutes {
  readonly router: Router;
  private readonly slots = new WeakMap<RouteRequest, { req: http.IncomingMessage; settled?: Settled }>();

  constructor(private readonly io: NativeRoutesIo) {
    this.router = new Router({
      authenticators: {
        token: (request) => {
          const provided = request.headers[TOKEN_HEADER];
          const token = io.token();
          return typeof provided === "string" && token !== "" && safeEquals(provided, token);
        },
      },
    });
  }

  /** Registers a token-gated route; `fn` returns `json(value, status)` or throws the ladder's errors. */
  route(method: RouteMethod, pattern: string, fn: (call: NativeCall) => HandlerResult | Promise<HandlerResult>): void {
    this.router.route(method, pattern, { auth: "token" }, async (ctx) => {
      const slot = this.slots.get(ctx.request);
      if (!slot) return json(null);
      const call: NativeCall = {
        req: slot.req,
        params: ctx.params,
        query: ctx.query,
        body: (maxBytes) => this.io.readBody(slot.req, maxBytes),
      };
      try {
        slot.settled = { ok: true, result: await fn(call) };
      } catch (error) {
        slot.settled = { ok: false, error };
      }
      return json(null);
    });
  }

  /** Answers the request from a matching route (true), or touches nothing and returns false. */
  async dispatch(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const method = req.method ?? "GET";
    // The ladder read `pathname.split("/").filter(Boolean)` and never decoded an id: doubled and trailing slashes
    // collapse, and each segment is escaped once more so the router's decode hands the handler the raw segment.
    const path = `/${url.pathname
      .split("/")
      .filter(Boolean)
      .map((segment) => encodeURIComponent(segment))
      .join("/")}${url.search}`;
    if (!this.router.matches(method, path)) return false;
    const request: RouteRequest = { method, path, headers: headersOf(req), body: null };
    const slot: { req: http.IncomingMessage; settled?: Settled } = { req };
    this.slots.set(request, slot);
    const reply = await this.router.handle(request);
    const settled = slot.settled;
    if (!settled) {
      // The router refused before the handler ran (token): fail closed with its status and no body.
      res.writeHead(reply.status).end();
      return true;
    }
    if (!settled.ok) throw settled.error;
    const { result } = settled;
    if (result.kind === "json") {
      res.writeHead(result.status, { "content-type": "application/json" }).end(JSON.stringify(result.value));
    } else {
      res.writeHead(result.status, { "content-type": "text/plain" }).end(result.text);
    }
    return true;
  }
}

function headersOf(req: http.IncomingMessage): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    out[name] = Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}
