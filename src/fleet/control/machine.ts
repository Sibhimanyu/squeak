// The HookIngress control routes for this Mac's own helpers: hotspot failover (`POST /control/hotspot`) and what Squeak
// Hands holds (`GET /control/hands/grants`), moved out of its ladder unchanged. It must never log or echo a request or an
// error from the hotspot route: the body holds a password.
import { json, text } from "../../shared/router.js";
import { logger } from "../../utils/logger.js";
import type { ControlRoutes } from "./http-adapter.js";

export interface MachineDeps {
  /**
   * Hotspot failover (machine/hotspot.ts, `readHotspotRequest` shapes): set it up
   * (name and password go to hotspot.json and the Keychain), switch now or
   * back, or clear it. Answers its state, never the password.
   */
  hotspot?(request: unknown): Promise<{ ok: true; state: unknown } | { ok: false; reason: string }>;
  /**
   * `GET /control/hands/grants`: what Squeak Hands holds (fleet/hands-grants.ts), cached 2 s. An old Hands
   * answers `{ outdated: true }`.
   */
  handsGrants?(): Promise<unknown>;
}

export function registerMachineRoutes(routes: ControlRoutes<MachineDeps>): void {
  routes.route(["POST"], "/control/hotspot", async (c) => {
    if (c.method !== "POST") return text("method not allowed", 405);
    if (!c.control.hotspot) return text("hotspot unavailable", 503);
    const read = await c.body("lenient");
    if (!read.ok) return read.reply;
    try {
      const outcome = await c.control.hotspot(read.value);
      return outcome.ok ? json({ hotspot: outcome.state }) : json({ error: outcome.reason }, 400);
    } catch {
      // Nothing from the request or the error: the body holds a password.
      logger.warn("control hotspot failed");
      return text("hotspot failed", 500);
    }
  });

  routes.route(["GET"], "/control/hands/grants", async (c) => {
    if (c.method !== "GET") return text("method not allowed", 405);
    if (!c.control.handsGrants) return text("hands grants unavailable", 503);
    try {
      return json(await c.control.handsGrants());
    } catch {
      return text("grants failed", 500);
    }
  });
}
