// Reads `.squeak/streams.json` from a Pond's repository: branch prefix, files to copy, setup commands.
// The file is shared and untrusted input: this module only validates and returns it; it never runs anything.
import fs from "node:fs";
import path from "node:path";

export interface StreamSetupFile {
  /** Ends in "/" when set. */
  branchPrefix: string | null;
  /** Relative paths to copy into a new Stream. */
  copy: string[];
  /** Setup commands, in order. */
  setup: string[];
}

export const STREAM_SETUP_PATH = path.join(".squeak", "streams.json");
export const BRANCH_PREFIX_PATTERN = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*\/?$/;

const MAX_FILE_BYTES = 64 * 1024;
const MAX_COPY = 100;
const MAX_COPY_LENGTH = 200;
const MAX_COMMANDS = 20;
const MAX_COMMAND_LENGTH = 2000;
const MAX_PREFIX = 100;

const none = (): StreamSetupFile => ({ branchPrefix: null, copy: [], setup: [] });

/** A relative path with no `..`, no leading slash and no NUL, normalised without a trailing slash; else null. */
export function cleanCopyPath(raw: string): string | null {
  const rel = raw.trim();
  if (!rel || rel.length > MAX_COPY_LENGTH || rel.includes("\0") || path.isAbsolute(rel)) return null;
  const norm = path.normalize(rel).replace(/\/+$/, "");
  if (!norm || norm === "." || norm === ".." || norm.startsWith(`..${path.sep}`)) return null;
  return norm;
}

/** Both lists, first list first, each path once. */
export function mergeCopyLists(...lists: string[][]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const raw of list) {
      const p = cleanCopyPath(raw);
      if (p && !seen.has(p)) {
        seen.add(p);
        out.push(p);
      }
    }
  }
  return out;
}

/** The repository's stream setup file. Missing, unreadable, oversize, symlinked or malformed is no setup. */
export function readStreamSetup(rootPath: string): StreamSetupFile {
  const file = path.join(rootPath, STREAM_SETUP_PATH);
  let parsed: unknown;
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return none();
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return none();
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return none();
  const o = parsed as Record<string, unknown>;
  const out = none();

  const prefix = o.branchPrefix;
  if (
    typeof prefix === "string" &&
    prefix.length <= MAX_PREFIX &&
    BRANCH_PREFIX_PATTERN.test(prefix) &&
    !prefix.includes("..") &&
    !prefix.endsWith(".lock/")
  ) {
    out.branchPrefix = prefix.endsWith("/") ? prefix : `${prefix}/`;
  }
  if (Array.isArray(o.copy)) {
    const strings = o.copy.filter((v): v is string => typeof v === "string");
    out.copy = mergeCopyLists(strings).slice(0, MAX_COPY);
  }
  if (Array.isArray(o.setup)) {
    for (const v of o.setup.slice(0, MAX_COMMANDS)) {
      if (typeof v === "string" && v.trim() && v.length <= MAX_COMMAND_LENGTH) out.setup.push(v.trim());
    }
  }
  return out;
}
