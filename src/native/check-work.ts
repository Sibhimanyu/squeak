import fs from "node:fs";
import path from "node:path";

/**
 * "Can Ducks check their work here?" (docs/specs/23-ui-polish.md item 4). The daemon decides; the Dashboard draws
 * `line`. Cheap file reads only: nothing is spawned and no test, lint or script is ever run.
 */

export type CheckWorkKind = "tests" | "lint" | "run";

export interface CheckWork {
  /** What was found, always in the order tests, lint, run. */
  found: CheckWorkKind[];
  /** The sentence the Dashboard shows, said by the daemon. */
  line: string;
}

export const CHECK_WORK_FOUND = "Ducks can check their work here";
export const CHECK_WORK_NONE = "No tests found";

const exists = (file: string): boolean => {
  try {
    fs.accessSync(file);
    return true;
  } catch {
    return false;
  }
};
const isDir = (file: string): boolean => {
  try {
    return fs.statSync(file).isDirectory();
  } catch {
    return false;
  }
};
const read = (file: string): string | null => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};
const anyExists = (dir: string, names: string[]): boolean => names.some((n) => exists(path.join(dir, n)));

/** `npm init`'s placeholder, and an empty script, are not tests. */
function realScript(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== "" && !/no test specified/i.test(value);
}

function packageScripts(dir: string): Record<string, unknown> {
  const text = read(path.join(dir, "package.json"));
  if (text === null) return {};
  try {
    const scripts = (JSON.parse(text) as { scripts?: unknown } | null)?.scripts;
    return typeof scripts === "object" && scripts !== null ? (scripts as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function makeTargets(dir: string): Set<string> {
  const text = read(path.join(dir, "Makefile")) ?? read(path.join(dir, "makefile")) ?? "";
  const targets = new Set<string>();
  for (const m of text.matchAll(/^([A-Za-z0-9_.-]+)\s*:(?!=)/gm)) targets.add(m[1]!);
  return targets;
}

/** Any `*_test.go` within a few folders (skipping dependency and hidden folders). Bounded: never a full walk. */
function hasGoTest(dir: string, depth = 3, budget = { left: 400 }): boolean {
  if (depth < 0) return false;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of entries) {
    if (e.isFile() && e.name.endsWith("_test.go")) return true;
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(".") || e.name === "vendor" || e.name === "node_modules") continue;
    if (budget.left-- <= 0) return false;
    if (hasGoTest(path.join(dir, e.name), depth - 1, budget)) return true;
  }
  return false;
}

const LINT_CONFIGS = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  ".eslintrc",
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.json",
  ".eslintrc.yml",
  ".eslintrc.yaml",
  "ruff.toml",
  ".ruff.toml",
  ".swiftlint.yml",
  ".swiftlint.yaml",
  ".golangci.yml",
  ".golangci.yaml",
  ".golangci.toml",
  ".golangci.json",
];

/** `runScript` is the Pond's run script (its own setting, else the repo's conductor.json), already resolved by the caller. */
export function detectCheckWork(folder: string, options: { runScript?: string | null } = {}): CheckWork {
  const scripts = packageScripts(folder);
  const targets = makeTargets(folder);
  const pyproject = read(path.join(folder, "pyproject.toml")) ?? "";

  const tests =
    realScript(scripts["test"]) ||
    targets.has("test") ||
    targets.has("check") ||
    anyExists(folder, ["pytest.ini", "tox.ini", "Cargo.toml"]) ||
    /\[tool\.pytest|\bpytest\b/.test(pyproject) ||
    (exists(path.join(folder, "go.mod")) && hasGoTest(folder)) ||
    (exists(path.join(folder, "Package.swift")) && isDir(path.join(folder, "Tests"))) ||
    isDir(path.join(folder, "tests")) ||
    isDir(path.join(folder, "test"));

  const lint =
    realScript(scripts["lint"]) ||
    realScript(scripts["typecheck"]) ||
    targets.has("lint") ||
    anyExists(folder, LINT_CONFIGS) ||
    /\[tool\.ruff/.test(pyproject);

  const run = realScript(scripts["dev"]) || realScript(scripts["start"]) || Boolean(options.runScript?.trim());

  const found: CheckWorkKind[] = [];
  if (tests) found.push("tests");
  if (lint) found.push("lint");
  if (run) found.push("run");
  return { found, line: found.length > 0 ? CHECK_WORK_FOUND : CHECK_WORK_NONE };
}

/** Per-folder answers kept for a while, so the Pond list (rebuilt every second or so) never scans the disk each time. */
export class CheckWorkCache {
  private readonly entries = new Map<string, { at: number; runScript: string; value: CheckWork }>();

  constructor(
    private readonly ttlMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * `ownRunScript` is the Pond's own setting (cheap to read, so the caller passes it every time); `fallback` is the
   * repo's own run script (a file read), called only when the folder is rescanned.
   */
  get(folder: string, ownRunScript?: string | null, fallback?: () => string | null): CheckWork {
    const own = ownRunScript?.trim() ?? "";
    const hit = this.entries.get(folder);
    const t = this.now();
    if (hit && hit.runScript === own && t - hit.at < this.ttlMs) return hit.value;
    const value = detectCheckWork(folder, { runScript: own || (fallback?.() ?? null) });
    this.entries.set(folder, { at: t, runScript: own, value });
    return value;
  }
}
