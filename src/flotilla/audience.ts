/**
 * Where a Pond lives, in the three steps the Owner picks between (docs/ponds.md, "Where a Pond lives"):
 *
 * - `mac`: only on this Mac (a local Pond, or a share that has not finished).
 * - `devices`: published to the Owner's account so it opens on the web and the Owner's other signed-in Macs; nobody else is in it.
 * - `people`: other people are in it, or an invite is waiting.
 *
 * The daemon alone decides; every surface draws the word (`PondSummary.audience`). Pure, so the decision is tested alone.
 */
export type Audience = "mac" | "devices" | "people";

export interface AudienceFacts {
  /** This account owns the Pond. */
  owner: boolean;
  local: boolean;
  /** A share was started and has not finished. */
  sharingStarted: boolean;
  /** People in the Pond, the Owner included; 0 means "not read yet". */
  members: number;
  /** Invites the relay holds as pending. */
  pendingInvites: number;
}

export function audienceOf(f: AudienceFacts): Audience {
  if (!f.owner) return "people";
  if (f.local || f.sharingStarted) return "mac";
  // Nobody else, and nothing waiting. Not read yet (0) is not "alone": say people until it is known.
  return f.members === 1 && f.pendingInvites <= 0 ? "devices" : "people";
}
