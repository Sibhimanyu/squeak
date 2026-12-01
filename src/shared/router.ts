/**
 * The one small HTTP router (spec 04): a route declares its method, path pattern, access level and body once, and
 * the router writes auth, body cap, JSON parse and error mapping once. Pure and portable: it takes a plain
 * `RouteRequest` and returns a plain `RouteReply`, so handlers test without HTTP and a Node `http` adapter, the relay
 * and a worker can all sit on top. It must never touch sockets, set a CORS header, or invent a default access level.
 *
 * Semantics, in the order they apply to one request:
 *
 * 1. Path matching ignores the query string. Patterns are `/a/:id/b`; a `:name` segment matches one non-empty segment
 *    (percent-decoded; a bad escape is 400). A trailing slash is a different path. Among routes that match, the one
 *    with the most literal segments wins, then registration order.
 * 2. No route matches the path: 404 `not found`, before any credential check (the answer is the same for everyone).
 * 3. The path matches but not the method: 405 `method not allowed` with `Allow`, unless every route on that path is
 *    gated and the caller passes none of their levels, which is 401 (a stranger cannot learn a gated path exists).
 *    There is no implicit HEAD or OPTIONS: both are 405, so no preflight is ever answered.
 * 4. Access: every route names `auth` (`"token" | "member" | "owner" | "none"`); registering one without it throws.
 *    `"none"` is the only level that needs no authenticator. A gated level with no authenticator wired, or one that
 *    throws or rejects, refuses with 401 `unauthorized`: the router fails closed.
 * 5. Body (only for a route that declares a `body` schema): over the cap is 413 `payload too large`, counted in UTF-8
 *    bytes (route `maxBodyBytes`, else the router's, else 256 KiB); a missing, blank or non-JSON body is 400
 *    `invalid json`; the schema may throw `HttpError` (its status and message are the answer) and returns the typed
 *    value. Auth runs first, so an unauthenticated caller's body is never parsed. A route with no schema ignores any
 *    body. An adapter that streams should stop reading at `bodyLimit(method, path)` and answer 413 itself.
 * 6. The handler runs. `HttpError` maps to its status and message as text; any other throw is 500 `internal error`
 *    (the cause is never put on the wire).
 *
 * JSON replies carry `content-type: application/json` and `cache-control: no-store`; errors are `text/plain`.
 * No reply ever carries an `access-control-*` header: control routes are token-gated with no CORS (AGENTS.md).
 */

export type RouteMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type RouteAuth = "token" | "member" | "owner" | "none";

/** `headers` keys are lower-case; `path` may include a query string; `body` is the raw text, null when none. */
export interface RouteRequest {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
  body: string | null;
}

export interface RouteReply {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface RouteContext<B> {
  request: RouteRequest;
  params: Record<string, string>;
  query: URLSearchParams;
  body: B;
  /** The level that let this request in (`"none"` for an open route). */
  auth: RouteAuth;
}

/** What a handler returns: build it with `json` or `text`. */
export type HandlerResult =
  | { status: number; kind: "json"; value: unknown }
  | { status: number; kind: "text"; text: string };

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export function json(value: unknown, status = 200): HandlerResult {
  return { status, kind: "json", value };
}

export function text(body: string, status = 200): HandlerResult {
  return { status, kind: "text", text: body };
}

export type Authenticator = (request: RouteRequest) => boolean | Promise<boolean>;

export interface RouterOptions {
  /** One check per gated level; a level with none wired refuses everyone. */
  authenticators: Partial<Record<Exclude<RouteAuth, "none">, Authenticator>>;
  /** Default body cap in UTF-8 bytes; 256 KiB when absent. */
  maxBodyBytes?: number;
}

export interface RouteOptions<B> {
  auth: RouteAuth;
  /** Declares a JSON body: receives the parsed value, returns the typed one or throws `HttpError`. */
  body?: (value: unknown) => B;
  maxBodyBytes?: number;
}

export interface RouteInfo {
  method: RouteMethod;
  pattern: string;
  auth: RouteAuth;
}

export const DEFAULT_MAX_BODY_BYTES = 256 * 1024;

interface Entry extends RouteInfo {
  segments: string[];
  literals: number;
  schema: ((value: unknown) => unknown) | undefined;
  cap: number;
  handler: (ctx: RouteContext<never>) => HandlerResult | Promise<HandlerResult>;
}

const AUTH_LEVELS: readonly RouteAuth[] = ["token", "member", "owner", "none"];
const encoder = new TextEncoder();

export class Router {
  private readonly entries: Entry[] = [];

  constructor(private readonly options: RouterOptions) {}

  route<B = undefined>(
    method: RouteMethod,
    pattern: string,
    options: RouteOptions<B>,
    handler: (ctx: RouteContext<B>) => HandlerResult | Promise<HandlerResult>,
  ): void {
    if (!options || !AUTH_LEVELS.includes(options.auth)) {
      throw new Error(`route ${method} ${pattern}: auth must be declared ("token", "member", "owner" or "none")`);
    }
    if (!pattern.startsWith("/")) {
      throw new Error(`route ${method} ${pattern}: pattern must start with "/"`);
    }
    if (this.entries.some((e) => e.method === method && e.pattern === pattern)) {
      throw new Error(`duplicate route ${method} ${pattern}`);
    }
    const segments = pattern.split("/").slice(1);
    this.entries.push({
      method,
      pattern,
      auth: options.auth,
      segments,
      literals: segments.filter((s) => !s.startsWith(":")).length,
      schema: options.body as ((value: unknown) => unknown) | undefined,
      cap: options.maxBodyBytes ?? this.options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
      handler: handler as Entry["handler"],
    });
  }

