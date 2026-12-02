// The bridge's side of history in the cloud (the sync itself is history-cloud.ts): when it is available and on, the
// sync for this channel, the chats to keep, one throttled run, and the purge. Bodies are the bridge's own methods moved
// verbatim (`this` is the bridge, typed as `HistoryCloudHost`). Never a reason to fail a pass.
import { isUnclaimedHeadless } from "../fleet/active.js";
import { logger } from "../utils/logger.js";
import {
  HistoryCloudSync,
  newHistToken,
  relayHistStore,
  HIST_RETENTION_MS,
  type HistCandidate,
} from "./history-cloud.js";
import { open } from "./remote-crypto.js";
import { type RemoteConfig } from "./remote-types.js";
import type { RemoteBridge } from "./remote-bridge.js";
import type { PublishHost } from "./publish.js";

/** What the moved code reads of the bridge: each member below is the bridge's own (not a copy). */
export type HistoryCloudHost = PublishHost &
  Pick<
    RemoteBridge,
    | "config"
    | "deps"
    | "historyBusy"
    | "historyCloud"
    | "historyCloudAt"
    | "historyCloudAvailable"
    | "historyCloudBusy"
    | "historyCloudCandidates"
    | "historyCloudFor"
    | "historyCloudOn"
    | "historyReader"
    | "nextSeq"
    | "now"
    | "save"
    | "sealForPhone"
  >;

/** Only on Squeak's hosted relay with a linked account: the one place a per-Mac key, an owner and a size cap exist. */
export function historyCloudAvailable(this: HistoryCloudHost): boolean {
  const location = this.deps.location?.() ?? null;
  return location?.provider === "catalyst" && location.hosted === true && Boolean(this.config?.account);
}

/** The owner's choice: on unless they switched it off. */
export function historyCloudOn(this: HistoryCloudHost): boolean {
  return this.config?.account?.keepHistoryInCloud !== false;
}

/** The sync for this channel, made once its write token is registered; null when unavailable or off. */
export async function historyCloudFor(
  this: HistoryCloudHost,
  config: RemoteConfig,
): Promise<{ sync: HistoryCloudSync } | null> {
  const location = this.deps.location?.() ?? null;
  if (!this.historyCloudAvailable() || location?.provider !== "catalyst") return null;
  const current = this.historyCloud;
  if (current && current.channel === config.channelId && current.token === config.historyCloudToken) return current;
  this.historyCloud = null;
  const first = !config.historyCloudToken;
  const token = config.historyCloudToken ?? newHistToken();
  const store = relayHistStore({
    baseUrl: location.relayUrl,
    key: location.relayKey,
    keyHeader: "x-squeak-mac-key",
    channel: config.channelId,
    token,
  });
  // The first token wins on the relay: when this Mac has one saved, the relay already holds it.
  if (first) {
    await store.register();
    config.historyCloudToken = token;
    this.save();
  }
  const sync = new HistoryCloudSync({
    store,
    seal: (value) => this.sealForPhone(config, value),
    open: <T>(box: string) => {
      try {
        return open<T>(config.key, box);
      } catch {
        return null;
      }
    },
    candidates: () => this.historyCloudCandidates(),
    now: () => this.now(),
    nextSeq: () => this.nextSeq(),
  });
  this.historyCloud = { sync, channel: config.channelId, token };
  return this.historyCloud;
}

/** The chats to keep: any a phone could list (host chats; not archived or retired) that moved within the retention window. */
export function historyCloudCandidates(this: HistoryCloudHost): HistCandidate[] {
  const snapshot = this.deps.snapshot();
  const since = this.now() - HIST_RETENTION_MS;
  const seen = new Set<string>();
  const out: HistCandidate[] = [];
  for (const session of [...snapshot.active, ...snapshot.sessions]) {
    if (seen.has(session.key)) continue;
    seen.add(session.key);
    const read = this.historyReader(session);
    const activityAt = Date.parse(session.lastActivityAt);
    if (!read || !Number.isFinite(activityAt) || activityAt < since) continue;
    if (session.archivedAt !== undefined || (session.workspaceRetired ?? session.retired)) continue;
    if (isUnclaimedHeadless(session) || this.historyBusy.has(session.key)) continue;
    out.push({
      key: session.key,
      activityAt,
      read: (limit, before) => read(limit, before),
    });
  }
  return out;
}

/** One throttled run of the cloud copy: every 30 s at most, one at a time, and never a reason to fail a pass. */
export async function syncHistoryCloud(this: HistoryCloudHost, config: RemoteConfig): Promise<void> {
  if (this.historyCloudBusy || this.now() - this.historyCloudAt < 30_000) return;
  if (!this.historyCloudAvailable() || !this.historyCloudOn()) return;
  this.historyCloudBusy = true;
  try {
    const target = await this.historyCloudFor(config);
    const result = await target?.sync.run();
    this.historyCloudAt = this.now() - (result?.more ? 30_000 : 0);
  } catch (error) {
    this.historyCloudAt = this.now();
    logger.debug("history cloud failed", { error: error instanceof Error ? error.message : String(error) });
  } finally {
    this.historyCloudBusy = false;
  }
}

/** Deletes the whole cloud copy (setting off, account unlinked, channel reset). Best effort; never throws. */
export async function purgeHistoryCloud(this: HistoryCloudHost): Promise<void> {
  const config = this.config;
  if (!config?.historyCloudToken) return;
  try {
    const location = this.deps.location?.() ?? null;
    if (location?.provider !== "catalyst" || !location.hosted) return;
    this.historyCloud = null;
    const target = await this.historyCloudFor(config);
    await target?.sync.purge();
  } catch (error) {
    logger.debug("history cloud purge failed", { error: error instanceof Error ? error.message : String(error) });
  } finally {
    this.historyCloud = null;
  }
}
