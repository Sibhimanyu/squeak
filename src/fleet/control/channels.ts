// The HookIngress chat-channel control routes (the Telegram bot photo, the Cliq handlers, channel health, Telegram
// candidates and test), moved out of its ladder unchanged. It owns method order and fixed sentences only. It must never
// put an error on the wire or in the Cliq log line: the handlers' text holds the signing secret.
import { json, text } from "../../shared/router.js";
import { logger } from "../../utils/logger.js";
import { errorText, type ControlRoutes } from "./http-adapter.js";

export interface ChannelsDeps {
  /**
   * `POST /control/telegram/avatar`: set the Telegram bot's profile photo to Squeak's logo (telegram/avatar.ts).
   * Body `{}` or `{ which: "logo" }`; answers `{ message }` or `{ error }` (429 when tried within 30 s).
   */
  telegramAvatar?(
    request: unknown,
  ): Promise<{ ok: true; message: string } | { ok: false; reason: string; retry?: boolean }>;
  /**
   * `GET /control/cliq/handlers`: the three Cliq handlers to paste (code holds the signing secret: token-gated, no
   * CORS, never logged) and `POST /control/cliq/handlers/regenerate`: new relay id and secret (cliq/handlers.ts).
   */
  cliqHandlers?(): unknown;
  cliqRegenerate?(): unknown;
  /** `POST /control/cliq/handlers/retry`: hosted Macs try registering the Cliq key again now. */
  cliqRetry?(): unknown;
  /** Which channels are set up and healthy. Never carries a secret. */
  channels?(): unknown;
  /** Chats that messaged the Telegram bot without being allowed. */
  telegramCandidates?(): unknown;
  /** Send a hello to every allowed Telegram chat. */
  telegramTest?(): Promise<unknown>;
}

export function registerChannelsRoutes(routes: ControlRoutes<ChannelsDeps>): void {
  routes.route(["POST"], "/control/telegram/avatar", async (c) => {
    if (c.method !== "POST") return text("method not allowed", 405);
    if (!c.control.telegramAvatar) return text("avatar unavailable", 503);
    const read = await c.body("lenient");
    if (!read.ok) return read.reply;
    try {
      const outcome = await c.control.telegramAvatar(read.value);
      if (!outcome.ok) return json({ error: outcome.reason }, outcome.retry ? 429 : 400);
      return json({ message: outcome.message });
    } catch {
      logger.warn("control telegram avatar failed");
      return text("avatar failed", 500);
    }
  });

  const cliq = {
    "/control/cliq/handlers": ["GET", "cliqHandlers"],
    "/control/cliq/handlers/regenerate": ["POST", "cliqRegenerate"],
    "/control/cliq/handlers/retry": ["POST", "cliqRetry"],
  } as const;
  for (const [path, [method, key]] of Object.entries(cliq)) {
    routes.route([method], path, async (c) => {
      if (c.method !== method) return text("method not allowed", 405);
      const handler = c.control[key];
      if (!handler) return text("cliq setup unavailable", 503);
      try {
        return json(await Promise.resolve().then(() => handler.call(c.control)));
      } catch {
        // Never the error: it could carry the handlers' text.
        logger.warn("control cliq handlers failed");
        return text("cliq handlers failed", 500);
      }
    });
  }

  const channel = {
    "/control/channels": ["GET", "channels"],
    "/control/telegram/candidates": ["GET", "telegramCandidates"],
    "/control/telegram/test": ["POST", "telegramTest"],
  } as const;
  for (const [path, [method, key]] of Object.entries(channel)) {
    routes.route([method], path, async (c) => {
      if (c.method !== method) return text("method not allowed", 405);
      const handler = c.control[key];
      if (!handler) return text("channels unavailable", 503);
      try {
        return json(await Promise.resolve().then(() => handler.call(c.control)));
      } catch (error) {
        logger.warn("control channels failed", { error: errorText(error) });
        return text("channels failed", 500);
      }
    });
  }
}