  /** Every route, in registration order; the route-coverage helper iterates this. */
  describe(): RouteInfo[] {
    return this.entries.map(({ method, pattern, auth }) => ({ method, pattern, auth }));
  }

  /** The body cap an adapter should enforce while streaming; 0 when the route reads no body or does not exist. */
  bodyLimit(method: string, path: string): number {
    try {
      const found = this.match(method, path);
      return found && found.entry.schema ? found.entry.cap : 0;
    } catch {
      return 0;
    }
  }

  /** True when a route serves this exact method and path; an adapter that shares its server with an older ladder asks first. */
  matches(method: string, path: string): boolean {
    try {
      return this.match(method, path) !== null;
    } catch {
      return false;
    }
  }

  async handle(request: RouteRequest): Promise<RouteReply> {
    try {
      return await this.dispatch(request);
    } catch (error) {
      return error instanceof HttpError ? failure(error.status, error.message) : failure(500, "internal error");
    }
  }

  private async dispatch(request: RouteRequest): Promise<RouteReply> {
    const method = request.method.toUpperCase();
    const { pathname, query } = splitPath(request.path);
    const onPath = this.entries.filter((e) => matchSegments(e.segments, pathname) !== null);
    if (onPath.length === 0) {
      return failure(404, "not found");
    }
    const found = this.match(method, request.path);
    if (!found) {
      if (
        onPath.every((e) => e.auth !== "none") &&
        !(await this.passesAny(
          onPath.map((e) => e.auth),
          request,
        ))
      ) {
        return failure(401, "unauthorized");
      }
      const allow = [...new Set(onPath.map((e) => e.method))].sort().join(", ");
      return { ...failure(405, "method not allowed"), headers: { "content-type": "text/plain", allow } };
    }
    const { entry, params } = found;
    if (!(await this.passes(entry.auth, request))) {
      return failure(401, "unauthorized");
    }
    let body: unknown = undefined;
    if (entry.schema) {
      const raw = request.body;
      if (raw !== null && encoder.encode(raw).length > entry.cap) {
        return failure(413, "payload too large");
      }
      let parsed: unknown;
      try {
        if (raw === null || raw.trim() === "") {
          throw new Error("empty");
        }
        parsed = JSON.parse(raw);
      } catch {
        return failure(400, "invalid json");
      }
      body = entry.schema(parsed);
    }
    const result = await entry.handler({ request, params, query, body, auth: entry.auth } as RouteContext<never>);
    return result.kind === "json"
      ? {
          status: result.status,
          headers: { "content-type": "application/json", "cache-control": "no-store" },
          body: JSON.stringify(result.value ?? null),
        }
      : { status: result.status, headers: { "content-type": "text/plain" }, body: result.text };
  }

  private match(method: string, path: string): { entry: Entry; params: Record<string, string> } | null {
    const { pathname } = splitPath(path);
    let best: { entry: Entry; params: Record<string, string> } | null = null;
    for (const entry of this.entries) {
      if (entry.method !== method.toUpperCase()) {
        continue;
      }
      const params = matchSegments(entry.segments, pathname);
      if (params && (!best || entry.literals > best.entry.literals)) {
        best = { entry, params };
      }
    }
    return best;
  }

  private async passes(level: RouteAuth, request: RouteRequest): Promise<boolean> {
    if (level === "none") {
      return true;
    }
    const check = this.options.authenticators[level];
    if (!check) {
      return false;
    }
    try {
      return (await check(request)) === true;
    } catch {
      return false;
    }
  }

  private async passesAny(levels: RouteAuth[], request: RouteRequest): Promise<boolean> {
    for (const level of new Set(levels)) {
      if (await this.passes(level, request)) {
        return true;
      }
    }
    return false;
  }
}

function failure(status: number, message: string): RouteReply {
  return { status, headers: { "content-type": "text/plain" }, body: message };
}

function splitPath(raw: string): { pathname: string; query: URLSearchParams } {
  const hash = raw.indexOf("#");
  const clean = hash === -1 ? raw : raw.slice(0, hash);
  const q = clean.indexOf("?");
  return q === -1
    ? { pathname: clean, query: new URLSearchParams() }
    : { pathname: clean.slice(0, q), query: new URLSearchParams(clean.slice(q + 1)) };
}

/** Params for a match, null for none. A malformed escape throws `HttpError(400)`, which `handle` maps. */
function matchSegments(pattern: string[], pathname: string): Record<string, string> | null {
  if (!pathname.startsWith("/")) {
    return null;
  }
  const parts = pathname.split("/").slice(1);
  if (parts.length !== pattern.length) {
    return null;
  }
  const params: Record<string, string> = {};
  for (let i = 0; i < pattern.length; i += 1) {
    const want = pattern[i] as string;
    const got = parts[i] as string;
    if (want.startsWith(":")) {
      if (got === "") {
        return null;
      }
      try {
        params[want.slice(1)] = decodeURIComponent(got);
      } catch {
        throw new HttpError(400, "bad path");
      }
    } else if (want !== got) {
      return null;
    }
  }
  return params;
}
