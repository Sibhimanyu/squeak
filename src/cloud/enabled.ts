import { flag } from "../squeak/flags.js";

/** What a surface hears when it asks for a cloud feature while the switch is off (DESIGN.md voice: plain, one line). */
export const CLOUD_OFF_LINE = "Cloud features are off in this version.";

/**
 * The `cloud` switch (docs/flags.md). Off, the daemon makes no request to the relay, `squeak-live`, Data Streams or the
 * Firebase relay: `activeLocation` (config.ts) answers null, so nothing that is handed a location can reach one, and the
 * few doors that take a location from elsewhere (a joined Pond, a sign-in) ask here first.
 */
export function cloudEnabled(): boolean {
  return flag("cloud");
}
