// Owns "where a Pond's folders live on disk": the one place that knows the layout
//
//   <squeak root>/<pond-slug>/main/               the Pond's main checkout
//   <squeak root>/<pond-slug>/streams/<stream>/   each Stream (a git worktree)
//
// `<squeak root>` is `~/squeak`. Slugs are made from display names (`slugify`, `uniqueSlug` of stream-names.ts); a
// collision (with a folder on disk or another Pond's container) gets -2, -3. Must not run git, write to the store or
// move anything: it only answers paths. The old layout (`~/squeak/repos/<name>`, `~/squeak/workspaces/<pond>/<stream>`,
// a loose `~/squeak/<Name>`) exists here only as the constants `folder-migration.ts` needs to find what to move.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { slugify, uniqueSlug } from "./stream-names.js";
import type { ProjectRow, WorkspaceRow } from "./types.js";

export const MAIN_DIR = "main";
export const STREAMS_DIR = "streams";
/** The two folders of the old layout under the squeak root; migration only. */
export const LEGACY_REPOS_DIR = "repos";
export const LEGACY_WORKSPACES_DIR = "workspaces";

/** The part of a Pond's row the layout reads. */
export type PondRef = Pick<ProjectRow, "id" | "name" | "rootPath">;

/** What the layout needs to know about the Ponds that exist (NativeStore satisfies it; so does a read-only view of native.db). */
export interface PondFolderStore {
  listProjects(): PondRef[];
  listWorkspaces(projectId: string): Array<Pick<WorkspaceRow, "path">>;
}

/**
 * The path with its deepest existing ancestor resolved (`/var` -> `/private/var`, and the case the disk spells it in:
 * a row that says `~/Squeak/StuTalk` is `~/squeak/StuTalk`), so paths compare the way git prints them.
 */
export function realOrResolved(p: string): string {
  const resolved = path.resolve(p);
  const tail: string[] = [];
  let cur = resolved;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...tail);
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return resolved;
      tail.unshift(path.basename(cur));
      cur = up;
    }
  }
}

function sameFolder(a: string, b: string): boolean {
  try {
    const x = fs.statSync(a);
    const y = fs.statSync(b);
    return x.ino === y.ino && x.dev === y.dev;
  } catch {
    return false;
  }
}

/** The segments of `p` under `root`, or null when it is not inside. */
function partsUnder(root: string, p: string): string[] | null {
  const rel = path.relative(root, p);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.split(path.sep);
}

/** A name that is safe as one folder segment: never empty. */
export function pondSlug(displayName: string): string {
  return slugify(displayName) || "pond";
}

export class PondFolders {
  private readonly configuredRoot: string;

  constructor(
    private readonly store: PondFolderStore,
    options: { squeakRoot?: string } = {},
  ) {
    this.configuredRoot = options.squeakRoot ?? path.join(os.homedir(), "squeak");
  }

  /** `~/squeak`, as git would print it. */
  get squeakRoot(): string {
    return realOrResolved(this.configuredRoot);
  }

  /** The old clone folder, `~/squeak/repos`. Migration only. */
  get legacyReposRoot(): string {
    return path.join(this.squeakRoot, LEGACY_REPOS_DIR);
  }

  /** The old Stream folder, `~/squeak/workspaces`. Migration only. */
  get legacyWorkspacesRoot(): string {
    return path.join(this.squeakRoot, LEGACY_WORKSPACES_DIR);
  }

  /** `<root>/<slug>/main` of any Pond container name. */
  mainPathIn(container: string): string {
    return path.join(container, MAIN_DIR);
  }

  streamsDirIn(container: string): string {
    return path.join(container, STREAMS_DIR);
  }

  /** The container a path belongs to when it is a Pond's `main` or one of its Streams, else null. */
  containerOfPath(p: string): string | null {
    const root = this.squeakRoot;
    const parts = partsUnder(root, realOrResolved(p));
    if (!parts) return null;
    if (parts.length === 2 && parts[1] === MAIN_DIR) return path.join(root, parts[0]!);
    if (parts.length === 3 && parts[1] === STREAMS_DIR) return path.join(root, parts[0]!);
    return null;
  }

  /** Whether the path is a Stream folder of the new layout (`<root>/<pond>/streams/<name>`). */
  isStreamFolder(p: string): boolean {
    const parts = partsUnder(this.squeakRoot, realOrResolved(p));
    return parts !== null && parts.length === 3 && parts[1] === STREAMS_DIR;
  }

