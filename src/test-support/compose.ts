import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { composeNative, type NativeDeps, type NativeGraph, type NativeOverrides } from "../native/compose.js";
import { NativeStore } from "../native/store.js";

export interface TestGraphOptions extends NativeOverrides {
  /** Default: a fresh in-memory store. */
  store?: NativeStore;
  /** The support directory; default a fresh temp dir (the safety guard's temp home is the net, this is the plan). */
  dir?: string;
  /** Default `<dir>/hook-token`. */
  tokenPath?: string;
  /** Default 0 (any free port, never 8477/8479). */
  port?: number;
  /** Ponds are off unless a test asks for them. */
  flotilla?: NativeDeps["flotilla"];
}

export type TestGraph = NativeGraph & { dir: string };

/**
 * The daemon's own graph (`composeNative`) over a temp directory and an in-memory store, with the model call stubbed so
 * nothing reaches a network. Tests swap only the true externals through `NativeOverrides` (runners, clocks, paths, git
 * and `gh`); they never build Room, Tasks or the starter themselves. Call `graph.server.start()` to listen.
 */
export function composeForTest(o: TestGraphOptions = {}): TestGraph {
  const { store, dir, tokenPath, port, flotilla, ...overrides } = o;
  const supportDir = dir ?? fs.mkdtempSync(path.join(os.tmpdir(), "squeak-compose-"));
  const graph = composeNative(
    {
      store: store ?? new NativeStore(":memory:"),
      supportDir,
      port: port ?? 0,
      tokenPath: tokenPath ?? path.join(supportDir, "hook-token"),
      ...(flotilla ? { flotilla } : {}),
    },
    {
      titleCall: async () => {
        throw new Error("no model in tests");
      },
      ...overrides,
    },
  );
  return Object.assign(graph, { dir: supportDir });
}
