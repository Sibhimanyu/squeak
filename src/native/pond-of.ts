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
   * The room's older rule: a stream whose project is gone falls back to the folder, and folders compare after
   * `path.resolve` (a trailing slash does not matter).
   */
  lenient?: boolean;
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
  if (opts.lenient) {
    return store.listProjects().find((p) => path.resolve(p.rootPath) === path.resolve(s.cwd)) ?? null;
  }
  return store.getProjectByRoot(s.cwd);
}
