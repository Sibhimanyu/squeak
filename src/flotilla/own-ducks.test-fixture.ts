import type { FlotillaService } from "./service.js";

/**
 * Tests that run a Member's Duck on the Member's own Mac (Beta, spec 26.1): the Owner lets Members do it through the
 * signed Pond policy, as well as the `ownDucks` flag (env `SQUEAK_OWN_DUCKS`, or the old `SQUEAK_POND_OWN_THREADS`).
 * The Members' Macs take the signed policy at their next refresh, so they are refreshed here.
 */
export async function allowOwnDucks(
  owner: FlotillaService,
  pondId: string,
  ...members: FlotillaService[]
): Promise<void> {
  await owner.setPolicy(pondId, { runOwnDucks: "members" }, { quiet: true });
  for (const m of members) await m.refresh(pondId);
}
