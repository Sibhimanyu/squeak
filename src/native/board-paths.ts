// Path rules of the Board (spec 30), pure: which paths a Task is likely to touch, whether two path lists overlap, and what
// a Duck may declare. Repo-relative, forward slashes; a trailing "/" (or none) marks a directory.

import { tokenize } from "./words.js";

export const SCOPE_GOAL_MAX = 160;
export const SCOPE_PATHS_MAX = 20;

/** A Task's likely paths: `named` are in its words (strong), `inferred` come from matching its words to the file list. */
export interface TaskPaths {
  named: string[];
  inferred: string[];
}

const norm = (p: string): string => p.trim().replace(/^\.\//, "").replace(/\/+$/, "");
const base = (p: string): string => p.split("/").pop() || p;

/**
 * Whether two paths overlap: the same path, one inside the other, or (when either is a bare file name, which is all the
 * timeline keeps of an edit) the same file name.
 */
export function pathsMatch(a: string, b: string): boolean {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`)) return true;
  return (!x.includes("/") || !y.includes("/")) && base(x) === base(y);
}

/** The first of `theirs` that overlaps any of `mine` (the one to name), or null. */
export function firstOverlap(mine: string[], theirs: string[]): string | null {
  for (const t of theirs) if (mine.some((m) => pathsMatch(m, t))) return t;
  return null;
}

const EXT = "ts|tsx|js|jsx|mjs|cjs|swift|py|go|rs|java|kt|css|html|json|md|sql|yml|yaml|sh|c|h|m|mm|cpp|rb|toml|plist";
const TOKEN = new RegExp(`(?:[\\w.@+-]+/)+[\\w.@+-]*|[\\w@+-][\\w.@+-]*\\.(?:${EXT})\\b`, "gi");
const MAX_RESOLVED = 3;
const MAX_INFERRED = 5;

/**
 * The paths a Task is likely to touch. Named: a file name or directory its text names, resolved against the Pond's file
 * list when there is one (without it, only tokens that read as a path: a file extension or a trailing slash). Inferred:
 * files whose path shares two or more words with the text.
 */
export function likelyPaths(text: string, files: string[] = []): TaskPaths {
  const clean = text.replace(/https?:\/\/\S+/gi, " ");
  const named: string[] = [];
  const add = (p: string): void => {
    if (p && !named.includes(p)) named.push(p);
  };
  for (const raw of clean.match(TOKEN) ?? []) {
    const token = norm(raw.replace(/[.,;:)]+$/, ""));
    if (!token || /^\d+(\.\d+)*$/.test(token)) continue;
    if (files.length === 0) {
      if (/\.\w+$/.test(token) || raw.endsWith("/")) add(token);
      continue;
    }
    if (token.includes("/")) {
      const hit = files.filter((f) => f === token || f.startsWith(`${token}/`));
      if (hit.length > 0) add(token);
      else {
        const tail = files.filter((f) => f.endsWith(`/${token}`)).slice(0, MAX_RESOLVED);
        tail.forEach(add);
      }
    } else {
      files
        .filter((f) => base(f) === token)
        .slice(0, MAX_RESOLVED)
        .forEach(add);
    }
  }
  const inferred: string[] = [];
  const want = new Set(tokenize(clean, { splitCamel: true }));
  if (files.length > 0 && want.size > 0) {
    const scored: Array<{ file: string; n: number }> = [];
    for (const file of files) {
      if (named.some((n) => pathsMatch(n, file))) continue;
      let n = 0;
      for (const w of new Set(tokenize(file, { splitCamel: true }))) if (want.has(w)) n++;
      if (n >= 2) scored.push({ file, n });
    }
    scored.sort((a, b) => b.n - a.n || a.file.localeCompare(b.file));
    for (const s of scored.slice(0, MAX_INFERRED)) inferred.push(s.file);
  }
  return { named, inferred };
}

/**
 * How far a Duck's paths overlap a Task's likely paths, 0..1: 1 when a path the Task names is among them, 0.5 when only an
 * inferred one is; with the Duck's path to name ("works in <path>").
 */
export function pathOverlapOf(task: TaskPaths, duckPaths: string[]): { overlap: number; path?: string } {
  const strong = firstOverlap(task.named, duckPaths);
  if (strong) return { overlap: 1, path: strong };
  const weak = firstOverlap(task.inferred, duckPaths);
  return weak ? { overlap: 0.5, path: weak } : { overlap: 0 };
}

export class ScopeError extends Error {}

const GLOB = /[*?[\]{}]/;

/**
 * What a Duck may declare: `goal` one line (at most 160 characters), `paths` repo-relative files or directories (at most
 * 20). Globs, absolute paths outside the Pond (`roots`: where the Pond lives) and anything leaving it by ".." are refused.
 */
export function cleanScope(goalRaw: unknown, pathsRaw: unknown, roots: string[]): { goal: string; paths: string[] } {
  if (typeof goalRaw !== "string") throw new ScopeError("goal is required: one line saying what you are doing.");
  const goal = goalRaw.replace(/\s+/g, " ").trim();
  if (!goal) throw new ScopeError("goal is required: one line saying what you are doing.");
  if (goal.length > SCOPE_GOAL_MAX) throw new ScopeError(`goal is too long: at most ${SCOPE_GOAL_MAX} characters.`);
  if (!Array.isArray(pathsRaw)) throw new ScopeError("paths must be a list of files or directories ([] for none).");
  if (pathsRaw.length > SCOPE_PATHS_MAX) throw new ScopeError(`Too many paths: at most ${SCOPE_PATHS_MAX}.`);
  const paths: string[] = [];
  for (const raw of pathsRaw) {
    if (typeof raw !== "string" || !raw.trim()) throw new ScopeError("Each path must be text.");
    let p = raw.trim().replace(/\\/g, "/");
    if (GLOB.test(p)) throw new ScopeError(`"${raw}" is a pattern. Name files or directories, not globs.`);
    if (p.startsWith("/") || p.startsWith("~")) {
      const root = roots.map((r) => r.replace(/\/+$/, "")).find((r) => p === r || p.startsWith(`${r}/`));
      if (!root) throw new ScopeError(`"${raw}" is outside this pond.`);
      p = p.slice(root.length).replace(/^\/+/, "") || ".";
    }
    const parts = p.split("/").filter((x) => x !== "" && x !== ".");
    if (parts.includes("..")) throw new ScopeError(`"${raw}" is outside this pond.`);
    const clean = parts.join("/");
    if (!clean) throw new ScopeError("The pond's whole folder is not a scope: name the files or directories.");
    const shown = p.endsWith("/") ? `${clean}/` : clean;
    if (!paths.includes(shown)) paths.push(shown);
  }
  return { goal, paths };
}
