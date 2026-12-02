// The linked web account: its state, cached photo, settings, link/unlink and the device requests browsers send.
// Bodies are the bridge's own methods moved verbatim (`this` is the bridge, typed as `WebAccountHost`). Must not
// touch pairing of QR devices (that stays in remote-bridge.ts).
import fs from "node:fs";
import path from "node:path";
import { logger } from "../utils/logger.js";
import {
  AccountTicketError,
  DEVREQ_MAX_AGE_MS,
  isAvatarJpeg,
  readDeviceRequest,
  type AccountRelay,
} from "../cloud/account.js";
import { sealToMember } from "../flotilla/crypto.js";
import { pairingCode } from "./remote-crypto.js";
import { type RemoteConfig, type PendingPairing } from "./remote-types.js";
import type { RemoteBridge } from "./remote-bridge.js";
import type { PublishHost } from "./publish.js";
import type { HistoryCloudHost } from "./history-cloud-bridge.js";
import type { WatchersHost } from "./watchers.js";

/** How often the linked owner's photo is looked up again. */
const AVATAR_REFRESH_MS = 10 * 60_000;

/** What the moved code reads of the bridge: each member below is the bridge's own (not a copy). */
export type WebAccountHost = PublishHost &
  HistoryCloudHost &
  WatchersHost &
  Pick<
    RemoteBridge,
    | "accountRelay"
    | "autoAddOwnDevice"
    | "avatarAt"
    | "avatarFile"
    | "avatarTimer"
    | "channel"
    | "config"
    | "createChannel"
    | "deps"
    | "historyCloudAvailable"
    | "historyCloudOn"
    | "linkTicket"
    | "macName"
    | "now"
    | "nudgePublish"
    | "pairingPayload"
    | "pending"
    | "purgeHistoryCloud"
    | "refreshAvatar"
    | "removeAvatar"
    | "save"
    | "schedule"
    | "stopWatches"
  >;

/** The relay's account client, only for a channel that lives on Catalyst. */
export function accountRelay(this: WebAccountHost): AccountRelay | null {
  if (this.deps.location?.()?.provider !== "catalyst") return null;
  return this.deps.accountRelay?.() ?? null;
}

/** The linked account, for the Mac app's `GET /control/remote/account`. */
export function accountState(this: WebAccountHost): {
  linked: boolean;
  email?: string;
  askOwnDevices?: boolean;
  keepHistoryInCloud?: boolean;
  signInUrl?: string;
  avatarAt?: number;
} {
  const account = this.config?.account;
  const location = this.deps.location?.() ?? null;
  // The page a native app sends the browser to (the web app): the Catalyst app's own /app/index.html.
  const signInUrl =
    location?.provider === "catalyst" ? { signInUrl: `${new URL(location.relayUrl).origin}/app/index.html` } : {};
  const avatarAt = account ? this.avatarAt() : null;
  return account
    ? {
        linked: true,
        email: account.email,
        askOwnDevices: account.askOwnDevices === true,
        ...(this.historyCloudAvailable() ? { keepHistoryInCloud: this.historyCloudOn() } : {}),
        ...signInUrl,
        ...(avatarAt ? { avatarAt } : {}),
      }
    : { linked: false, ...signInUrl };
}

export function avatarFile(this: WebAccountHost): string {
  return path.join(path.dirname(this.deps.configPath), "account-avatar.jpg");
}

/** When the cached photo last changed (ms), or null when there is none. */
export function avatarAt(this: WebAccountHost): number | null {
  try {
    return Math.floor(fs.statSync(this.avatarFile()).mtimeMs);
  } catch {
    return null;
  }
}

export function removeAvatar(this: WebAccountHost): void {
  try {
    fs.rmSync(this.avatarFile(), { force: true });
  } catch {
    // Nothing to remove.
  }
}

export function startAvatarRefresh(this: WebAccountHost): void {
  if (this.avatarTimer) clearInterval(this.avatarTimer);
  void this.refreshAvatar();
  this.avatarTimer = setInterval(() => void this.refreshAvatar(), AVATAR_REFRESH_MS);
  this.avatarTimer.unref?.();
}

/**
 * Fetch the linked user's photo and keep it: replaced only when the bytes changed (so its mtime is "changed at"),
 * deleted when the relay has none or no account is linked, kept as it is when the relay cannot be reached.
 */
