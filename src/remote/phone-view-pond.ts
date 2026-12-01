// The phone view's pond rows (`ponds`, `pondOrder`, `pondDetail`), built from the host's directory and the chats the
// view lists. Pure: no reads, no clock of its own. Must not talk to the host; the bridge refreshes the directory.
import { pondCounts, type PondCounts } from "../fleet/pond-counts.js";
import { isStalled, needsYouAt } from "../fleet/attention.js";
import type { PhonePond, PhonePondDetail, PhonePondOrder } from "../fleet/native-phone.js";
import { rollupStatus, type RollupActivity, type StatusRollup } from "../fleet/status-rollup.js";
import type { FleetSession } from "../fleet/types.js";
import { onMainFolder } from "./pond-threads.js";

/** A phone whose presence caps name this reads a pond's prefs, streams, the order and the open pond's page. */
export const PHONE_PONDS2_CAP = "ponds2";
const PHONE_PONDS_MAX = 30;
export interface PhoneViewPond {
  id: string;
  name: string;
  shared: boolean;
  members: Array<{ name: string; online: boolean }>;
  /** "joined": someone else's pond (no project on this Mac); its id is the pond's own. Absent from an older Mac. */
  kind?: "project" | "joined";
  /** What the person may do here, from the Mac's directory: "remote" shows no code UI. Absent from an older Mac. */
  access?: "owner" | "remote" | "git";
  /** Only for a phone that names `ponds2`. */
  projectId?: string;
  hidden?: true;
  colour?: string;
  labels?: string[];
  lastActivityAt?: string;
  streams?: Array<{
    id: string;
    name: string;
    branch?: string;
    pinned?: true;
    archived?: true;
    lastActivityAt?: string;
    activity?: RollupActivity;
    working?: number;
    needsYou?: number;
  }>;
  archivedStreams?: number;
  /**
   * Ducks own their branch (`ducksOwnBranch` on the Mac): the pond's active branches, newest activity first. `ducks`
   * counts the ducks on it; `pr` is reserved for the branch's PR state (the Mac does not read it for a phone yet).
   * `streams` stays for an older phone. Absent with the flag off.
   */
  branches?: Array<{
    name: string;
    ducks: number;
    lastActivityAt?: string;
    pr?: "open" | "merged" | "closed";
  }>;
  /** Server-side rollup of this pond's chats (`status-rollup.ts`); absent from an older Mac. */
  activity?: RollupActivity;
  working?: number;
  needsYou?: number;
  /** The pond dashboard's numbers (`pond-counts.ts`); the phone draws them, and counts its own only when absent. */
  counts?: PondCounts;
}

/** What the ponds part of the view is built from. */
export interface PhonePondsInput {
  /** The host's directory, as last read; null = unknown (the fields are absent). */
  ponds: PhonePond[] | null;
  /** The sidebar's order and the open pond's page, each null when unknown. */
  order: PhonePondOrder | null;
  detail: PhonePondDetail | null;
  caps: string[];
  now: number;
  /** `ducksOwnBranch` flag. */
  ducksOwn: boolean;
  /** The pond a chat belongs to (`matchPond`), null = Other or not known. */
  pondOf: (session: FleetSession) => PhonePond | null;
}

/** `pondOrder` and `pondDetail` for a phone that names `ponds2`; each absent when unknown. */
export function phonePondExtras(input: Pick<PhonePondsInput, "caps" | "order" | "detail">): Record<string, unknown> {
  if (!input.caps.includes(PHONE_PONDS2_CAP)) return {};
  return {
    ...(input.order ? { pondOrder: input.order } : {}),
    ...(input.detail ? { pondDetail: input.detail } : {}),
  };
}

