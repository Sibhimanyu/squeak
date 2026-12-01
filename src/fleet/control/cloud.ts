// The HookIngress cloud control routes (`/control/cloud` and up to two lower-case segments below it, docs/cloud-layer.md),
// moved out of its ladder unchanged. It hands the method, the path after `/control/cloud` and the parsed body to the
// cloud and answers its status and JSON; it must never read the body of a GET or say anything about why a call failed.
import { json, text } from "../../shared/router.js";
import type { ControlCall, ControlReply, ControlRoutes } from "./http-adapter.js";

export interface CloudDeps {
  /**
   * `/control/cloud/...` (docs/cloud-layer.md): `route` is the path after `/control/cloud` ("" for the root),
   * `body` the parsed JSON (null for a GET). Answers with a status and a JSON body; errors are fixed sentences.
   */
  cloud?: {
    handle(method: string, route: string, body: unknown): Promise<{ status: number; body: unknown }>;
  };
}

const PREFIX = "/control/cloud";
const SEGMENT = { first: /^[a-z-]+$/, second: /^[a-z-]+$/ };

export function registerCloudRoutes(routes: ControlRoutes<CloudDeps>): void {
  const handler = async (c: ControlCall<CloudDeps>): Promise<ControlReply | undefined> => {
    const { method } = c;
    if (method !== "GET" && method !== "POST") return text("method not allowed", 405);
    const cloud = c.control.cloud;
    if (!cloud) return text("cloud unavailable", 503);
    let parsed: unknown = null;
    if (method === "POST") {
      const read = await c.body("lenient");
      if (!read.ok) return read.reply;
      parsed = read.value;
    }
    try {
      const answer = await cloud.handle(method, c.pathname.slice(PREFIX.length), parsed);
      return json(answer.body, answer.status);
    } catch {
      return json({ error: "The cloud request failed." }, 500);
    }
  };
  routes.route(["GET", "POST"], PREFIX, handler);
  routes.route(["GET", "POST"], `${PREFIX}/:first`, handler, { first: SEGMENT.first });
  routes.route(["GET", "POST"], `${PREFIX}/:first/:second`, handler, SEGMENT);
}
