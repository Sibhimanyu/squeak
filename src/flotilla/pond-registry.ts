import path from "node:path";

import { realtimeDatabaseOrigin, relayBaseUrl, type CloudLocation } from "../cloud/location.js";
import { SecretFile } from "./crypto.js";
import type { LocalPond, PondView } from "./service.js";

// PondRegistry owns this Mac's own Ponds map (ponds.json) and the last good read of each (snapshot.json): load, save,
// look up, add, remove, the leave skips. It decides nothing about a Pond (standing, status, cloud): FlotillaService does.

/** Where a Pond's store is: a Mac's own location, or a member device's relay URL alone (it holds a pond token, never the key). */
export type PondLocation = CloudLocation | { provider: "catalyst"; relayUrl: string };

/**
 * A stored Pond's location as a valid one, or null: a value this build cannot use never stops a Pond from loading, it is
 * read as "no location of its own" and the Mac's store answers (as for a Pond made before locations).
 */
export function readPondLocation(value: unknown): PondLocation | null {
  const at = value as { provider?: unknown; databaseUrl?: unknown; relayUrl?: unknown; relayKey?: unknown } | null;
  if (!at || typeof at !== "object") return null;
  if (at.provider === "firebase") return realtimeDatabaseOrigin(at.databaseUrl) ? (value as PondLocation) : null;
  if (at.provider !== "catalyst" || !relayBaseUrl(at.relayUrl)) return null;
  return at.relayKey === undefined || typeof at.relayKey === "string" ? (value as PondLocation) : null;
}

/** What the last good read of a pond left on disk: metadata only, never a thread's events or a message body. */
export interface PondSnapshot {
  asOf: number;
  counts: { members: number; threads: number; needsYou: number };
  view?: PondView;
}

export class PondRegistry {
  private readonly pondsFile: SecretFile<{
    ponds: Record<string, LocalPond>;
    leftUntil?: Record<string, number>;
  }>;
  private readonly snapshotFile: SecretFile<{ ponds: Record<string, PondSnapshot> }>;

  constructor(
    dir: string,
    private readonly now: () => number,
  ) {
    this.pondsFile = new SecretFile(path.join(dir, "ponds.json"), () => ({ ponds: {} }));
    // Same at-rest protection as the keys beside it (0600, in the 0700 folder).
    this.snapshotFile = new SecretFile(path.join(dir, "snapshot.json"), () => ({ ponds: {} }));
    for (const pond of Object.values(this.pondsFile.data.ponds)) pond.location = readPondLocation(pond.location);
  }

  /** The ponds file itself, for tests that write a stored record or read it back. */
  get file(): SecretFile<{ ponds: Record<string, LocalPond>; leftUntil?: Record<string, number> }> {
    return this.pondsFile;
  }

  // The local Ponds

  get(id: string): LocalPond | undefined {
    return this.pondsFile.data.ponds[id];
  }

  all(): LocalPond[] {
    return Object.values(this.pondsFile.data.ponds);
  }

  /** Stores the record under its id. Not saved: the caller saves once its change is whole. */
  set(pond: LocalPond): void {
    this.pondsFile.data.ponds[pond.id] = pond;
  }

  /** Drops the record. Not saved: the caller saves once its change is whole. */
  remove(id: string): void {
    delete this.pondsFile.data.ponds[id];
  }

  save(): void {
    this.pondsFile.save();
  }

  /** The pond a project already has, pending or active, local or published. By project id only. */
  ofProject(projectId: string): LocalPond | null {
    const all = this.all().filter((p) => p.status === "active" || p.status === "pending");
    return all.find((p) => p.projectId === projectId) ?? null;
  }

  /** The pond a project's record is on, whatever its status, when it satisfies the filter. */
  findOfProject(projectId: string, keep: (p: LocalPond) => boolean): LocalPond | undefined {
    return this.all().find((p) => p.projectId === projectId && keep(p));
  }

  // Leave skips: ponds this person just left, not re-adopted from the account until then

  leftUntil(id: string): number | undefined {
    return this.pondsFile.data.leftUntil?.[id];
  }

  skipLeft(id: string, until: number): void {
    this.pondsFile.data.leftUntil = { ...this.pondsFile.data.leftUntil, [id]: until };
    this.pondsFile.save();
  }

  /** The account changed: no skip carries over. */
  clearLeft(): void {
    if (this.pondsFile.data.leftUntil) {
      delete this.pondsFile.data.leftUntil;
      this.pondsFile.save();
    }
  }

  /** Forgets one pond's skip (it came back). */
  unskipLeft(id: string): void {
    if (this.pondsFile.data.leftUntil?.[id] !== undefined) {
      delete this.pondsFile.data.leftUntil[id];
      this.pondsFile.save();
    }
  }

  /** Forgets leave skips that ran out, or whose pond the account no longer lists (the owner's Mac removed this member). */
  pruneLeft(listed: Set<string>): void {
    const left = this.pondsFile.data.leftUntil;
    if (!left) return;
    let changed = false;
    for (const [id, until] of Object.entries(left)) {
      if (until > this.now() && listed.has(id)) continue;
      delete left[id];
      changed = true;
    }
    if (Object.keys(left).length === 0) delete this.pondsFile.data.leftUntil;
    if (changed) this.pondsFile.save();
  }

  // The snapshot: the last good read of each pond

  snapshot(id: string): PondSnapshot | undefined {
    return this.snapshotFile.data.ponds[id];
  }

  snapshotIds(): string[] {
    return Object.keys(this.snapshotFile.data.ponds);
  }

  /** Remembers a good read. Written only when it changed, so a busy page does not rewrite the file. */
  remember(pondId: string, snap: Omit<PondSnapshot, "asOf">): void {
    const before = this.snapshotFile.data.ponds[pondId];
    const next: PondSnapshot = { ...snap, asOf: this.now() };
    if (before && JSON.stringify({ ...before, asOf: 0 }) === JSON.stringify({ ...next, asOf: 0 })) return;
    this.snapshotFile.data.ponds[pondId] = next;
    this.snapshotFile.save();
  }

  forgetSnapshot(pondId: string): void {
    if (!(pondId in this.snapshotFile.data.ponds)) return;
    delete this.snapshotFile.data.ponds[pondId];
    this.snapshotFile.save();
  }
}