/** `ponds` for the phone: newest activity first (a pond's newest chat), capped, no keys or member ids. Absent when unknown. */
export function buildPhonePonds(
  sessions: FleetSession[],
  input: PhonePondsInput,
): { ponds?: PhoneViewPond[]; ducksOwnBranch?: true } {
  const { ponds, now: nowMs, pondOf } = input;
  if (!ponds || ponds.length === 0) return {};
  const newest = new Map<string, number>();
  const newestByBranch = new Map<string, number>();
  const byPond = new Map<string, FleetSession[]>();
  const byBranch = new Map<string, FleetSession[]>();
  const stalledAt = (list: FleetSession[]) => list.map((s) => ({ ...s, stalled: isStalled(s, nowMs) }));
  const roll = (r: StatusRollup) => ({ activity: r.activity, working: r.working, needsYou: r.needsYou });
  for (const session of sessions) {
    const pond = pondOf(session);
    if (!pond) continue;
    byPond.set(pond.id, [...(byPond.get(pond.id) ?? []), session]);
    if (session.branch) {
      const k = `${pond.id}\u0000${session.branch}`;
      byBranch.set(k, [...(byBranch.get(k) ?? []), session]);
    }
    const at = Date.parse(session.lastActivityAt) || 0;
    newest.set(pond.id, Math.max(newest.get(pond.id) ?? 0, at));
    if (session.branch) {
      const key = `${pond.id}\u0000${session.branch}`;
      newestByBranch.set(key, Math.max(newestByBranch.get(key) ?? 0, at));
    }
  }
  // The directory's rows, newest chat first (ties by name); every pond a chat in the view points at stays, past the cap.
  const ordered = [...ponds].sort(
    (a, b) => (newest.get(b.id) ?? 0) - (newest.get(a.id) ?? 0) || a.name.localeCompare(b.name),
  );
  const richer = input.caps.includes(PHONE_PONDS2_CAP);
  const iso = (ms: number | undefined): string | undefined => (ms ? new Date(ms).toISOString() : undefined);
  const ducksOwn = input.ducksOwn;
  // One duck per chat's duck (its newest chat speaks for it), else one per chat; archived chats are not ducks.
  const countsOf = (list: FleetSession[]): PondCounts => {
    const ducks = new Map<string, FleetSession>();
    for (const s of list) {
      if (s.retired) continue;
      const key = s.duckId ?? s.key;
      const seen = ducks.get(key);
      if (!seen || (Date.parse(s.lastActivityAt) || 0) > (Date.parse(seen.lastActivityAt) || 0)) ducks.set(key, s);
    }
    return pondCounts(
      [...ducks.values()].map((s) => ({
        open: !s.duckClosed,
        needsYou: needsYouAt(s, nowMs),
        working: s.state === "working" || (s.ducklings?.running ?? 0) > 0,
      })),
    );
  };
  // Ducks own their branch: each pond's branches (not Main), with how many ducks work on one and its newest activity.
  const branchesOf = (pond: PhonePond): NonNullable<PhoneViewPond["branches"]> => {
    const found = new Map<string, { ducks: Set<string>; ms: number }>();
    for (const session of byPond.get(pond.id) ?? []) {
      if (!session.duckId || !session.branch || session.branch === "HEAD") continue;
      if (onMainFolder(session.cwd, pond.folder)) continue;
      const entry = found.get(session.branch) ?? { ducks: new Set<string>(), ms: 0 };
      entry.ducks.add(session.duckId);
      entry.ms = Math.max(entry.ms, Date.parse(session.lastActivityAt) || 0);
      found.set(session.branch, entry);
    }
    return [...found.entries()]
      .sort((a, b) => b[1].ms - a[1].ms || a[0].localeCompare(b[0]))
      .slice(0, 20)
      .map(([name, entry]) => ({
        name,
        ducks: entry.ducks.size,
        ...(entry.ms ? { lastActivityAt: iso(entry.ms) as string } : {}),
      }));
  };
  return {
    ...(ducksOwn ? { ducksOwnBranch: true as const } : {}),
    ponds: ordered
      .filter((pond, index) => index < PHONE_PONDS_MAX || newest.has(pond.id))
      .map((pond): PhoneViewPond => {
        const base: PhoneViewPond = {
          id: pond.id,
          name: pond.name,
          shared: pond.shared,
          members: pond.members,
          ...(pond.kind ? { kind: pond.kind } : {}),
          ...(pond.access ? { access: pond.access } : {}),
        };
        if (!richer) return base;
        const last = iso(newest.get(pond.id));
        const streams = pond.streams
          ?.map((stream) => {
            const at = iso(newestByBranch.get(`${pond.id}\u0000${stream.branch ?? ""}`));
            return {
              ms: newestByBranch.get(`${pond.id}\u0000${stream.branch ?? ""}`) ?? 0,
              row: {
                id: stream.id,
                name: stream.name,
                ...(stream.branch ? { branch: stream.branch } : {}),
                ...(stream.pinned ? { pinned: true as const } : {}),
                ...(at ? { lastActivityAt: at } : {}),
                ...roll(rollupStatus(stalledAt(byBranch.get(`${pond.id}\u0000${stream.branch ?? ""}`) ?? []), nowMs)),
              },
            };
          })
          // Newest first (a stream with no chat keeps the host's order, which is newest made first).
          .map((entry, index) => ({ ...entry, index }))
          .sort((a, b) => b.ms - a.ms || a.index - b.index);
        return {
          ...base,
          ...(pond.projectId ? { projectId: pond.projectId } : {}),
          ...(pond.hidden ? { hidden: true as const } : {}),
          ...(pond.colour ? { colour: pond.colour } : {}),
          ...(pond.labels && pond.labels.length > 0 ? { labels: pond.labels } : {}),
          ...(last ? { lastActivityAt: last } : {}),
          ...roll(rollupStatus(stalledAt(byPond.get(pond.id) ?? []), nowMs)),
          ...(pond.kind !== "joined" ? { counts: countsOf(byPond.get(pond.id) ?? []) } : {}),
          ...(streams ? { streams: streams.slice(0, 20).map((entry) => entry.row) } : {}),
          ...(ducksOwn && pond.kind !== "joined" ? { branches: branchesOf(pond) } : {}),
          ...(pond.archivedStreams !== undefined ? { archivedStreams: pond.archivedStreams } : {}),
        };
      }),
  };
}
