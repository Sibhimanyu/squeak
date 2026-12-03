import fs from "node:fs";
import path from "node:path";
import { writeTextAtomic } from "../utils/json-file.js";

/**
 * Where an artboard's picture comes from (25.2). Every artboard is one of:
 * - design: one self-contained HTML file `artboards/<id>.html`, page scripts off (the default, written as no `source`);
 * - page: a small multi-file site under `pages/<id>/`, scripts on, the artboard's size is its viewport;
 * - live: a localhost dev server a Duck in this pond started, at the artboard's viewport size. Never relayed.
 * A page reads only its own folder; a live artboard loads only `localhost`.
 */

export type ArtboardSource = { type: "design" } | { type: "page"; entry: string } | { type: "live"; url: string };

export class SourceError extends Error {}

export const PAGE_DIR = "pages";
export const PAGE_MAX_FILES = 100;
export const PAGE_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_ENTRY = "index.html";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** True for an http(s) URL on localhost, 127.0.0.1 or [::1] with no user name or password. */
export function isLocalUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > 500) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  return (
    (u.protocol === "http:" || u.protocol === "https:") && LOCAL_HOSTS.has(u.hostname) && !u.username && !u.password
  );
}

/** The port of a local URL (80/443 by protocol when none is written). */
export function portOfUrl(raw: string): number {
  const u = new URL(raw);
  return u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
}

/**
 * A live URL a Duck in this pond may point an artboard at: local, and (when the caller knows them) on a port a Duck here
 * started. Throws SourceError.
 */
export function checkLiveUrl(raw: unknown, startedPorts?: ReadonlySet<number>): string {
  if (!isLocalUrl(raw)) throw new SourceError("A live artboard can only load a localhost address.");
  if (startedPorts && !startedPorts.has(portOfUrl(raw))) {
    throw new SourceError("A live artboard can only show a server a Duck in this pond started.");
  }
  return raw;
}

/** One plain relative path inside a page folder: no `..`, no absolute, no dot segments, no backslash or NUL. */
export function safePageRel(rel: unknown): string {
  if (typeof rel !== "string" || !rel || rel.length > 200 || rel.startsWith("/") || /[\\\0]/.test(rel)) {
    throw new SourceError("A page file name must be a plain relative path.");
  }
  const parts = rel.split("/");
  if (parts.length > 6 || parts.some((p) => !p || p === "." || p === ".." || p.startsWith("."))) {
    throw new SourceError("A page file name must be a plain relative path.");
  }
  return parts.join("/");
}

/** Checks a canvas.json artboard `source` and returns it normalised. Missing means design. Throws SourceError. */
export function parseSource(raw: unknown): ArtboardSource {
  if (raw === undefined || raw === null) return { type: "design" };
  if (typeof raw !== "object" || Array.isArray(raw)) throw new SourceError("An artboard source must be an object.");
  const r = raw as Record<string, unknown>;
  switch (r.type) {
    case "design":
      return { type: "design" };
    case "page":
      return { type: "page", entry: safePageRel(r.entry ?? DEFAULT_ENTRY) };
    case "live":
      return { type: "live", url: checkLiveUrl(r.url) };
    default:
      throw new SourceError("Unknown artboard source.");
  }
}

/** Page scripts run for a page and a live artboard, never for a design. */
export function scriptsAllowed(source: ArtboardSource | undefined): boolean {
  return source !== undefined && source.type !== "design";
}

/** Live artboards stay on this Mac: a copy that leaves it (a bundle, a snapshot upload) keeps the board as a design. */
export function relayable(source: ArtboardSource | undefined): boolean {
  return source?.type !== "live";
}

/** `<canvas>/pages/<id>/`. */
export function pageRoot(dir: string, id: string): string {
  return path.join(dir, PAGE_DIR, id);
}

/**
 * A file of a page artboard, proven inside its page folder (also by real path when it exists, so a symlink out fails).
 * This is the only read root a page has.
 */
export function pageFilePath(dir: string, id: string, rel: string): string {
  const root = pageRoot(dir, id);
  const file = path.join(root, safePageRel(rel));
  const within = path.relative(root, file);
  if (within.startsWith("..") || path.isAbsolute(within)) throw new SourceError("That file is outside the page.");
  try {
    const real = fs.realpathSync(file);
    const realRoot = fs.realpathSync(root);
    if (!real.startsWith(realRoot + path.sep)) throw new SourceError("That file is outside the page.");
  } catch (e) {
    if (e instanceof SourceError) throw e;
    /* not there yet: the lexical check above is enough for a file about to be written */
  }
  return file;
}

/** Writes the given files into a page's folder (replacing same-named ones); returns the entry that was used. */
export function writePageFiles(dir: string, id: string, files: Record<string, unknown>, entry?: string): string {
  const names = Object.keys(files);
  if (names.length === 0) throw new SourceError("A page needs at least one file.");
  if (names.length > PAGE_MAX_FILES) throw new SourceError("Too many page files.");
  const rels = names.map((n) => safePageRel(n));
  for (const n of names) {
    const body = files[n];
    if (typeof body !== "string") throw new SourceError(`${n} must be text.`);
    if (Buffer.byteLength(body) > PAGE_MAX_FILE_BYTES) throw new SourceError(`${n} is over 2 MB.`);
  }
  const chosen = entry
    ? safePageRel(entry)
    : rels.includes(DEFAULT_ENTRY)
      ? DEFAULT_ENTRY
      : rels.find((r) => r.endsWith(".html"));
  if (!chosen) throw new SourceError(`A page needs an ${DEFAULT_ENTRY} (or name its entry).`);
  const have = (rel: string): boolean => rels.includes(rel) || fs.existsSync(pageFilePath(dir, id, rel));
  if (!have(chosen)) throw new SourceError(`The entry ${chosen} is not one of the page's files.`);
  names.forEach((n, i) => {
    const file = pageFilePath(dir, id, rels[i]!);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeTextAtomic(file, files[n] as string, 0o666);
  });
  return chosen;
}

/** Removes a page's folder (an artboard that was deleted or is no longer a page). */
export function removePage(dir: string, id: string): void {
  fs.rmSync(pageRoot(dir, id), { recursive: true, force: true });
}
