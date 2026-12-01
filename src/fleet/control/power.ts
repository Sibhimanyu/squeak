// The HookIngress power control routes (`/control/power*`, `/control/heat/fan-rule`, `/control/keep-awake*`), moved out
// of its ladder unchanged. It owns parsing and error sentences only; the energy mode, fan and awake behaviour live
// behind `IngressControl`. It must never read the control for anything a route does not ask.
import { json, text } from "../../shared/router.js";
import { logger } from "../../utils/logger.js";
import type { ControlRoutes } from "./http-adapter.js";

export function registerPowerRoutes(routes: ControlRoutes): void {
  // The rule routes answer any method (the ladder never checked one).
  routes.route(["GET"], "/control/power/rule", (c) => {
    const rule = c.control.powerRule?.() ?? null;
    return rule ? json(rule) : text("power rule unavailable", 503);
  });

  routes.route(["POST"], "/control/power", async (c) => {
    const control = c.control;
    if (c.method !== "POST" || !control.power) {
      return text(control.power ? "method not allowed" : "power unavailable", control.power ? 405 : 503);
    }
    const read = await c.body("lenient");
    if (!read.ok) return read.reply;
    const parsed = read.value;
    const choice = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>).choice : undefined;
    try {
      const outcome = await control.power(choice);
      return outcome.ok ? json({ ok: true }) : json({ error: outcome.reason }, 400);
    } catch (error) {
      logger.warn("control power failed", { error: error instanceof Error ? error.message : String(error) });
      return text("power change failed", 500);
    }
  });

  routes.route(["GET"], "/control/heat/fan-rule", (c) => {
    const rule = c.control.fanRule?.() ?? null;
    return rule ? json(rule) : text("fan rule unavailable", 503);
  });

  routes.route(["GET"], "/control/keep-awake/lid-rule", (c) => {
    const rule = c.control.lidRule?.() ?? null;
    return rule ? json(rule) : text("lid rule unavailable", 503);
  });

  routes.route(["POST"], "/control/keep-awake", async (c) => {
    const control = c.control;
    if (c.method !== "POST") return text("method not allowed", 405);
    if (!control.awake) return text("keep awake unavailable", 503);
    const read = await c.body("lenient");
    if (!read.ok) return read.reply;
    try {
      const outcome = await Promise.resolve(control.awake(read.value));
      return outcome.ok
        ? json({ keepAwake: outcome.state !== null, awake: outcome.state })
        : json({ error: outcome.reason }, 400);
    } catch (error) {
      logger.warn("control keep-awake failed", { error: error instanceof Error ? error.message : String(error) });
      return text("keep awake failed", 500);
    }
  });
}
