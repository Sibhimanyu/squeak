// The HookIngress read-only flags route (`GET /control/flags`), moved out of its ladder unchanged. It lists; it must never
// change a flag or take a body.
import { json, text } from "../../shared/router.js";
import type { ControlRoutes } from "./http-adapter.js";

export interface FlagsDeps {
  /** `GET /control/flags`: every feature flag as `{ flags: [{ name, env, value, source, ... }] }` (squeak/flags.ts). Read-only. */
  flags?(): unknown;
}

export function registerFlagsRoutes(routes: ControlRoutes<FlagsDeps>): void {
  routes.route(["GET"], "/control/flags", (c) => {
    if (c.method !== "GET" || !c.control.flags) {
      return c.control.flags ? text("method not allowed", 405) : text("flags unavailable", 503);
    }
    return json({ flags: c.control.flags() });
  });
}
