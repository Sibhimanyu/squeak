import fs from "node:fs";
import path from "node:path";

import type { NativeStore } from "./store.js";
import type { ProjectRow, SessionRow } from "./types.js";

/** What `pondOf` reads from a chat: its stream (if any) and the folder it runs in. */
export type PondSession = Pick<SessionRow, "workspaceId" | "cwd">;

export interface PondOfOptions {
  /**
   * Only a chat running in a pond's own folder (Main, or a plain-folder pond): a chat in a stream has no such pond,
   * so the answer is null for it.
   */
  own?: boolean;
  /**
   * The room's older rule: a stream whose project is gone falls back to the folder.
   */
  lenient?: boolean;
}

// A folder that exists keeps its real path for the life of the process; a missing one is never cached (it may appear).
const realCache = new Map<string, string>();

/** The folder compared by real path (symlinks and a trailing slash do not matter); a missing folder is the plain string. */
function folderKey(folder: string): string {
  const plain = path.resolve(folder);
  const hit = realCache.get(plain);
  if (hit !== undefined) return hit;
  try {
    const real = fs.realpathSync(plain);
    if (realCache.size > 512) realCache.clear();
    realCache.set(plain, real);
    return real;
  } catch {
    return plain;
  }
}

/** The project whose folder is this one, oldest row first. */
function projectInFolder(store: NativeStore, folder: string): ProjectRow | null {
  const want = folderKey(folder);
  return store.listProjects().find((p) => folderKey(p.rootPath) === want) ?? null;
}

/**
 * The one session-to-Pond rule: the project a chat belongs to. Its stream's project first; otherwise the project whose
 * folder it runs in. Never by name: a Pond is a project id.
 */
export function pondOf(store: NativeStore, s: PondSession, opts: PondOfOptions = {}): ProjectRow | null {
  if (opts.own && s.workspaceId) return null;
  if (!opts.own && s.workspaceId) {
    const ws = store.getWorkspace(s.workspaceId);
    if (ws) {
      const viaStream = store.getProject(ws.projectId);
      if (viaStream || !opts.lenient) return viaStream;
    }
  }
  return projectInFolder(store, s.cwd);
}
