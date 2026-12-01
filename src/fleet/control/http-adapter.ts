// The node:http side of the HookIngress control route tables: registers token-gated routes on the shared Router and
// answers a `/control/...` request from one when its path is registered, else says so and the ingress ladder carries on.
// It writes the bytes the ladder wrote (403 `forbidden` text, `respond` and `respondJson` headers, no CORS header) and
// leaves every method check, 405/503 precedence and error sentence to the handlers. It must never answer a path nothing
// registered, set an `access-control-*` header, or read a body a handler did not ask for.
import crypto from "node:crypto";
import type http from "node:http";

import { Router, type HandlerResult, type RouteMethod, type RouteRequest } from "../../shared/router.js";
import type { IngressControl } from "../hook-ingress.js";

const TOKEN_HEADER = "x-squeak-token";
const MAX_BODY_BYTES = 256 * 1024;
const SMALL_BODY_BYTES = 4096;

/** What a handler answers: a shared-router result, or raw bytes with their own headers (an audio sample). */
export type ControlReply =
  | HandlerResult
  | { status: number; kind: "raw"; headers: Record<string, string>; body: Buffer };

/**
 * How a handler wants its JSON body read:
 * - `lenient`: up to 256 KB, a blank body is `{}`, any JSON value passes;
 * - `strict`: up to 256 KB, a blank body is bad JSON;
 * - `small`: up to 4 KB, a blank body is `{}`, anything but a plain object arrives as `null`.
 * A body over the cap is answered 413 (then the connection is dropped) and bad JSON 400 `bad json`.
 */
export type BodyMode = "lenient" | "strict" | "small";

/** Not ok with a `reply` to return, or with none when the request failed mid-body (nothing is answered). */
export type BodyRead = { ok: true; value: unknown } | { ok: false; reply: ControlReply | undefined };

export interface ControlCall {
  control: IngressControl;
  /** The request's own method string, exactly as sent. */
  method: string;
  /** The path without its query. */
  pathname: string;
  query: URLSearchParams;
  /** True once the client has gone away. */
  closed(): boolean;
  body(mode: BodyMode): Promise<BodyRead>;
}

export type ControlHandler = (call: ControlCall) => ControlReply | undefined | Promise<ControlReply | undefined>;

export interface ControlRoutesIo {
  token(): string;
  control(): IngressControl | null;
}

interface Slot {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  control: IngressControl;
  bodyRead: boolean;
  destroyAfter: boolean;
  settled?: { ok: true; reply: ControlReply | undefined } | { ok: false };
}

function safeEquals(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export class ControlRoutes {
  readonly router: Router;
  /** Registered path -> the method its router entry was made under (the handler sees the real one). */
  private readonly paths = new Map<string, RouteMethod>();
  private readonly slots = new WeakMap<RouteRequest, Slot>();
  private readonly io: ControlRoutesIo;

  constructor(io: ControlRoutesIo) {
    this.io = io;
    this.router = new Router({
      authenticators: {
        token: (request) => {
          const provided = request.headers[TOKEN_HEADER]?.trim();
          const token = io.token();
          return Boolean(provided) && token !== "" && safeEquals(provided as string, token);
        },
      },
    });
  }

  /**
   * Registers a token-gated path for `methods` (the table the route-coverage test pins). The handler runs for any
   * method on the path and decides its own 405, as the ladder did; `methods` is what the route is documented to take.
   */
  route(methods: RouteMethod[], pattern: string, handler: ControlHandler): void {
    for (const method of methods) {
      this.router.route(method, pattern, { auth: "token" }, async (ctx) => {
        const slot = this.slots.get(ctx.request);
        if (!slot) return { status: 500, kind: "text", text: "internal error" };
        const url = slot.req.url ?? "";
        const call: ControlCall = {
          control: slot.control,
          method: slot.req.method ?? "",
          pathname: url.split("?")[0] ?? "",
          query: new URL(url, "http://localhost").searchParams,
          closed: () => slot.res.destroyed,
          body: (mode) => this.readBody(slot, mode),
        };
        try {
          slot.settled = { ok: true, reply: await handler(call) };
        } catch {
          slot.settled = { ok: false };
        }
        return { status: 200, kind: "text", text: "" };
      });
    }
    this.paths.set(pattern, methods[0] as RouteMethod);
  }

  /** Answers the request from a registered path (true), or touches nothing and returns false. */
  dispatch(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const url = req.url ?? "";
    const registered = this.paths.get(url.split("?")[0] ?? "");
    const control = this.io.control();
    if (!registered || !control) return false;
    void this.serve(req, res, control, registered, url);
    return true;
  }

  private async serve(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    control: IngressControl,
    method: RouteMethod,
    url: string,
  ): Promise<void> {
    const token = req.headers[TOKEN_HEADER];
    const request: RouteRequest = {
      method,
      path: url,
      headers: { [TOKEN_HEADER]: Array.isArray(token) ? token[0] : token },
      body: null,
    };
    const slot: Slot = { req, res, control, bodyRead: false, destroyAfter: false };
    this.slots.set(request, slot);
    await this.router.handle(request);
    const settled = slot.settled;
    if (!slot.bodyRead) req.resume();
    if (!settled) {
      // The router refused before the handler ran (the token): fail closed like the ladder's own gate.
      respond(res, 403, "forbidden");
      return;
    }
    if (!settled.ok) {
      respond(res, 500, "internal error");
      return;
    }
    const reply = settled.reply;
    if (reply) write(res, reply);
    if (slot.destroyAfter) req.destroy();
  }

  private readBody(slot: Slot, mode: BodyMode): Promise<BodyRead> {
    slot.bodyRead = true;
    const cap = mode === "small" ? SMALL_BODY_BYTES : MAX_BODY_BYTES;
    const { req } = slot;
    return new Promise((resolve) => {
      let body = "";
      let aborted = false;
      req.on("error", () => {
        aborted = true;
        resolve({ ok: false, reply: undefined });
      });
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
        if (body.length > cap && !aborted) {
          aborted = true;
          slot.destroyAfter = true;
          resolve({ ok: false, reply: { status: 413, kind: "text", text: "payload too large" } });
        }
      });
      req.on("end", () => {
        if (aborted) return;
        try {
          let value: unknown;
          if (mode === "lenient") value = JSON.parse(body || "{}");
          else if (mode === "strict") value = JSON.parse(body);
          else {
            const parsed: unknown = body.trim() === "" ? {} : JSON.parse(body);
            value = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : null;
          }
          resolve({ ok: true, value });
        } catch {
          resolve({ ok: false, reply: { status: 400, kind: "text", text: "bad json" } });
        }
      });
    });
  }
}

function write(res: http.ServerResponse, reply: ControlReply): void {
  if (reply.kind === "json") {
    res.writeHead(reply.status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(reply.value ?? null));
  } else if (reply.kind === "text") {
    respond(res, reply.status, reply.text);
  } else {
    res.writeHead(reply.status, reply.headers);
    res.end(reply.body);
  }
}

function respond(res: http.ServerResponse, status: number, text: string): void {
  res.writeHead(status, { "content-type": "text/plain" });
  res.end(text);
}
