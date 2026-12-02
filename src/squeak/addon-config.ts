// What core hands an add-on, computed in one place: the daemon (`loadSqueakAddons`) and the CLI's add-on commands
// both call it. Owns the mapping from the daemon's config to `AddonConfig`; loads nothing.
import path from "node:path";

import type { AddonConfig } from "../addons.js";
import type { SqueakConfig } from "./config.js";

export type AddonConfigSource = Pick<
  SqueakConfig,
  | "dbPath"
  | "supportDir"
  | "workspacesRoot"
  | "defaultFallbackModel"
  | "defaultPermissionMode"
  | "claudeBin"
  | "codexBin"
  | "handsAppPath"
  | "activeWindowMs"
  | "hookPort"
  | "idleAfterMs"
>;

/** What core hands an add-on. */
export function addonConfigFor(config: AddonConfigSource): AddonConfig {
  return {
    dbPath: config.dbPath,
    supportDir: config.supportDir,
    workspacesRoot: config.workspacesRoot,
    defaultFallbackModel: config.defaultFallbackModel,
    defaultPermissionMode: config.defaultPermissionMode,
    claudeBin: config.claudeBin,
    codexBin: config.codexBin,
    handsAppPath: config.handsAppPath,
    activeWindowMs: config.activeWindowMs,
    hookPort: config.hookPort,
    idleAfterMs: config.idleAfterMs,
    nativeDbPath: path.join(config.supportDir, "native.db"),
  };
}
