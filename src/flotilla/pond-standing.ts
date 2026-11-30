import { flag } from "../squeak/flags.js";
import {
  type Action,
  type Actor,
  type Context,
  DEFAULT_POLICY,
  decide,
  effectivePolicy,
  type PolicySettings,
  type PondPolicy,
} from "./permissions.js";
import type { Role } from "./types.js";

/**
 * What a Pond is to this Mac's person, asked once: role, the policy as it applies to them, whether this Mac hosts their
 * own Ducks, and `can(action)`. Built on `decide` (src/shared/pond-policy.ts, docs/adr/0006-pond-policy.md). Not wired
 * into the service yet.
 */
export interface StandingInput {
  /** The stored role. Anything but owner, member or viewer (an old or hand-edited value, undefined) is a Viewer. */
  role?: string | null;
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
  role: Role;
  /** The Pond's policy with this person's override laid over it. */
  policy: PolicySettings;
  /** `true`, or the refusal sentence a surface shows (like `canMap`). */
  can(action: Action, ctx?: Context): true | string;
  /** Refused, but a per-request Owner grant could lift it (what a later Ask button draws from). */
  askable(action: Action, ctx?: Context): boolean;
}

const isRole = (r: unknown): r is Role => r === "owner" || r === "member" || r === "viewer";

export function standingOf(input: StandingInput): PondStanding {
  const role: Role = isRole(input.role) ? input.role : "viewer";
  const actor: Actor = { kind: "human", memberId: input.memberId, role };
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
  return { hostMac, role, policy: effectivePolicy(policy, input.memberId), can, askable };
}
