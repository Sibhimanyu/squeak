/**
 * `cloud.json` in the support dir (0600): which store the daemon uses and what it knows about each
 * (docs/cloud-layer.md, "Configuration"). Absent: Firebase from `SQUEAK_REMOTE_DATABASE_URL`, as before.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RtdbRest } from "../remote/rtdb-rest.js";
import { CatalystStore, type CatalystStoreOptions } from "./catalyst-store.js";
import { pinnedRelayBase, relayBaseUrl, validRelayKey, type CloudLocation } from "./location.js";
import type { CloudStore } from "./store.js";
import { writeJsonAtomic } from "../utils/json-file.js";
import { cloudEnabled } from "./enabled.js";

export interface CatalystConfig {
  projectId: string | null;
  projectName: string | null;
  dc: string;
  appUrl: string | null;
  relayKey: string | null;
  deployedVersion: string | null;
}

export interface FirebaseCloudConfig {
  databaseUrl: string;
  projectId: string | null;
}

/** Squeak's hosted relay, once this Mac's account provisioned it (cloud/hosted.ts). The key is the Mac's own: never logged. */
export interface HostedConfig {
  provider: "catalyst";
  url: string;
  macKey: string;
  macId: string;
  hosted: true;
  email?: string;
  /** The signed-in account's display name (Zoho, Google or email sign-in): what a pond calls this person. */
  name?: string;
  /**
   * Where device traffic goes when it is not `url` (the account origin: sign-in, provisioning): a pinned relay base
   * (location.ts `pinnedRelayBase`). Absent = `url`, so nothing changes until a provision answer or `setRelay` names one.
   */
  relay?: string;
}

export interface CloudConfig {
  active: "firebase" | "catalyst" | "hosted";
  firebase?: FirebaseCloudConfig;
  catalyst?: CatalystConfig;
  hosted?: HostedConfig;
}

export const RELAY_FUNCTION = "squeak_relay";

export const EMPTY_CATALYST: CatalystConfig = {
  projectId: null,
  projectName: null,
  dc: "in",
  appUrl: null,
  relayKey: null,
  deployedVersion: null,
};

export function cloudConfigPath(supportDir: string): string {
  return path.join(supportDir, "cloud.json");
}

const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** The file as it is, or null when absent or unreadable; fields of the wrong type are dropped, never trusted. */
export function readCloudConfig(supportDir: string): CloudConfig | null {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(cloudConfigPath(supportDir), "utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const config: CloudConfig = {
    active: r.active === "catalyst" || r.active === "hosted" ? r.active : "firebase",
  };
  const ho = r.hosted as Record<string, unknown> | undefined;
  if (ho && typeof ho === "object" && str(ho.url) && str(ho.macKey) && str(ho.macId)) {
    config.hosted = {
      provider: "catalyst",
      url: str(ho.url)!,
      macKey: str(ho.macKey)!,
      macId: str(ho.macId)!,
      hosted: true,
      ...(str(ho.email) ? { email: str(ho.email)! } : {}),
      ...(str(ho.name) ? { name: str(ho.name)!.slice(0, 100) } : {}),
      ...(pinnedRelayBase(ho.relay) ? { relay: pinnedRelayBase(ho.relay)! } : {}),
    };
  }
  const fb = r.firebase as Record<string, unknown> | undefined;
  if (fb && typeof fb === "object" && str(fb.databaseUrl)) {
    config.firebase = { databaseUrl: str(fb.databaseUrl)!, projectId: str(fb.projectId) };
  }
  const ca = r.catalyst as Record<string, unknown> | undefined;
  if (ca && typeof ca === "object") {
    config.catalyst = {
      projectId: str(ca.projectId),
      projectName: str(ca.projectName),
      dc: str(ca.dc) ?? "in",
      appUrl: str(ca.appUrl),
      relayKey: str(ca.relayKey),
      deployedVersion: str(ca.deployedVersion),
    };
  }
  return config;
}

