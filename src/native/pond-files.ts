import fs from "node:fs";
import path from "node:path";

import { defaultGit } from "../utils/git.js";
import type { NativeStore } from "./store.js";

/**
 * A Pond's file list (repo-relative paths), for matching a Task's words to files and a Duck's edited file names to full
 * paths (spec 30). `git ls-files` in a Git Pond, a bounded folder walk otherwise. Held for a minute: a read never waits on
 * git twice, and `cached` answers at once from the last read (empty before the first).
 */
export const POND_FILES_MAX = 20_000;
export const POND_FILES_TTL_MS = 60_000;

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".build", "DerivedData", "Pods", ".next"]);

export type FileLister = (root: string, kind: "git" | "folder") => Promise<string[]>;

/** The real lister. Never throws: a Pond that cannot be listed has no files. */
export const listPondFiles: FileLister = async (root, kind) => {
  if (kind === "git") {
    const r = await defaultGit.run(root, ["ls-files", "-z"], { timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
    return r.ok ? r.stdout.split("\0").filter(Boolean).slice(0, POND_FILES_MAX) : [];
  }
  const out: string[] = [];
  const walk = (dir: string, rel: string, depth: number): void => {
    if (out.length >= POND_FILES_MAX || depth > 8) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= POND_FILES_MAX) return;
      if (e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r, depth + 1);
      else if (e.isFile()) out.push(r);
    }
  };
  walk(root, "", 0);
  return out;
};

export class PondFiles {
  private readonly held = new Map<string, { at: number; files: string[] }>();

  constructor(
    private readonly store: Pick<NativeStore, "getProject">,
    private readonly lister: FileLister = listPondFiles,
    private readonly now: () => number = Date.now,
  ) {}

  /** The Pond's files, refreshed when the held list is older than a minute. */
  async list(projectId: string): Promise<string[]> {
    const held = this.held.get(projectId);
    if (held && this.now() - held.at < POND_FILES_TTL_MS) return held.files;
    const project = this.store.getProject(projectId);
    if (!project) return [];
    const files = await this.lister(project.rootPath, project.kind === "git" ? "git" : "folder").catch(
      (): string[] => [],
    );
    this.held.set(projectId, { at: this.now(), files });
    return files;
  }

  /** The last list read, without waiting (empty before the first `list`). */
  cached(projectId: string): string[] {
    return this.held.get(projectId)?.files ?? [];
  }
}
