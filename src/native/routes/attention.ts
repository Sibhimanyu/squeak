// Attention's screen report (work-state design 4): the Mac says which scopes are on screen, how far it has read and
// whether it is at the bottom; the daemon decides everything else. Token-gated, no CORS header (like every control route).
//
// The connection id is the client's own, chosen once per app launch and sent as the `x-squeak-conn` header (the Room
// stream carries the same id in its own header or `conn` query). The one shared daemon token cannot tell two Macs apart,
// and a body field would let a report outlive its stream; tying the id to the stream is what clears the screen state
// when that connection closes (server.ts holds `attention.connect(conn)` for as long as the stream is open).
import { HttpError, json } from "../../shared/router.js";
import type { Attention, Scope } from "../attention.js";
import type { NativeRoutes } from "./http-adapter.js";

export const CONN_HEADER = "x-squeak-conn";
const SCOPE = /^(pond|thread|chat):.+$/;

export function registerAttentionRoutes(routes: NativeRoutes, d: { attention: Attention }): void {
  routes.route("PUT", "/native/attention/screen", async (c) => {
    const raw = c.req.headers[CONN_HEADER];
    const conn = typeof raw === "string" ? raw.trim() : "";
    if (!conn || conn.length > 100) throw new HttpError(400, `${CONN_HEADER} is required`);
    const b = await c.body();
    if (Object.keys(b).some((k) => k !== "shown")) throw new HttpError(400, "unknown key");
    if (!Array.isArray(b.shown) || b.shown.length > 200) throw new HttpError(400, "shown must be a list");
    const shown: { scope: Scope; through: number; atBottom: boolean }[] = [];
    for (const item of b.shown as unknown[]) {
      const o = item as Record<string, unknown> | null;
      if (!o || typeof o !== "object") throw new HttpError(400, "bad shown entry");
      if (Object.keys(o).some((k) => k !== "scope" && k !== "through" && k !== "atBottom"))
        throw new HttpError(400, "unknown key");
      if (typeof o.scope !== "string" || !SCOPE.test(o.scope)) throw new HttpError(400, "bad scope");
      if (typeof o.through !== "number" || !Number.isSafeInteger(o.through) || o.through < 0)
        throw new HttpError(400, "through must be a whole number");
      if (typeof o.atBottom !== "boolean") throw new HttpError(400, "atBottom must be true or false");
      shown.push({ scope: o.scope as Scope, through: o.through, atBottom: o.atBottom });
    }
    d.attention.apply({ t: "screen", conn, shown });
    return json({ views: d.attention.read(shown.map((s) => s.scope)) });
  });
  // "Mark as unread": the daemon moves readUpTo back before the newest counted item and answers the view.
  routes.route("POST", "/native/attention/unread", async (c) => {
    const b = await c.body();
    if (Object.keys(b).some((k) => k !== "scope")) throw new HttpError(400, "unknown key");
    if (typeof b.scope !== "string" || !SCOPE.test(b.scope)) throw new HttpError(400, "bad scope");
    const scope = b.scope as Scope;
    return json({ views: { [scope]: d.attention.markUnread(scope) } });
  });
}
