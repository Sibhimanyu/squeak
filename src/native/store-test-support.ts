import type Database from "better-sqlite3";

import type { NativeStore } from "./store.js";

/**
 * Tests only: the store's own connection, for fixtures the store has no method for (an old-shape row, a plan check).
 * Production code never calls this; `NativeStore.db` is private.
 */
export function rawDbForTests(store: NativeStore): InstanceType<typeof Database> {
  return (store as unknown as { db: InstanceType<typeof Database> }).db;
}
