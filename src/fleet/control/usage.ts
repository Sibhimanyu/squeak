// The HookIngress Claude-usage control route (`POST /control/usage/claude-refresh`), moved out of its ladder unchanged.
// It takes no body and makes no model call; it must never run except when the owner presses Refresh.
import { json, text } from "../../shared/router.js";
import { logger } from "../../utils/logger.js";
import { errorText, type ControlRoutes } from "./http-adapter.js";

export interface UsageDeps {
  /**
   * Take one fresh Claude limits reading. Fetches usage from Claude's usage
   * endpoint (no model call), and is only ever reached by the owner pressing Refresh.
   */
  refreshClaudeUsage?(): Promise<unknown>;
}

export function registerUsageRoutes(routes: ControlRoutes<UsageDeps>): void {
  routes.route(["POST"], "/control/usage/claude-refresh", async (c) => {
    if (c.method !== "POST") return text("method not allowed", 405);
    if (!c.control.refreshClaudeUsage) return text("usage refresh unavailable", 503);
    try {
      return json(await c.control.refreshClaudeUsage());
    } catch (error) {
      logger.warn("control usage refresh failed", { error: errorText(error) });
      return text("refresh failed", 500);
    }
  });
}
