// The HookIngress routes for what hangs off one chat (`/control/session/<id>/...`: its queue of waiting messages, the
// person's project and archive choices, what it changed, and one subagent's steps), moved out of its ladder unchanged.
// It owns method order, parsing and fixed sentences; the work is behind `SessionDetailDeps`. It must never put an
// error's text on the wire, and clips a queued message's text on the way out.
import { json, text } from "../../shared/router.js";
import { logger } from "../../utils/logger.js";
import { errorText, type ControlCall, type ControlReply, type ControlRoutes } from "./http-adapter.js";
import { SESSION_ID } from "./session.js";

export interface SessionDetailDeps {
  /**
   * A host chat's queue of messages waiting for the turn to end (the host replier's queue); null when it
   * cannot be read (relay down, not a host chat). Token-gated: queued text is conversation content.
   */
  queue?(sessionId: string): Promise<Array<{ id: string; text: string; mode: string; position: number }> | null>;
  /** Steer a queued message in now (`promote`) or delete it (`cancel`); the same path the phone's signed command takes. */
  queueAction?(
    sessionId: string,
    messageId: string,
    action: "promote" | "cancel",
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
  /**
   * What a session changed against its base branch (`GET .../changes`), and one listed file's diff
   * (`GET .../changes/file?path=`). Null when the session is unknown, has no folder, or is not a repository.
   */
  changes?(sessionKey: string): Promise<unknown | null>;
  changeFile?(sessionKey: string, path: string): Promise<unknown | null>;
  /**
   * One Claude subagent's own steps (fleet/subagent-activity.ts), by the session's fleet key and the
   * tool-use id of its Agent call. Null when the session has no such subagent. Token-gated.
   */
  subagentActivity?(sessionKey: string, taskId: string): unknown;
  /**
   * `POST /control/session/<sessionKey>/project` with exactly `{ projectId: string | null }` (null = not in any
   * project): the person's correction of which project a session belongs to (fleet/project-inference.ts). 400
   * `{ error }` with a fixed sentence for a bad body or an unknown project. Token-gated, no CORS header.
   */
  projectCorrection?: (sessionKey: string, request: unknown) => { ok: true } | { ok: false; reason: string };
  /**
   * `POST /control/session/<sessionKey>/archive` with exactly `{ archived: boolean }`: hides a thread in Squeak only
   * (`archived-sessions.json`; a Squeak chat goes through the session host), or shows it again. 400 `{ error }` with a
   * fixed sentence for a bad body or a busy thread. Token-gated, no CORS header.
   */
  archiveThread?: (sessionKey: string, request: unknown) => Promise<{ ok: true } | { ok: false; reason: string }>;
}

/** A queued message's text is clipped on the way out. */
const MAX_QUEUE_TEXT = 4000;
const MESSAGE = /^[A-Za-z0-9_-]{1,120}$/;
const TASK = /^[A-Za-z0-9_-]{8,80}$/;
const ID = { id: SESSION_ID };
const NOT_ALLOWED = text("method not allowed", 405);

export function registerSessionDetailRoutes(routes: ControlRoutes<SessionDetailDeps>): void {
  const base = "/control/session/:id";

  routes.route(
    ["GET"],
    `${base}/subagent/:task/activity`,
    (c): ControlReply => {
      if (c.method !== "GET") return NOT_ALLOWED;
      if (!c.control.subagentActivity) return text("subagent activity unavailable", 503);
      try {
        const read = c.control.subagentActivity(c.params.id!, c.params.task!);
        return read === null || read === undefined ? text("not found", 404) : json(read);
      } catch (error) {
        logger.warn("control subagent activity read failed", { error: errorText(error) });
        return text("unavailable", 500);
      }
    },
    { ...ID, task: TASK },
  );

  // `GET .../queue` lists; `POST .../queue/<message>/promote|cancel` steers one in or deletes it.
  const queue = async (c: ControlCall<SessionDetailDeps>): Promise<ControlReply> => {
    const verb = c.params.message === undefined ? undefined : (c.pathname.split("/").pop() as "promote" | "cancel");
    if (c.method !== (verb ? "POST" : "GET")) return NOT_ALLOWED;
    const { queue: list, queueAction } = c.control;
    if (!list || !queueAction) return text("queue unavailable", 503);
    try {
      if (verb) {
        // One read, not two: the relay reads the queue again for the message's revision and refuses an id that
        // is not pending ("That message already went to the agent."), which is the anchor this read used to be.
        const outcome = await c.control.queueAction!(c.params.id!, c.params.message!, verb);
        return json(outcome, outcome.ok ? 200 : outcome.reason.startsWith("That message already") ? 404 : 409);
      }
      const items = await c.control.queue!(c.params.id!);
      if (!items) return text("queue unavailable", 404);
      return json({ items: items.map((item) => ({ ...item, text: item.text.slice(0, MAX_QUEUE_TEXT) })) });
    } catch (error) {
      logger.warn("control queue failed", { error: errorText(error) });
      return text("queue failed", 500);
    }
  };
  routes.route(["GET"], `${base}/queue`, queue, ID);
  for (const verb of ["promote", "cancel"]) {
    routes.route(["POST"], `${base}/queue/:message/${verb}`, queue, { ...ID, message: MESSAGE });
  }

  routes.route(
    ["POST"],
    `${base}/project`,
    async (c) => {
      if (c.method !== "POST") return NOT_ALLOWED;
      if (!c.control.projectCorrection) return text("project correction unavailable", 503);
      const read = await c.body("lenient");
      if (!read.ok) return read.reply;
      const outcome = c.control.projectCorrection(c.params.id!, read.value);
      return outcome.ok ? json({ ok: true }) : json({ error: outcome.reason }, 400);
    },
    ID,
  );

  routes.route(
    ["POST"],
    `${base}/archive`,
    async (c) => {
      if (c.method !== "POST") return NOT_ALLOWED;
      if (!c.control.archiveThread) return text("archive unavailable", 503);
      const read = await c.body("lenient");
      if (!read.ok) return read.reply;
      try {
        const outcome = await c.control.archiveThread(c.params.id!, read.value);
        return outcome.ok ? json({ ok: true }) : json({ error: outcome.reason }, 400);
      } catch {
        return text("archive failed", 500);
      }
    },
    ID,
  );

  // `.../changes` lists the files; `.../changes/file?path=<listed path>` is one file's diff.
  const changes = async (c: ControlCall<SessionDetailDeps>): Promise<ControlReply> => {
    if (c.method !== "GET") return NOT_ALLOWED;
    try {
      let read: Promise<unknown> | undefined;
      if (c.pathname.endsWith("/file")) {
        if (c.control.changeFile) {
          const path = c.query.get("path");
          read =
            path && path.length <= 1024 && !path.includes("\0")
              ? c.control.changeFile(c.params.id!, path)
              : Promise.resolve(null);
        }
      } else {
        read = c.control.changes?.(c.params.id!);
      }
      if (!read) return text("changes unavailable", 503);
      const value = await read;
      return value === null ? text("not found", 404) : json(value);
    } catch (error) {
      logger.warn("control changes read failed", { error: errorText(error) });
      return text("unavailable", 500);
    }
  };
  routes.route(["GET"], `${base}/changes`, changes, ID);
  routes.route(["GET"], `${base}/changes/file`, changes, ID);
}