export async function refreshAvatar(this: WebAccountHost): Promise<void> {
  const account = this.config?.account;
  const relay = account ? this.accountRelay() : null;
  if (!account) {
    this.removeAvatar();
    return;
  }
  if (!relay) return;
  try {
    const bytes = await relay.fetchAvatar(account.userId);
    if (this.config?.account?.userId !== account.userId) return; // unlinked or replaced while the request ran
    if (!bytes) {
      this.removeAvatar();
      return;
    }
    const file = this.avatarFile();
    try {
      if (fs.readFileSync(file).equals(bytes)) return;
    } catch {
      // No cached copy yet.
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, bytes, { mode: 0o600 });
    fs.renameSync(tmp, file);
    this.nudgePublish(0);
  } catch {
    logger.info("account avatar not refreshed");
  }
}

/** `GET /control/remote/account/avatar`: the cached photo (re-fetched first when asked), or null. */
export async function accountAvatar(this: WebAccountHost, refresh: boolean): Promise<Buffer | null> {
  if (!this.config?.account) return null;
  if (refresh) await this.refreshAvatar();
  try {
    const bytes = fs.readFileSync(this.avatarFile());
    return isAvatarJpeg(bytes) ? bytes : null;
  } catch {
    return null;
  }
}

/**
 * `POST /control/remote/account/settings` `{ askOwnDevices }` or `{ keepHistoryInCloud }`, strict: exactly one key, a
 * boolean. Turning the cloud copy off deletes it.
 */
export function setAccountSettings(this: WebAccountHost, body: unknown): { ok: boolean; reason?: string } {
  const keys = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body) : [];
  if (keys.length === 1 && keys[0] === "keepHistoryInCloud") {
    const on = (body as { keepHistoryInCloud?: unknown }).keepHistoryInCloud;
    const account = this.config?.account;
    if (typeof on !== "boolean") return { ok: false, reason: "Not a setting this Mac understands." };
    if (!account) return { ok: false, reason: "No account is linked." };
    if (!this.historyCloudAvailable()) return { ok: false, reason: "Squeak's cloud isn't connected on this Mac." };
    if (on) delete account.keepHistoryInCloud;
    else account.keepHistoryInCloud = false;
    this.save();
    if (!on) void this.purgeHistoryCloud();
    else this.nudgePublish(0);
    return { ok: true };
  }
  const value = (body as { askOwnDevices?: unknown } | null)?.askOwnDevices;
  if (keys.length !== 1 || keys[0] !== "askOwnDevices" || typeof value !== "boolean")
    return { ok: false, reason: "Not a setting this Mac understands." };
  const account = this.config?.account;
  if (!account) return { ok: false, reason: "No account is linked." };
  if (value) account.askOwnDevices = true;
  else delete account.askOwnDevices;
  this.save();
  void this.accountRelay()
    ?.setAsk?.(value)
    .catch(() => undefined);
  return { ok: true };
}

/** Unlink (the Mac app's route and the `accountUnlink` command). The relay first: the link is only cleared if it let go. */
export async function unlinkAccount(this: WebAccountHost): Promise<{ ok: true } | { ok: false; reason: string }> {
  const config = this.config;
  if (!config?.account) return { ok: true };
  const relay = this.accountRelay();
  if (!relay) return { ok: false, reason: "This Mac's channel is not on Catalyst, so there is no account to unlink." };
  try {
    await relay.unlink(config.channelId);
  } catch {
    return { ok: false, reason: "The relay did not answer. Try again in a moment." };
  }
  await this.purgeHistoryCloud();
  delete config.historyCloudToken;
  delete config.account; // takes askOwnDevices with it
  this.removeAvatar();
  this.save();
  for (const [id, request] of this.pending) if (request.via === "account") this.pending.delete(id);
  this.nudgePublish(0);
  return { ok: true };
}

/**
 * The one place a ticket links this Mac (the `accountLink` command and the Mac app's `POST /control/remote/account/link`):
 * the relay confirms it, a different account replaces the old one, the link is saved and published.
 */
