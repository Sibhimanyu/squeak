import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import { logger } from "../utils/logger.js";
import { takeEarlyServer } from "../squeak/early-listen.js";
import type { AddonRoute } from "../addons.js";
import { matchRoute } from "../addon-host.js";
import { buildControlTables, type ControlDeps, type ControlTables } from "./control/tables.js";
import { normalizeHookPayload } from "./hook-protocol.js";
import { StateAssembler } from "./state-assembler.js";
import type { AgentKind, HookEvent } from "./types.js";

const MAX_BODY_BYTES = 256 * 1024;
const TOKEN_HEADER = "x-squeak-token";
const AGENT_HEADER = "x-squeak-agent";
const HOOK_PID_HEADER = "x-squeak-hook-pid";

export interface HookIngressOptions {
  port: number;
  /** Where the shared secret lives, so installed hook scripts can read it. */
  tokenPath: string;
  onEvent: (event: HookEvent) => void;
  /**
   * Current fleet state, served to local UIs: the assembler builds it from named providers and owns the ETag cache
   * (`state-assembler.ts`). The daemon already computes this for Telegram; anything else that wants to draw it
   * should read the same answer rather than reimplementing the observers.
   */
  state?: StateAssembler;
  /** A bare reader (an early daemon answer, a test double), wrapped in an assembler; `state` wins when both are set. */
  readState?: () => unknown;
  /** With `readState`: how long a built `/state` body is reused (ms). Default 750. */
  stateTtlMs?: number;
  /** Longest a `/state?wait=<etag>` is held before answering 304 (ms). Default 25000. */
  stateWaitMs?: number;
  /** Called on every `/state` request: someone is looking (the monitor's poll backs off when nobody is). */
  onStateRead?: () => void;
  /** The agent that sent a hook, by its pid: who started it is worked out after the reply, never on its time. */
  onSpawn?: (sessionId: string, hookPid: number) => Promise<void> | void;
  /**
   * Whether an agent hook's event is used at all. False (neither external add-on is on): a hook is answered 200 and
   * dropped, so a script left in an agent's settings never sees an error. Absent: always used.
   */
  acceptEvents?: () => boolean;
}

/**
 * What the daemon supplies for the control routes, and the add-on routes the ladder serves itself. The per-area
 * dependencies are typed by the file that owns each route table (`control/*.ts`); this is only their union.
 */
export type IngressDeps = ControlDeps & {
  /**
   * Control routes an add-on serves (src/addons.ts `AddonRoute`; the host relay's `/control/relay*` are the
   * first). Token-gated, no CORS header; a wrong method on a known path is 405, 400 for a body that is not a JSON
   * object, 413 over the size cap. The route's own `{ status, body }` is answered as JSON. Absent without add-ons.
   */
  addonRoutes?: AddonRoute[];
};

/**
 * A loopback-only HTTP endpoint that installed agent hooks POST to.
 *
 * Every handler answers immediately and does the real work afterwards: these
 * requests sit in the critical path of somebody's agent, and a bridge that
 * hesitates here is a bridge that makes their terminal feel slow. Nothing on
 * this server can block an agent — by construction, there is no response an
 * agent waits on.
 */
export class HookIngressServer {
  private readonly options: HookIngressOptions;
  private server: http.Server | null = null;
  private token: string;
  private control: IngressDeps | null = null;
  // The control routes are route tables (spec 04, `control/*.ts`); only the add-on routes stay in the ladder below.
  private readonly tables: ControlTables;
  private readonly state: StateAssembler | null;

  constructor(options: HookIngressOptions) {
    this.options = options;
    this.state =
      options.state ??
      (options.readState
        ? StateAssembler.fromReader(
            options.readState,
            options.stateTtlMs === undefined ? {} : { ttlMs: options.stateTtlMs },
          )
        : null);
    this.token = "";
    this.tables = buildControlTables({ token: () => this.token, control: () => this.control });
  }

  /** Stable across restarts so already-installed hook scripts keep working. */
  static ensureToken(tokenPath: string): string {
    try {
      const existing = fs.readFileSync(tokenPath, "utf8").trim();
      if (existing.length >= 16) {
        return existing;
      }
    } catch {
      // No token yet; fall through and mint one.
    }

    const token = crypto.randomBytes(24).toString("hex");
    fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
    fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
    return token;
  }

