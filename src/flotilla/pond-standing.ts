import { flag } from "../squeak/flags.js";
import {
  type Action,
  type Actor,
  askableOf,
  type CanMap,
  canMap,
  type Context,
  DEFAULT_POLICY,
  type Decision,
  decide,
  effectivePolicy,
  type PolicySettings,
  type PondPolicy,
} from "./permissions.js";
import type { Role } from "./types.js";

/**
 * What a Pond is to this Mac's person, asked once: role, the policy as it applies to them, whether this Mac hosts their
 * own Ducks, and `can(action)`. Built on `decide` (src/shared/pond-policy.ts, docs/adr/0006-pond-policy.md).
 */
export interface StandingInput {
  /** The stored role. Anything but owner, member or viewer (an old or hand-edited value, undefined) is a Viewer. */
  role?: string | null;
  /** An agent acts with a person's role but never approves, pushes or stops (`decide`); a Duck starting a Duck. Default: a person. */
  kind?: "human" | "agent";
  /** A local Pond: nobody else is in it, this Mac starts everything. */
  local?: boolean;
  /** This person's member id in the Pond (`pond.memberId ?? identity.id`). */
  memberId: string;
  policy?: PondPolicy;
  /** The `pondOwnThreads` flag; read now when left out. */
  ownThreads?: boolean;
}

export interface PondStanding {
  /** This Mac starts the person's own Ducks here (the Owner's Mac, a local Pond, or the stashed own-Mac mode). */
  hostMac: boolean;
  /**
   * This person IS the Pond's Owner (they hold its keys: sign, rotate, drain queued acts, delete the cloud Pond, list
   * invites, show presence). Role-derived, an unknown role is false. Not `hostMac`: with `pondOwnThreads` on, a Member's Mac
   * is a Host Mac too, and it must still never sign or rotate.
   */
  owner: boolean;
  /** The role is Viewer (an unknown or missing role counts as one). */
  viewer: boolean;
  role: Role;
  /** The Pond's policy with this person's override laid over it. */
  policy: PolicySettings;
  /** `true`, or the refusal sentence a surface shows (like `canMap`). */
  can(action: Action, ctx?: Context): true | string;
  /** The whole answer for `action`, when the caller needs more than the sentence (an `approval` hold, `askable`). */
  verdict(action: Action, ctx?: Context): Decision;
  /** `me.can`: every action this person may do, `true` or the sentence that says why not. */
  canAll(): CanMap;
  /** `me.askable`: the refused actions a per-request Owner grant could lift. */
  askableAll(): string[];
  /** Refused, but a per-request Owner grant could lift it (what a later Ask button draws from). */
  askable(action: Action, ctx?: Context): boolean;
}

const isRole = (r: unknown): r is Role => r === "owner" || r === "member" || r === "viewer";

/** The one place a stored role is read: owner, member or viewer; anything else (old, hand-edited, undefined) is a Viewer. */
export const roleOfMember = (m: { role?: unknown } | null | undefined): Role => {
  const role = m?.role;
  return isRole(role) ? role : "viewer";
};

/** A role is Owner (a Pond row, a Member document or a bare role: `isOwnerRole(row.role)`). Anything unknown is not. */
export const isOwnerRole = (role: unknown): boolean => role === "owner";

/** Reads of ANOTHER member's role (a MemberDoc or a signed sender): same rules as `standingOf`. */
export const isOwnerMember = (m: { role?: unknown } | null | undefined): boolean => isOwnerRole(m?.role);
/** A plain Member: not the Owner, not a Viewer (the people who may ask for a Duck and be approved). */
export const isPlainMember = (m: { role?: unknown } | null | undefined): boolean => m?.role === "member";
export const isViewerMember = (m: { role?: unknown } | null | undefined): boolean => roleOfMember(m) === "viewer";
/** The stored role is exactly `role` (no normalising: a change of role compares what is stored). */
export const hasRole = (x: { role?: unknown } | null | undefined, role: Role): boolean => x?.role === role;
/** A role an invite or a change of role may name. */
export const isGrantableRole = (role: unknown): role is "member" | "viewer" => role === "member" || role === "viewer";

export function standingOf(input: StandingInput): PondStanding {
  const role: Role = isRole(input.role) ? input.role : "viewer";
  const actor: Actor = { kind: input.kind ?? "human", memberId: input.memberId, role };
  const policy = input.policy ?? DEFAULT_POLICY;
  const can = (action: Action, ctx: Context = {}): true | string => {
    const d = decide(actor, action, ctx, policy);
    return d.ok ? true : d.reason;
  };
  const askable = (action: Action, ctx: Context = {}): boolean => {
    const d = decide(actor, action, ctx, policy);
    return !d.ok && d.askable === true;
  };
  // Same rule as `FlotillaService.startsOnThisMac`.
  const hostMac =
    decide(actor, "start-thread", {}, policy).ok &&
    (role === "owner" || input.local === true || (input.ownThreads ?? flag("pondOwnThreads")));
  return {
    hostMac,
    owner: role === "owner",
    viewer: role === "viewer",
    role,
    policy: effectivePolicy(policy, input.memberId),
    can,
    verdict: (action, ctx = {}) => decide(actor, action, ctx, policy),
    canAll: () => canMap(actor, policy),
    askableAll: () => askableOf(actor, policy),
    askable,
  };
}
