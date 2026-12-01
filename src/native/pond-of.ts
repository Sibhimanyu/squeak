// Owns the one session-to-Pond rule (a chat's project, by stream, else by folder). Never matches by name.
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
   * The room's older rule: a stream whose project is gone falls back to the folder, and folders compare after
   * `path.resolve` (a trailing slash does not matter).
   */
  lenient?: boolean;
}

const REAL_TTL_MS = 30_000;
const realCache = new Map<string, { at: number; real: string }>();

/** The folder with symlinks resolved, cached briefly; a folder that is gone is its plain string. */
export function realFolder(dir: string): string {
  const now = Date.now();
  const hit = realCache.get(dir);
  if (hit && now - hit.at < REAL_TTL_MS) return hit.real;
  let real: string;
  try {
    real = fs.realpathSync(dir);
  } catch {
    // Missing or unreadable: compare the string as given (and do not remember it, the folder may come back).
    return dir;
  }
  if (realCache.size > 500) realCache.clear();
  realCache.set(dir, { at: now, real });
  return real;
}

/**
 * The one session-to-Pond rule: the project a chat belongs to. Its stream's project first; otherwise the project whose
 * folder it runs in: the exact folder, then the same folder after `realpath`. Never by name: a Pond is a project id.
 * Duplicate rows for one folder resolve oldest first.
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
  const real = realFolder(s.cwd);
  if (opts.lenient) {
    const here = path.resolve(s.cwd);
    const projects = store.listProjects();
    return (
      projects.find((p) => path.resolve(p.rootPath) === here) ??
      projects.find((p) => path.resolve(realFolder(p.rootPath)) === path.resolve(real)) ??
      null
    );
  }
  return (
    store.getProjectByRoot(s.cwd) ??
    (real !== s.cwd ? store.getProjectByRoot(real) : null) ??
    // A project registered before 07.5 may store a symlink path: compare its folder after realpath too.
    store.listProjects().find((p) => realFolder(p.rootPath) === real) ??
    null
  );
}