  /** Set after construction: the replier is built by whoever owns the bot. */
  setControl(control: IngressDeps | null): void {
    this.control = control;
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.token = HookIngressServer.ensureToken(this.options.tokenPath);

    // The daemon binds its port before the slow work (`squeak/early-listen.ts`); take that socket over.
    const adopted = takeEarlyServer(this.options.port);
    if (adopted) {
      adopted.on("request", (request, response) => this.handle(request, response));
      this.server = adopted;
      logger.info("fleet hook ingress listening", { port: this.options.port, early: true });
      return;
    }
    const server = http.createServer((request, response) => {
      this.handle(request, response);
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = (): void => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      // Loopback only. This endpoint accepts anything the token allows, so it
      // must never be reachable from outside the machine.
      server.listen(this.options.port, "127.0.0.1");
    });

    this.server = server;
    logger.info("fleet hook ingress listening", { port: this.options.port });
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) {
      return;
    }
    // Held state long-polls would keep close() waiting up to their deadline.
    if (this.stateWaiters.size > 0) {
      for (const release of [...this.stateWaiters]) release();
      server.closeAllConnections?.();
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  private handle(request: http.IncomingMessage, response: http.ServerResponse): void {
    // Read-only state for local UIs. No token: it is loopback-only and
    // reveals nothing a process on this machine could not already read from
    // the same files. Requiring one would mean shipping the secret into
    // every UI for no gain.
    if (request.method === "GET" && (request.url === "/state" || request.url?.startsWith("/state?"))) {
      this.serveState(request, response);
      request.resume();
      return;
    }

    if (request.url?.startsWith("/control/")) {
      this.handleControl(request, response);
      return;
    }

    if (request.method !== "POST" || !request.url?.startsWith("/hook")) {
      respond(response, 404, "not found");
      request.resume();
      return;
    }

    const provided = headerValue(request, TOKEN_HEADER);
    if (!provided || !safeEquals(provided, this.token)) {
      respond(response, 403, "forbidden");
      request.resume();
      return;
    }

    const agent = normalizeAgentHeader(headerValue(request, AGENT_HEADER));
    if (!agent) {
      respond(response, 400, "unknown agent");
      request.resume();
      return;
    }

    if (this.options.acceptEvents && !this.options.acceptEvents()) {
      respond(response, 200, "ok");
      request.resume();
      return;
    }

    let body = "";
    let aborted = false;

    request.on("data", (chunk: Buffer) => {
      if (aborted) {
        return;
      }
      body += chunk.toString("utf8");
      if (body.length > MAX_BODY_BYTES) {
        aborted = true;
        respond(response, 413, "payload too large");
        request.destroy();
      }
    });

    request.on("end", () => {
      if (aborted) {
        return;
      }
      // Acknowledge first, parse second: the hook script is holding an agent's
      // turn open until this returns.
      respond(response, 200, "ok");
      const hookPid = Number.parseInt(headerValue(request, HOOK_PID_HEADER) ?? "", 10);
      this.dispatch(agent, body, Number.isInteger(hookPid) && hookPid > 1 ? hookPid : null);
    });

    request.on("error", () => {
      aborted = true;
    });
  }

  /**
   * The token gate and the "no control yet" answer for everything under `/control/`, then the route tables
   * (`control/*.ts`: the session, chat, account, settings and voice routes, each with its own docs) and the add-on
   * routes. A path nothing serves is 404.
   */
  private handleControl(request: http.IncomingMessage, response: http.ServerResponse): void {
    const provided = headerValue(request, TOKEN_HEADER);
    if (!provided || !this.token || !safeEquals(provided, this.token)) {
      respond(response, 403, "forbidden");
      request.resume();
      return;
    }
    const control = this.control;
    if (!control) {
      respond(response, 503, "control unavailable");
      request.resume();
      return;
    }

    // Control routes live in route tables (spec 04, `control/*.ts`); each answers only a path it registered, else the
    // request carries on. The tables before the add-ons win over an add-on's route, the ones after lose to it.
    for (const table of this.tables.beforeAddons) if (table.dispatch(request, response)) return;

    const addonPath = (request.url ?? "").split("?")[0] ?? "";
    const addonMatches = (control.addonRoutes ?? []).flatMap((route) => {
      const params = matchRoute(route.path, addonPath);
      return params ? [{ route, params }] : [];
    });
    if (addonMatches.length > 0) {
      const match = addonMatches.find((candidate) => candidate.route.method === request.method);
      if (!match) {
        request.resume();
        respond(response, 405, "method not allowed");
        return;
      }
      const { route, params } = match;
      const answer = (body: Record<string, unknown>) =>
        Promise.resolve()
          .then(() => route.handle(body, params))
          .then((outcome) => respondJson(response, outcome.status, outcome.body))
          .catch(() => {
            logger.warn("control add-on route failed", { path: addonPath });
            respond(response, 500, "add-on route failed");
          });
      if (route.method === "GET") {
        request.resume();
        void answer({});
        return;
      }
      let body = "";
      let aborted = false;
      request.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
        if (body.length > MAX_BODY_BYTES && !aborted) {
          aborted = true;
          respond(response, 413, "payload too large");
          request.destroy();
        }
      });
      request.on("end", () => {
        if (aborted) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(body || "{}");
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
        } catch {
          respond(response, 400, "bad json");
          return;
        }
        void answer(parsed as Record<string, unknown>);
      });
      request.on("error", () => {
        aborted = true;
      });
      return;
    }

    for (const table of this.tables.afterAddons) if (table.dispatch(request, response)) return;

    respond(response, 404, "not found");
    request.resume();
  }

  private readonly stateWaiters = new Set<() => void>();

  /**
   * `/state`, with a cheap "has anything changed": the body carries an `ETag`; `If-None-Match` gets a 304 when it
   * still matches, and `?wait=<etag>` holds the request (up to `stateWaitMs`) and answers the moment it differs,
   * else 304. Older clients that send neither get the plain 200.
   */
  private serveState(request: http.IncomingMessage, response: http.ServerResponse): void {
    const state = this.state;
    if (!state) {
      respond(response, 503, "no state available");
      return;
    }
    try {
      this.options.onStateRead?.();
    } catch {
      // a reader's request never fails on the poll's bookkeeping
    }
    const headers = (etag: string): Record<string, string> => ({
      "content-type": "application/json",
      "cache-control": "no-store",
      etag: `"${etag}"`,
    });
    try {
      const url = new URL(request.url ?? "/state", "http://127.0.0.1");
      const waitFor = url.searchParams.get("wait");
      const inm = headerValue(request, "if-none-match")?.replace(/^W\//, "").replace(/"/g, "");
      const known = waitFor || inm || null;
      const entry = state.entry();
      if (!known || known !== entry.etag) {
        response.writeHead(200, headers(entry.etag));
        response.end(entry.body);
        return;
      }
      if (!waitFor) {
        response.writeHead(304, headers(entry.etag));
        response.end();
        return;
      }
      const deadline = Date.now() + (this.options.stateWaitMs ?? 25000);
      const step = Math.max(50, this.options.stateTtlMs ?? 750);
      // Between changes a waiter sleeps for the assembler's safety net, not every TTL; an invalidation wakes it in `step`.
      const idle = Math.max(step, state.safetyNetMs);
      let timer: NodeJS.Timeout | null = null;
      let woken = false;
      let unsubscribe: (() => void) | null = null;
      const release = (): void => {
        if (timer) clearTimeout(timer);
        timer = null;
        unsubscribe?.();
        unsubscribe = null;
        this.stateWaiters.delete(release);
      };
      const wake = (): void => {
        if (woken || timer === null) return;
        woken = true;
        clearTimeout(timer);
        timer = setTimeout(check, step);
      };
      const check = (): void => {
        if (response.writableEnded || response.destroyed) {
          release();
          return;
        }
        try {
          const now = state.entry();
          const changed = now.etag !== known;
          if (changed || Date.now() >= deadline) {
            release();
            response.writeHead(changed ? 200 : 304, headers(now.etag));
            response.end(changed ? now.body : undefined);
            return;
          }
          woken = false;
          timer = setTimeout(check, Math.min(idle, Math.max(50, deadline - Date.now())));
        } catch {
          release();
          respond(response, 500, "state unavailable");
        }
      };
      this.stateWaiters.add(release);
      response.on("close", release);
      unsubscribe = state.onInvalidated(wake);
      timer = setTimeout(check, step);
    } catch (error) {
      logger.warn("fleet state serialisation failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      respond(response, 500, "state unavailable");
    }
  }

  private dispatch(agent: AgentKind, body: string, hookPid: number | null = null): void {
    let payload: unknown;
    try {
      payload = JSON.parse(body || "{}");
    } catch {
      logger.debug("fleet hook received unparseable body", { agent });
      return;
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return;
    }

    const event = normalizeHookPayload(agent, payload as Record<string, unknown>, new Date().toISOString());
    if (!event) {
      return;
    }

    try {
      this.options.onEvent(event);
    } catch (error) {
      logger.warn("fleet hook handler threw", { error: error instanceof Error ? error.message : String(error) });
    }

    if (hookPid !== null && event.sessionId && this.options.onSpawn) {
      try {
        void Promise.resolve(this.options.onSpawn(event.sessionId, hookPid)).catch((error) => {
          logger.warn("hook onSpawn failed", { error: error instanceof Error ? error.message : String(error) });
        });
      } catch (error) {
        // A hook is never worth failing over, but a spawn the daemon missed means no pid for that session: logged.
        logger.warn("hook onSpawn threw", { error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
}

function headerValue(request: http.IncomingMessage, name: string): string | null {
  const raw = request.headers[name];
  if (typeof raw === "string") {
    return raw.trim();
  }
  if (Array.isArray(raw) && typeof raw[0] === "string") {
    return raw[0].trim();
  }
  return null;
}

function normalizeAgentHeader(value: string | null): AgentKind | null {
  if (value === "claude" || value === "codex") {
    return value;
  }
  return null;
}

function safeEquals(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function respondJson(response: http.ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(value ?? null));
}

function respond(response: http.ServerResponse, status: number, text: string): void {
  response.writeHead(status, { "content-type": "text/plain" });
  response.end(text);
}
