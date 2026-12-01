/**
 * The one connection state every Mac surface draws (docs/spec.md, People and remote, "Live and honest"; docs/cloud-layer.md,
 * "Live notices"). Surfaces decide nothing: this is where "Live", "Reconnecting…" and "<Owner>'s Mac offline" are worked
 * out, per Pond and overall, from three facts only: whether the live stream to the cloud is up, whether the cloud could be
 * read at all, and (for someone else's Pond) whether the Owner's Mac is online.
 */

import { UPDATE_LINE } from "../cloud/client-version.js";

export type ConnectionState = "live" | "reconnecting" | "owner-offline" | "update-required";

export interface Connection {
  state: ConnectionState;
  /** The words, made here so no surface words them: "Live", "Reconnecting…" or "Sibhi's Mac offline". */
  line: string;
  /** Only with `owner-offline`: what a Member's ask or post is doing meanwhile, "Sibhi will see this when their Mac is back". */
  waiting?: string;
}

export interface ConnectionFacts {
  /** The device's live stream (`LiveClient.state`); null when `squeak-live` is not configured (the old notice path). */
  stream: "live" | "reconnecting" | null;
  /** The relay answered the last read of this Pond; false is the last good read being served. */
  reachable: boolean;
  /** This person owns the Pond: their own Mac is never "offline" to them. */
  owner: boolean;
  /** Whether the Owner's Mac is online, as far as the Pond's presence says; undefined when not known yet. */
  ownerOnline?: boolean | undefined;
  ownerName?: string;
  /** The relay refused this app as too old for shared Ponds (426, client-version.ts); nothing else can be said until it is updated. */
  updateRequired?: boolean;
}

export const LIVE_LINE = "Live";
export const RECONNECTING_LINE = "Reconnecting…";

/** "Sibhi's Mac offline": the first word of the Owner's name, "The owner's" when there is none. */
export function ownerOfflineWord(name: string | undefined): string {
  const first = (name ?? "").trim().split(/\s+/)[0];
  return `${first || "The owner"}’s Mac offline`;
}

/** What the Member is told about their ask while the Owner's Mac is away: it waits in the cloud (13.3). */
export function ownerWaitingLine(name: string | undefined): string {
  const first = (name ?? "").trim().split(/\s+/)[0];
  return `${first || "The owner"} will see this when their Mac is back`;
}

export function connectionOf(f: ConnectionFacts): Connection {
  if (f.updateRequired) return { state: "update-required", line: UPDATE_LINE };
  // Without a connection nothing else can be known (not even the Owner's presence), so this word wins.
  if (!f.reachable || f.stream === "reconnecting") return { state: "reconnecting", line: RECONNECTING_LINE };
  if (!f.owner && f.ownerOnline === false) {
    return { state: "owner-offline", line: ownerOfflineWord(f.ownerName), waiting: ownerWaitingLine(f.ownerName) };
  }
  return { state: "live", line: LIVE_LINE };
}

/**
 * The whole Mac in one word. Reconnecting when any Pond is; the Owner's Mac offline only when every Pond this person is
 * in but does not own has an offline Owner (one Owner away says nothing about the rest); otherwise Live. Local Ponds
 * (no connection of their own) are not counted.
 */
export function overallConnection(ponds: Array<{ connection?: Connection; owner: boolean }>): Connection {
  const shared = ponds.filter((p) => p.connection);
  const old = shared.find((p) => p.connection!.state === "update-required");
  if (old) return old.connection!;
  if (shared.some((p) => p.connection!.state === "reconnecting")) {
    return { state: "reconnecting", line: RECONNECTING_LINE };
  }
  const others = shared.filter((p) => !p.owner);
  if (others.length > 0 && others.every((p) => p.connection!.state === "owner-offline")) {
    return others[0]!.connection!;
  }
  return { state: "live", line: LIVE_LINE };
}