export async function linkTicket(
  this: WebAccountHost,
  config: RemoteConfig,
  relay: AccountRelay,
  ticket: string,
): Promise<{ ok: true; email: string } | { ok: false; reason: string; log: string }> {
  let linked: { userId: string; email: string };
  try {
    linked = await relay.link(ticket, config.channelId, this.macName());
  } catch (error) {
    if (error instanceof AccountTicketError)
      return { ok: false, reason: "That sign-in expired. Sign in again.", log: "ticket refused" };
    return { ok: false, reason: "The relay did not answer. Try again in a moment.", log: "relay failed" };
  }
  // Linking a different account replaces the old one: its pending requests are no longer anybody's to approve.
  if (config.account && config.account.userId !== linked.userId) {
    for (const [pid, request] of this.pending) if (request.via === "account") this.pending.delete(pid);
  }
  config.account = { userId: linked.userId, email: linked.email, linkedAt: new Date(this.now()).toISOString() };
  this.save();
  this.removeAvatar(); // another account's photo must not outlive its link
  void this.refreshAvatar();
  this.stopWatches();
  this.nudgePublish(0);
  this.schedule(0);
  return { ok: true, email: linked.email };
}

/**
 * The Mac app's sign-in: `POST /control/remote/account/link` `{ ticket }`. Makes the channel first if this Mac has none
 * (Catalyst only: on Firebase or with no cloud there is no account to link).
 */
export async function linkAccountFromTicket(
  this: WebAccountHost,
  ticket: unknown,
): Promise<{ ok: true; email: string } | { ok: false; reason: string }> {
  const relay = this.accountRelay();
  if (!relay) return { ok: false, reason: "Squeak isn't set up for the cloud yet." };
  if (typeof ticket !== "string" || ticket.length === 0 || ticket.length > 512) {
    return { ok: false, reason: "That sign-in could not be read. Sign in again." };
  }
  const config = this.config ?? this.createChannel();
  const linked = await this.linkTicket(config, relay, ticket);
  if (!linked.ok) {
    logger.info("remote account link refused", { detail: linked.log });
    return { ok: false, reason: linked.reason };
  }
  logger.info("remote account linked", { detail: "app" });
  return { ok: true, email: linked.email };
}

/**
 * The relay's `devreqs` (a browser signed in to the linked account asking in): each is dropped (deleted) when it
 * belongs to another user, is older than 10 minutes or is malformed; the rest are the linked account's own devices:
 * added without a code, or (askOwnDevices) held in the same pending list as a QR pairing request with its
 * six-digit code, whether or not the pairing window is open.
 */
export async function readDeviceRequests(this: WebAccountHost, config: RemoteConfig): Promise<void> {
  const account = config.account;
  if (!account || this.deps.location?.()?.provider !== "catalyst") return;
  const now = this.now();
  const relay = this.accountRelay();
  if (!relay) return;
  const listed = await relay.listDocs(this.channel(config, "devreqs"));
  const seen = new Set<string>();
  for (const { id, doc } of listed) {
    const request = readDeviceRequest(id, doc);
    const drop = () => relay.deleteDoc(this.channel(config, "devreqs", id)).catch(() => undefined);
    if (!request || request.userId !== account.userId || now - request.at > DEVREQ_MAX_AGE_MS) {
      await drop();
      continue;
    }
    if (config.devices.some((device) => device.id === id && !device.revokedAt)) {
      await drop();
      continue;
    }
    seen.add(id);
    if (this.pending.has(id)) continue;
    const pending: PendingPairing = {
      id,
      name: request.name,
      publicKey: request.publicKey,
      code: pairingCode(request.publicKey),
      requestedAt: new Date(now).toISOString(),
      via: "account",
      email: request.email,
      boxKey: request.boxKey,
    };
    if (account.askOwnDevices !== true) {
      // Same account (checked above): no code needed. A failed answer leaves the request on the relay to retry.
      await this.autoAddOwnDevice(config, pending).catch(() => undefined);
      continue;
    }
    this.pending.set(id, pending);
  }
  // A request the relay no longer holds (expired there, or answered) is not the Mac's to approve.
  for (const [id, request] of this.pending) if (request.via === "account" && !seen.has(id)) this.pending.delete(id);
}

/** Answer one device request: the pairing payload sealed to its `boxKey` when approved, `{ denied: true }` otherwise. */
export async function answerDeviceRequest(
  this: WebAccountHost,
  config: RemoteConfig,
  request: PendingPairing,
  approved: boolean,
): Promise<void> {
  const relay = this.accountRelay();
  if (!relay) return;
  const doc =
    approved && request.boxKey ? { box: sealToMember(request.boxKey, this.pairingPayload(config)) } : { denied: true };
  await relay.putDoc(this.channel(config, "devresults", request.id), doc);
  await relay.deleteDoc(this.channel(config, "devreqs", request.id)).catch(() => undefined);
}
