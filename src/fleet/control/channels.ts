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
  /**
   * Room in Cliq, guided: `GET /control/cliq/mirror` (steps, copies, links, Ponds: the handler code holds the signing
   * secret), `POST .../check`, `POST .../bind` and `POST .../unbind` with `{ pondId }` (cliq/mirror-setup.ts).
   */
  cliqMirror?(): unknown;
  cliqMirrorCheck?(): unknown;
  /** `squeakd cliq probe`: `POST /control/cliq/probe` starts the live check, `GET /control/cliq/probe/view` reads its report so far (cliq/probe.ts). */
  cliqProbe?(): unknown;
  cliqProbeView?(): unknown;
  cliqMirrorBind?(request: unknown): unknown;
  cliqMirrorUnbind?(request: unknown): unknown;
  /**
   * Settings, Account, "Linked accounts": `GET /control/cliq/links` (the Cliq users linked to the signed-in account, how
   * each was verified, the history) and `POST /control/cliq/links/unlink` with `{ id }` (cliq/linked-accounts.ts).
   */
  cliqLinks?(): unknown;
  cliqUnlink?(request: unknown): unknown;
  /**
   * The Cliq setup wizard: `GET /control/cliq/wizard` (one view: step, pieces with their code, who said hi, Ponds) and
   * POST actions under `/control/cliq/wizard/`: start, host, bot, bot-settings, token, connection, owner, pond/link, pond/unlink,
   * ponds/skip (a no-op kept for old clients), disconnect, check. Each
   * answers the new view. The view holds the signing secret (token-gated, no CORS, never logged).
   */
  cliqWizard?(): unknown;
  cliqWizardStart?(): unknown;
  cliqWizardHost?(request: unknown): unknown;
  cliqWizardBot?(request: unknown): unknown;
  cliqWizardBotSettings?(request: unknown): unknown;
  cliqWizardConnection?(request: unknown): unknown;
  cliqWizardToken?(request: unknown): unknown;
  cliqWizardOwner?(request: unknown): unknown;
  cliqWizardPondLink?(request: unknown): unknown;
  cliqWizardPondUnlink?(request: unknown): unknown;
  cliqWizardDisconnect?(): unknown;
  cliqWizardPondsSkip?(): unknown;
  cliqWizardCheck?(): unknown;
  /**
   * The Pond rail's Cliq popout: `GET /control/cliq/pond?pondId=` (one view) and POST `/control/cliq/pond/link`,
   * `/pause` (`{ pondId, paused }`) and `/unlink` (`{ pondId }`), each answering the new view (cliq/pond-view.ts).
   */
  cliqPond?(request: unknown): unknown;
  cliqPondLink?(request: unknown): unknown;
  cliqPondPause?(request: unknown): unknown;
  cliqPondUnlink?(request: unknown): unknown;
  /** `/repair` (`{ pondId }`): adds the bot to the linked channel and turns threads on. */
  cliqPondRepair?(request: unknown): unknown;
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

  const mirror = {
    "/control/cliq/mirror": ["GET", "cliqMirror", false],
    "/control/cliq/mirror/check": ["POST", "cliqMirrorCheck", false],
    "/control/cliq/probe": ["POST", "cliqProbe", false],
    "/control/cliq/probe/view": ["GET", "cliqProbeView", false],
    "/control/cliq/mirror/bind": ["POST", "cliqMirrorBind", true],
    "/control/cliq/mirror/unbind": ["POST", "cliqMirrorUnbind", true],
    "/control/cliq/links": ["GET", "cliqLinks", false],
    "/control/cliq/links/unlink": ["POST", "cliqUnlink", true],
    "/control/cliq/wizard": ["GET", "cliqWizard", false],
    "/control/cliq/wizard/start": ["POST", "cliqWizardStart", false],
    "/control/cliq/wizard/host": ["POST", "cliqWizardHost", true],
    "/control/cliq/wizard/bot": ["POST", "cliqWizardBot", true],
    "/control/cliq/wizard/bot-settings": ["POST", "cliqWizardBotSettings", true],
    "/control/cliq/wizard/connection": ["POST", "cliqWizardConnection", true],
    "/control/cliq/wizard/token": ["POST", "cliqWizardToken", true],
    "/control/cliq/wizard/owner": ["POST", "cliqWizardOwner", true],
    "/control/cliq/wizard/pond/link": ["POST", "cliqWizardPondLink", true],
    "/control/cliq/wizard/pond/unlink": ["POST", "cliqWizardPondUnlink", true],
    "/control/cliq/wizard/disconnect": ["POST", "cliqWizardDisconnect", false],
    "/control/cliq/wizard/ponds/skip": ["POST", "cliqWizardPondsSkip", false],
    "/control/cliq/wizard/check": ["POST", "cliqWizardCheck", false],
    "/control/cliq/pond": ["GET", "cliqPond", false],
    "/control/cliq/pond/link": ["POST", "cliqPondLink", true],
    "/control/cliq/pond/pause": ["POST", "cliqPondPause", true],
    "/control/cliq/pond/unlink": ["POST", "cliqPondUnlink", true],
    "/control/cliq/pond/repair": ["POST", "cliqPondRepair", true],
  } as const;
  for (const [path, [method, key, withBody]] of Object.entries(mirror)) {
    routes.route([method], path, async (c) => {
      if (c.method !== method) return text("method not allowed", 405);
      const handler = c.control[key] as ((request?: unknown) => unknown) | undefined;
      if (!handler) return text("cliq setup unavailable", 503);
      let request: unknown;
      // The one GET that takes an argument: the Pond, in the query.
      if (path === "/control/cliq/pond") request = { pondId: c.query.get("pondId") ?? "" };
      if (withBody) {
        const read = await c.body("lenient");
        if (!read.ok) return read.reply;
        request = read.value;
      }
      try {
        return json(await Promise.resolve().then(() => handler.call(c.control, request)));
      } catch {
        // Never the error: the answer could carry handler text.
        logger.warn("control cliq mirror failed");
        return text("cliq mirror failed", 500);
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
