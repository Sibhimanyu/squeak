import { CLOUD_DOWN, OFFLINE_WRITE } from "./sentences.js";
import { FlotillaError } from "./types.js";

// The write guard. A write that cannot reach the relay always says the one fixed sentence (`OFFLINE_WRITE`), whichever read it
// failed on first (a removal reads the members before it deletes anything); reads say `CLOUD_DOWN`. Until 05.11 this was a
// loop at the end of service.ts that patched nine prototype methods by name; now each of those methods says `offlineWrite`
// itself, so what is guarded can be read where the method is.

/** Runs one write; the relay being down (`CLOUD_DOWN`, 503) is rethrown as `OFFLINE_WRITE`, any other error unchanged. */
export async function offlineWrite<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof FlotillaError && error.status === 503 && error.message === CLOUD_DOWN) {
      throw new FlotillaError(OFFLINE_WRITE, 503);
    }
    throw error;
  }
}
