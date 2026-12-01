// The HookIngress settings control routes (`/control/claude-accounts`, `/control/notify`, `/control/send-default`,
// `/control/presets`), moved out of its ladder unchanged: a GET reads, a POST applies one strict change and answers the
// new state or a 400 `{ error }` with the implementation's fixed sentence. It must never validate a change itself.
import { json, text } from "../../shared/router.js";
import { logger } from "../../utils/logger.js";
import type { ControlCall, ControlRoutes } from "./http-adapter.js";

/** A settings document: read it, or apply one change and get the document back. */
interface Setting {
  read(): unknown;
  apply(request: unknown): { ok: true; state: unknown } | { ok: false; reason: string };
}

export interface SettingsDeps {
  /**
   * What Telegram and Cliq may push (fleet/notify-settings.ts): `GET /control/notify` answers
   * `{ telegram, cliq, channels: { telegram, cliq } }`; `POST` takes `{ channel, change }` (one key, strict)
   * and answers the same. Token-gated, no CORS header.
   */
  notify?: Setting;
  /**
   * What a message to a working chat does when it names no mode (fleet/send-default.ts): `GET
   * /control/send-default` answers `{ mode: "queue" | "steer" }`; `POST` takes `{ mode }` and answers the same,
   * or 400 `{ error }`. Token-gated, no CORS header.
   */
  sendDefault?: Setting;
  /**
   * New chat presets (fleet/chat-presets.ts): `GET /control/presets` answers `{ names, setups }`; `POST` takes one change,
   * `{ agent, preset, change: { setup } | { reset: true } }` or `{ preset, change: { name } }` (strict) and answers the
   * same document. Token-gated, no CORS header.
   */
  presets?: Setting;
  /**
   * The saved Claude accounts (fleet/claude-accounts.ts): `GET /control/claude-accounts` answers
   * `{ available, current, accounts: [{ name, email, plan }] }`; `POST` takes `{ use: name }` and answers
   * `{ current, state }`, or 400 `{ error }` with a fixed sentence. Token-gated, no CORS header.
   */
  claudeAccounts?: {
    read(): unknown;
    apply(
      request: unknown,
    ): Promise<{ ok: true; current: string | null; state: unknown } | { ok: false; reason: string }>;
  };
}

type SettingKey = "notify" | "sendDefault" | "presets";

export function registerSettingsRoutes(routes: ControlRoutes<SettingsDeps>): void {
  routes.route(["GET", "POST"], "/control/claude-accounts", async (c) => {
    const accounts = c.control.claudeAccounts;
    if (c.method !== "GET" && c.method !== "POST") return text("method not allowed", 405);
    if (!accounts) return text("claude accounts unavailable", 503);
    if (c.method === "GET") return json(accounts.read());
    const read = await c.body("lenient");
    if (!read.ok) return read.reply;
    try {
      const outcome = await accounts.apply(read.value);
      return outcome.ok
        ? json({ current: outcome.current, state: outcome.state })
        : json({ error: outcome.reason }, 400);
    } catch {
      logger.warn("control claude-accounts failed");
      return text("switch failed", 500);
    }
  });

  const setting = (key: SettingKey, unavailable: string) => async (c: ControlCall<SettingsDeps>) => {
    const store = c.control[key];
    if (c.method !== "GET" && c.method !== "POST") return text("method not allowed", 405);
    if (!store) return text(unavailable, 503);
    if (c.method === "GET") return json(store.read());
    const read = await c.body("lenient");
    if (!read.ok) return read.reply;
    const outcome = store.apply(read.value);
    return outcome.ok ? json(outcome.state) : json({ error: outcome.reason }, 400);
  };
  routes.route(["GET", "POST"], "/control/notify", setting("notify", "notification settings unavailable"));
  routes.route(["GET", "POST"], "/control/send-default", setting("sendDefault", "send setting unavailable"));
  routes.route(["GET", "POST"], "/control/presets", setting("presets", "presets unavailable"));
}