/** Whole file, 0600, moved into place so a crash never leaves half of it. */
export function writeCloudConfig(supportDir: string, config: CloudConfig): void {
  const file = cloudConfigPath(supportDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJsonAtomic(file, config, { mode: 0o600, space: 2 });
}

/** The relay's base URL from a Catalyst config: the app domain plus the function's route; null until deployed. */
export function relayUrlOf(catalyst: Pick<CatalystConfig, "appUrl"> | null | undefined): string | null {
  return catalyst?.appUrl ? relayBaseUrl(`${catalyst.appUrl.replace(/\/+$/, "")}/server/${RELAY_FUNCTION}`) : null;
}

export function catalystLocation(catalyst: CatalystConfig | null | undefined): CloudLocation | null {
  const relayUrl = relayUrlOf(catalyst);
  const key = catalyst?.relayKey;
  return relayUrl && validRelayKey(key) ? { provider: "catalyst", relayUrl, relayKey: key } : null;
}

/** The hosted relay as a location, or null until this Mac holds a usable key. */
export function hostedLocation(hosted: HostedConfig | null | undefined): CloudLocation | null {
  const relayUrl = pinnedRelayBase(hosted?.relay) ?? relayBaseUrl(hosted?.url);
  return relayUrl && validRelayKey(hosted?.macKey)
    ? { provider: "catalyst", relayUrl, relayKey: hosted!.macKey, hosted: true }
    : null;
}

export function firebaseLocation(databaseUrl: string | null | undefined): CloudLocation | null {
  return databaseUrl ? { provider: "firebase", databaseUrl } : null;
}

/**
 * The location the daemon uses: the file's `active` store, with Firebase falling back to `envDatabaseUrl`
 * (`SQUEAK_REMOTE_DATABASE_URL`). A file that says Catalyst with no usable relay falls back to Firebase rather
 * than leaving the phone channel off.
 */
export function activeLocation(config: CloudConfig | null, envDatabaseUrl: string | null): CloudLocation | null {
  // The one seam: with the `cloud` flag off no part of the daemon learns where a cloud is, so none can call it.
  if (!cloudEnabled()) return null;
  if (config?.active === "hosted") {
    const hosted = hostedLocation(config.hosted);
    if (hosted) return hosted;
  }
  if (config?.active === "catalyst") {
    const catalyst = catalystLocation(config.catalyst);
    if (catalyst) return catalyst;
  }
  return firebaseLocation(config?.firebase?.databaseUrl ?? envDatabaseUrl);
}

export interface CloudStoreDeps {
  fetch?: CatalystStoreOptions["fetch"];
  envDatabaseUrl?: string | null;
  /** A hosted store's key was refused (revoked): the daemon goes back to needing sign-in. */
  onUnauthorized?: () => void;
  /** `squeak-live`'s base URL (default `SQUEAK_LIVE_URL`); a hosted Mac only. Absent: the safety poll alone. */
  liveUrl?: string | null;
  /** Hears the live stream's state: "live" or "reconnecting". */
  onLiveState?: (state: "live" | "reconnecting") => void;
}

/** The live service's base URL, checked: https, or plain http on this machine (a test double). Null when not usable. */
export function liveServiceUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    if (url.username || url.password || url.search || url.hash) return null;
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/** Squeak's production `squeak-live` (docs/cloud-layer.md, "Live notices"); `SQUEAK_LIVE_URL` overrides it, `off` turns it off. */
export const DEFAULT_LIVE_URL = "https://squeak-live-50047538056.development.catalystappsail.in";

/** The live service URL a hosted Mac uses: the caller's, else `SQUEAK_LIVE_URL`, else the production one. Null for `off`. */
export function resolveLiveUrl(explicit?: string | null): string | null {
  const value = explicit ?? process.env.SQUEAK_LIVE_URL ?? DEFAULT_LIVE_URL;
  if (value.trim().toLowerCase() === "off") return null;
  return liveServiceUrl(value);
}

/**
 * The `live` option of a store for `location` (a hosted Mac only). `scope` tells a pond-scoped member store from the Mac's
 * own: it gets its own device id and signs in to `squeak-live` with the Mac's key, never its pond token.
 */
export function liveOptionsFor(
  location: CloudLocation,
  deps: CloudStoreDeps = {},
  scope?: string,
): CatalystStoreOptions["live"] | undefined {
  if (location.provider !== "catalyst" || !location.hosted) return undefined;
  const url = resolveLiveUrl(deps.liveUrl);
  if (!url) return undefined;
  return {
    url,
    // Stable per Mac (and per scope), and not the key itself.
    deviceId: createHash("sha256")
      .update(`squeak-live-device:${location.relayKey}${scope ? `:${scope}` : ""}`)
      .digest("hex")
      .slice(0, 32),
    ...(scope ? { macKey: location.relayKey } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(deps.onLiveState && !scope ? { onState: deps.onLiveState } : {}),
  };
}

/** The store for a location (or for a whole config: its active one). */
export function createCloudStore(from: CloudLocation | CloudConfig, deps: CloudStoreDeps = {}): CloudStore {
  const location: CloudLocation | null = "provider" in from ? from : activeLocation(from, deps.envDatabaseUrl ?? null);
  if (!location) throw new Error("The cloud store is not set up.");
  if (location.provider === "firebase") return new RtdbRest(location.databaseUrl, deps.fetch);
  const live = liveOptionsFor(location, deps);
  return new CatalystStore({
    baseUrl: location.relayUrl,
    ...(live ? { live } : {}),
    ...(location.hosted ? { macKey: location.relayKey } : { relayKey: location.relayKey }),
    ...(deps.onUnauthorized && location.hosted ? { onUnauthorized: deps.onUnauthorized } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
}