  /**
   * The Pond's container, stable across calls: where its main already is (`<root>/<x>/main`), else where one of its
   * Streams already is, else a fresh slug of its name that nothing else uses. `ignoreOwnRoot`: the Pond's loose folder
   * does not make its own name taken (migration moves it into the container it names).
   */
  containerOf(project: PondRef, options: { ignoreOwnRoot?: boolean; alsoTaken?: ReadonlySet<string> } = {}): string {
    const own = this.containerOfPath(project.rootPath);
    if (own && path.basename(project.rootPath) === MAIN_DIR) return own;
    for (const ws of this.store.listWorkspaces(project.id)) {
      const c = this.containerOfPath(ws.path);
      if (c && this.isStreamFolder(ws.path)) return c;
    }
    // `alsoTaken`: containers (lower-cased names) already promised to other Ponds in the same plan, so two Ponds with
    // one display name never share a folder.
    const slug = uniqueSlug(
      pondSlug(project.name),
      (s) => options.alsoTaken?.has(s.toLowerCase()) === true || this.taken(s, project, options.ignoreOwnRoot === true),
    );
    return path.join(this.squeakRoot, slug);
  }

  /** Where this Pond's main checkout belongs (its container's `main`), whether or not it is there yet. */
  mainPathOf(project: PondRef): string {
    return this.mainPathIn(this.containerOf(project, { ignoreOwnRoot: true }));
  }

  streamsDirOf(project: PondRef): string {
    return this.streamsDirIn(this.containerOf(project));
  }

  /** The folder of the Stream called `name` (a slug) in this Pond. */
  streamPathOf(project: PondRef, name: string): string {
    return path.join(this.streamsDirOf(project), name);
  }

  /**
   * A container for a Pond that does not exist yet (a clone, a blank one): a slug of `displayName` that no folder and no
   * Pond uses. Returns the container and its main.
   */
  newPond(displayName: string): { container: string; main: string } {
    const slug = uniqueSlug(pondSlug(displayName), (s) => this.taken(s, null, false));
    const container = path.join(this.squeakRoot, slug);
    return { container, main: this.mainPathIn(container) };
  }

  /** The containers other Ponds already claim (lower-cased: the disk ignores case). */
  private claimed(except: PondRef | null): Set<string> {
    const out = new Set<string>();
    for (const p of this.store.listProjects()) {
      if (p.id === except?.id) continue;
      const c = this.explicitContainer(p);
      if (c) out.add(path.basename(c).toLowerCase());
    }
    return out;
  }

  private explicitContainer(project: PondRef): string | null {
    if (path.basename(project.rootPath) === MAIN_DIR) {
      const c = this.containerOfPath(project.rootPath);
      if (c) return c;
    }
    for (const ws of this.store.listWorkspaces(project.id)) {
      if (this.isStreamFolder(ws.path)) return this.containerOfPath(ws.path);
    }
    return null;
  }

  private taken(slug: string, project: PondRef | null, ignoreOwnRoot: boolean): boolean {
    const lower = slug.toLowerCase();
    if (lower === LEGACY_REPOS_DIR || lower === LEGACY_WORKSPACES_DIR) return true;
    if (this.claimed(project).has(lower)) return true;
    const dir = path.join(this.squeakRoot, slug);
    if (!fs.existsSync(dir)) return false;
    if (ignoreOwnRoot && project && sameFolder(dir, project.rootPath)) return false;
    return !(project && this.ownedBy(dir, project));
  }

  /**
   * The folder is this Pond's own container even though no row says so (every Stream was cleaned up, or a row was
   * dropped): its `main` is the Pond's checkout, or a Stream folder in it is a worktree of the Pond's repository.
   */
  private ownedBy(dir: string, project: PondRef): boolean {
    if (sameFolder(path.join(dir, MAIN_DIR), project.rootPath)) return true;
    const worktrees = path.join(realOrResolved(project.rootPath), ".git", "worktrees") + path.sep;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(dir, STREAMS_DIR), { withFileTypes: true });
    } catch {
      return false; // no Streams folder
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const link = fs.readFileSync(path.join(dir, STREAMS_DIR, entry.name, ".git"), "utf8");
        const gitdir = /^gitdir:\s*(.+)$/m.exec(link)?.[1]?.trim();
        if (gitdir && realOrResolved(gitdir).startsWith(worktrees)) return true;
      } catch {
        /* a folder with no `.git` file is not a worktree */
      }
    }
    return false;
  }
}
