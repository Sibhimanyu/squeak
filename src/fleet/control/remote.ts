// The HookIngress phone-channel and account control routes (`/control/remote/*`: sign-in link, account settings and
// photo, device approval), moved out of its ladder unchanged. It owns parsing, body caps and error sentences only; the
// channel itself is behind `RemoteDeps.remote`. It must never log a sign-in ticket or token, or read more of the control.
import { json, text } from "../../shared/router.js";
import { logger } from "../../utils/logger.js";
import { errorText, type ControlCall, type ControlReply, type ControlRoutes } from "./http-adapter.js";

export interface RemoteDeps {
  /**
   * The phone channel: status, approve, reject, revoke, reset; `GET /control/remote/account` answers
   * `{ linked, email?, askOwnDevices? }`, `POST /control/remote/account/settings` `{ askOwnDevices: boolean }` or `{ keepHistoryInCloud: boolean }` (strict, one key; action `account-settings`) and `POST /control/remote/account/unlink` `{ ok: true }` or `{ ok: false, reason }`
   * (actions `account`, `account-unlink`); `GET /control/remote/account/avatar[?refresh=1]` is the linked owner's photo (JPEG, or 404); `GET` also carries `signInUrl` on Catalyst. `POST /control/remote/account/link`
   * `{ ticket }` (at most 512 characters) links this Mac, `{ token }` signs it in to the hosted cloud, `{ ticket, token }` does both in one call (token at most 1024): `{ ok: true, email }` or `{ ok: false, reason }` (action `account-link`).
   */
  remote?(action: string, deviceId: string | null, body?: unknown): Promise<unknown>;
}

const DEVICE = /^[A-Za-z0-9_-]{1,64}$/;
const DEVICE_VERBS = ["status", "approve", "reject", "revoke", "reset"] as const;

function unavailable(remote: unknown): ControlReply {
  return text(remote ? "method not allowed" : "remote unavailable", remote ? 405 : 503);
}

/** Calls the channel and answers its value as JSON, or a fixed 500; `log` says whether the failure is logged. */
async function answer(
  c: ControlCall<RemoteDeps>,
  action: string,
  device: string | null,
  body: unknown,
  log: boolean,
): Promise<ControlReply> {
  try {
    return json(await c.control.remote!(action, device, body));
  } catch (error) {
    if (log) logger.warn("control remote failed", { error: errorText(error) });
    return text("remote failed", 500);
  }
}

export function registerRemoteRoutes(routes: ControlRoutes<RemoteDeps>): void {
  routes.route(["POST"], "/control/remote/account/link", async (c) => {
    const remote = c.control.remote;
    if (c.method !== "POST" || !remote) return unavailable(remote);
    const read = await c.body({ raw: 2560 });
    if (!read.ok) return read.reply;
    let parsed: unknown;
    try {
      parsed = JSON.parse(read.value as string);
    } catch {
      return json({ ok: false, reason: "That sign-in could not be read. Sign in again." });
    }
    return answer(c, "account-link", null, parsed, true);
  });

  routes.route(["POST"], "/control/remote/account/settings", async (c) => {
    const remote = c.control.remote;
    if (c.method !== "POST" || !remote) return unavailable(remote);
    const read = await c.body({ raw: 512 });
    if (!read.ok) return read.reply;
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(read.value as string);
    } catch {
      // setAccountSettings refuses a non-object.
    }
    return answer(c, "account-settings", null, parsed, false);
  });

  routes.route(["GET"], "/control/remote/account/avatar", async (c): Promise<ControlReply> => {
    const remote = c.control.remote;
    if (c.method !== "GET" || !remote) return unavailable(remote);
    const refresh = c.query.get("refresh") === "1";
    try {
      const value = await remote.call(c.control, "account-avatar", refresh ? "refresh" : null);
      const bytes = (value as { avatar?: unknown } | null)?.avatar;
      if (!Buffer.isBuffer(bytes)) return text("no photo", 404);
      return {
        status: 200,
        kind: "raw",
        headers: {
          "content-type": "image/jpeg",
          "content-length": String(bytes.length),
          "x-content-type-options": "nosniff",
          "cache-control": "private, no-store",
        },
        body: bytes,
      };
    } catch (error) {
      logger.warn("control remote failed", { error: errorText(error) });
      return text("remote failed", 500);
    }
  });

  // `GET /control/remote/account` reads it; `POST .../unlink` ends it.
  const account = (c: ControlCall<RemoteDeps>): Promise<ControlReply> | ControlReply => {
    const unlink = c.pathname.endsWith("/unlink");
    const remote = c.control.remote;
    if (c.method !== (unlink ? "POST" : "GET") || !remote) return unavailable(remote);
    return answer(c, unlink ? "account-unlink" : "account", null, undefined, true);
  };
  routes.route(["GET"], "/control/remote/account", account);
  routes.route(["POST"], "/control/remote/account/unlink", account);

  // `status` is a GET, the rest are POSTs; each takes an optional device id (1 to 64 safe characters).
  for (const verb of DEVICE_VERBS) {
    const method = verb === "status" ? "GET" : "POST";
    const device = (c: ControlCall<RemoteDeps>): Promise<ControlReply> | ControlReply => {
      const remote = c.control.remote;
      if (c.method !== method || !remote) return unavailable(remote);
      return answer(c, verb, c.params.device ?? null, undefined, true);
    };
    routes.route([method], `/control/remote/${verb}`, device);
    routes.route([method], `/control/remote/${verb}/:device`, device, { device: DEVICE });
  }
}
