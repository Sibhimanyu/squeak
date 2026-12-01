// The HookIngress routes for talking with one chat (`/control/session/<id>/...`: its last message, activity, transcript,
// pending question and answer, a reply, and the Mac app's stop, setup and pull-request actions), moved out of its ladder
// unchanged. `<id>` is a host chat id or a terminal agent's fleet key, as `/state` hands it out. It owns method order,
// parsing and fixed sentences; the chat itself is behind `SessionDeps`. It must never answer a conversation without the
// token (the ladder's gate runs first) or put an error's text on the wire.
import { json, text } from "../../shared/router.js";
import { logger } from "../../utils/logger.js";
import { parseCursor } from "../transcript.js";
import { errorText, type ControlReply, type ControlRoutes } from "./http-adapter.js";

export interface SessionDeps {
  /** A chat's last message, whole (`GET .../message`); required, so the route answers 200 or 500, never 503. */
  sessionMessage(replyTarget: string): unknown;
  /** A chat's readable history (user and assistant text only), oldest first. */
  transcript?(replyTarget: string, limit: number, before?: number | null): unknown;
  reply(replyTarget: string, text: string, mode?: "queue" | "steer", answersTurn?: string | null): Promise<unknown>;
  /**
   * The current turn of a session, step by step, by its fleet key. Token-gated
   * like the rest: thinking and tool calls are the session's content.
   */
  activity?(sessionKey: string): unknown;
  /**
   * A host chat's pending question or plan, whole, with how an answer
   * would be delivered; null when nothing waits. Token-gated: it is content.
   */
  question?(hostSessionId: string): unknown;
  /** Answer that pending question or plan (body validated by the implementation). */
  answer?(hostSessionId: string, body: unknown): Promise<unknown>;
  /**
   * `POST /control/session/<target>/stop-retrying`: sends the agent Squeak's own steer (the text is built from the
   * session's current `looping`, never from the caller) through the normal send path. `refused` when it is not looping.
   */
  stopRetrying?(sessionId: string): Promise<unknown>;
  /**
   * A chat action from the Mac app: `stop` (the host's Stop), `setup` (`{ model, thinking?, fast? }`), `pr`
   * (ask a resting chat to open a pull request). The models it may pick from are `GET /control/models`.
   */
  sessionAction?(sessionId: string, action: "stop" | "setup" | "pr", body: Record<string, unknown>): Promise<unknown>;
}

export const TRANSCRIPT_DEFAULT_LIMIT = 40;
export const TRANSCRIPT_MAX_LIMIT = 200;

/** Default 40, at most 200; anything that is not a positive integer is the default. */
export function parseTranscriptLimit(raw: string | null): number {
  if (!raw || !/^\d{1,9}$/.test(raw)) {
    return TRANSCRIPT_DEFAULT_LIMIT;
  }
  const value = Number(raw);
  return value < 1 ? TRANSCRIPT_DEFAULT_LIMIT : Math.min(value, TRANSCRIPT_MAX_LIMIT);
}

/** A host chat id, or the fleet key of a terminal agent (`claude-transcript:<uuid>`). */
export const SESSION_ID = /^[A-Za-z0-9_:-]{1,120}$/;
const ID = { id: SESSION_ID };

const NOT_ALLOWED = text("method not allowed", 405);

/** A read the chat answers as JSON, or a fixed 500 (its error logged, never sent) when it throws. */
function answerJson(what: string, run: () => unknown): ControlReply {
  try {
    return json(run());
  } catch (error) {
    logger.warn(`control ${what} read failed`, { error: errorText(error) });
    return text("unavailable", 500);
  }
}

