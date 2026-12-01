// The HookIngress agent-hooks control routes (`/control/hooks`, `/install`, `/uninstall`), moved out of its ladder
// unchanged. It owns method order, parsing and fixed sentences; what installing does is behind `HooksDeps`. It must never
// answer a path, token or file content, and answers 404 while the add-ons that own hooks are off.
import { json, text } from "../../shared/router.js";
import { logger } from "../../utils/logger.js";
import type { ControlCall, ControlReply, ControlRoutes } from "./http-adapter.js";

export interface HooksDeps {
  /**
   * Agent hooks from the Mac app (fleet/hooks-setup.ts): `GET /control/hooks` answers
   * `{ state: "installed"|"partial"|"missing"|"error", claude: { settingsFound, hooksInstalled, missing: string[],
   * askFormat }, codex: { agentsFound, askFormat }, message, steps: string[] }`; `POST /control/hooks/install` and
   * `/uninstall` (body `{}`) answer `{ ok, status }` (200) or `{ ok: false, reason, status }` (409). Install is
   * idempotent and repairs a partial one. Token-gated, no CORS header, 503 when not wired, 405 wrong method,
   * 400 bad JSON; fixed sentences and event names only, never a path, token or file content.
   */
  hooks?: {
    /** False while neither external add-on (Claude Code, Codex) is enabled: every hooks route answers 404. */
    enabled?(): boolean;
    status(): unknown;
    install(): Promise<{ ok: boolean; reason?: string; status: unknown }>;
    uninstall(): Promise<{ ok: boolean; reason?: string; status: unknown }>;
  };
}

export function registerHooksRoutes(routes: ControlRoutes<HooksDeps>): void {
  const handler = async (c: ControlCall<HooksDeps>): Promise<ControlReply | undefined> => {
    const verb = c.pathname === "/control/hooks" ? null : c.pathname.slice("/control/hooks/".length);
    if (c.method !== (verb ? "POST" : "GET")) return text("method not allowed", 405);
    const hooks = c.control.hooks;
    if (!hooks) return text("hooks setup unavailable", 503);
    if (hooks.enabled && !hooks.enabled()) {
      return text("hooks are part of the Claude Code (external) and Codex (external) add-ons, which are off", 404);
    }
    if (!verb) {
      try {
        return json(hooks.status());
      } catch {
        logger.warn("control hooks status failed");
        return text("hooks status failed", 500);
      }
    }
    const read = await c.body("object");
    if (!read.ok) return read.reply;
    try {
      const outcome = await (verb === "install" ? hooks.install() : hooks.uninstall());
      return json(outcome, outcome.ok ? 200 : 409);
    } catch {
      logger.warn("control hooks setup failed");
      return text("hooks setup failed", 500);
    }
  };
  routes.route(["GET"], "/control/hooks", handler);
  routes.route(["POST"], "/control/hooks/install", handler);
  routes.route(["POST"], "/control/hooks/uninstall", handler);
}