export function registerSessionRoutes(routes: ControlRoutes<SessionDeps>): void {
  const base = "/control/session/:id";

  routes.route(
    ["GET"],
    `${base}/message`,
    (c) => (c.method !== "GET" ? NOT_ALLOWED : answerJson("message", () => c.control.sessionMessage(c.params.id!))),
    ID,
  );

  routes.route(
    ["GET"],
    `${base}/activity`,
    (c) => {
      if (c.method !== "GET") return NOT_ALLOWED;
      if (!c.control.activity) return text("activity unavailable", 503);
      return answerJson("activity", () => c.control.activity!(c.params.id!));
    },
    ID,
  );

  routes.route(
    ["GET"],
    `${base}/question`,
    (c) => {
      if (c.method !== "GET") return NOT_ALLOWED;
      if (!c.control.question) return text("question unavailable", 503);
      return answerJson("question", () => c.control.question!(c.params.id!));
    },
    ID,
  );

  routes.route(
    ["GET"],
    `${base}/transcript`,
    (c) => {
      if (c.method !== "GET") return NOT_ALLOWED;
      if (!c.control.transcript) return text("transcript unavailable", 503);
      const rawLimit = c.query.get("limit");
      // `before` is a cursor from an earlier answer: digits only, anything else is refused, never guessed.
      const before = parseCursor(c.query.get("before"));
      if (before === "invalid") return text("bad cursor", 400);
      return answerJson("transcript", () =>
        c.control.transcript!(c.params.id!, parseTranscriptLimit(rawLimit), before),
      );
    },
    ID,
  );

  routes.route(
    ["POST"],
    `${base}/reply`,
    async (c) => {
      if (c.method !== "POST") return NOT_ALLOWED;
      const body = await c.body("lenient");
      if (!body.ok) return body.reply;
      let message: unknown;
      let mode: unknown;
      let answersTurn: unknown;
      try {
        // `null` has no `.text`: it is read as bad JSON, as it always was.
        const parsed = body.value as { text?: unknown; mode?: unknown; answersTurn?: unknown };
        message = parsed.text;
        mode = parsed.mode;
        answersTurn = parsed.answersTurn;
      } catch {
        return text("bad json", 400);
      }
      if (mode !== undefined && mode !== "queue" && mode !== "steer") return text("mode must be queue or steer", 400);
      if (typeof message !== "string" || !message.trim()) return text("text required", 400);
      if (answersTurn !== undefined && answersTurn !== null && typeof answersTurn !== "string") {
        return text("answersTurn must be a string", 400);
      }
      try {
        return json(await c.control.reply(c.params.id!, message, mode, answersTurn));
      } catch (error) {
        logger.warn("control reply failed", { error: errorText(error) });
        return text("reply failed", 500);
      }
    },
    ID,
  );

  routes.route(
    ["POST"],
    `${base}/answer`,
    async (c) => {
      if (c.method !== "POST") return NOT_ALLOWED;
      if (!c.control.answer) return text("answer unavailable", 503);
      const body = await c.body("lenient");
      if (!body.ok) return body.reply;
      try {
        return json(await c.control.answer(c.params.id!, body.value));
      } catch (error) {
        logger.warn("control answer failed", { error: errorText(error) });
        return text("answer failed", 500);
      }
    },
    ID,
  );

  for (const action of ["stop", "setup", "pr"] as const) {
    routes.route(
      ["POST"],
      `${base}/${action}`,
      async (c) => {
        if (c.method !== "POST") return NOT_ALLOWED;
        if (!c.control.sessionAction) return text("chat actions unavailable", 503);
        const body = await c.body("object");
        if (!body.ok) return body.reply;
        try {
          return json(await c.control.sessionAction(c.params.id!, action, body.value as Record<string, unknown>));
        } catch (error) {
          logger.warn("control chat action failed", { error: errorText(error) });
          return text("chat action failed", 500);
        }
      },
      ID,
    );
  }

  routes.route(
    ["POST"],
    `${base}/stop-retrying`,
    async (c) => {
      if (c.method !== "POST") return NOT_ALLOWED;
      if (!c.control.stopRetrying) return text("unavailable", 503);
      try {
        return json(await c.control.stopRetrying(c.params.id!));
      } catch (error) {
        logger.warn("control stop-retrying failed", { error: errorText(error) });
        return text("send failed", 500);
      }
    },
    ID,
  );
}
