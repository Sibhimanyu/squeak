import fs from "node:fs";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { readCanvas, type CanvasArtboardFile } from "./canvases.js";

/**
 * Canvas export (25.5, 25.6): one entry for the Mac, a Duck's `canvas_export` tool and the web. Results are plain files
 * under `<pond>/exports/<canvas slug>/`, so they list as artifacts.
 *
 * Pictures (png, jpg, webp, svg, pdf) need a renderer (headless WebKit); the daemon has none of its own, so a
 * `CanvasRenderer` is handed in and an export that needs one says so when there is none. `html` and `zip` copy the
 * canvas's own files and need no renderer.
 */

export const IMAGE_FORMATS = ["png", "jpg", "webp"] as const;
export const EXPORT_FORMATS = ["png", "jpg", "webp", "svg", "pdf", "html", "zip"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export const EXPORT_MIN_SCALE = 1;
export const EXPORT_MAX_SCALE = 4;

export function isExportFormat(v: unknown): v is ExportFormat {
  return typeof v === "string" && (EXPORT_FORMATS as readonly string[]).includes(v);
}

/** What a renderer is asked to draw: one artboard, as a picture at `scale` x its size. */
export interface RenderJob {
  /** The canvas folder: what a page may read. */
  dir: string;
  artboard: CanvasArtboardFile;
  scale: number;
  format: (typeof IMAGE_FORMATS)[number];
}

export interface CanvasRenderer {
  image(job: RenderJob): Promise<Buffer>;
  /** One PDF with a page per artboard, each its own size. */
  pdf(dir: string, artboards: CanvasArtboardFile[]): Promise<Buffer>;
}

export interface ExportRequest {
  format: ExportFormat;
  /** Artboard ids; every artboard when empty or missing. */
  artboards?: string[];
  /** 1 to 4 (pictures only). */
  scale?: number;
}

export interface ExportedFile {
  name: string;
  path: string;
  bytes: number;
}

export interface ExportResult {
  files: ExportedFile[];
}

export class ExportError extends Error {}

export class NoRendererError extends ExportError {
  constructor(format: string) {
    super(
      `Exporting ${format} needs the picture renderer, which this daemon does not have yet. HTML and ZIP work now.`,
    );
  }
}

/** Checks a request from a route or a tool call and returns it normalised. Throws ExportError. */
export function parseExportRequest(
  raw: Record<string, unknown>,
): Required<Pick<ExportRequest, "format">> & ExportRequest {
  if (!isExportFormat(raw.format)) throw new ExportError(`format must be one of ${EXPORT_FORMATS.join(", ")}.`);
  let scale: number | undefined;
  if (raw.scale !== undefined && raw.scale !== null) {
    if (
      typeof raw.scale !== "number" ||
      !Number.isFinite(raw.scale) ||
      raw.scale < EXPORT_MIN_SCALE ||
      raw.scale > EXPORT_MAX_SCALE
    ) {
      throw new ExportError(`scale must be between ${EXPORT_MIN_SCALE} and ${EXPORT_MAX_SCALE}.`);
    }
    scale = raw.scale;
  }
  let artboards: string[] | undefined;
  if (raw.artboards !== undefined && raw.artboards !== null) {
    if (!Array.isArray(raw.artboards) || !raw.artboards.every((x) => typeof x === "string")) {
      throw new ExportError("artboards must be a list of artboard ids.");
    }
    artboards = raw.artboards as string[];
  }
  return { format: raw.format, ...(artboards ? { artboards } : {}), ...(scale !== undefined ? { scale } : {}) };
}

// ---------------------------------------------------------------------------------------------------- zip

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A ZIP of the given entries (name to bytes), deflated; names use `/`. Fixed timestamp so the same input gives the same bytes. */
export function zip(entries: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const DOS_TIME = 0;
  const DOS_DATE = (46 << 9) | (1 << 5) | 1; // 2026-01-01
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const packed = deflateRawSync(e.data);
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // utf-8 names
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, packed);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt16LE(DOS_TIME, 12);
    cen.writeUInt16LE(DOS_DATE, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(packed.length, 20);
    cen.writeUInt32LE(e.data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += local.length + name.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

// ---------------------------------------------------------------------------------------------------- export

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Regular files under `dir/sub` (no symlinks, no dot files), as zip-style names relative to `dir`. */
function filesUnder(dir: string, sub: string, depth = 0): string[] {
  const here = path.join(dir, sub);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(here, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith(".")) continue;
    const rel = `${sub}/${e.name}`;
    if (e.isDirectory()) {
      if (depth < 5) out.push(...filesUnder(dir, rel, depth + 1));
    } else if (e.isFile()) out.push(rel);
  }
  return out;
}

/** The standalone site of a canvas: an index page, each chosen artboard's own files, and everything under assets/. */
function htmlEntries(dir: string, title: string, boards: CanvasArtboardFile[]): { name: string; data: Buffer }[] {
  const out: { name: string; data: Buffer }[] = [];
  const links: string[] = [];
  const wanted = new Set<string>(["assets"]);
  for (const b of boards) {
    const src = b.source;
    if (src?.type === "live") continue; // a localhost server is not part of a file export
    const rel = src?.type === "page" ? `pages/${b.id}/${src.entry}` : `artboards/${b.id}.html`;
    if (!fs.existsSync(path.join(dir, rel))) continue;
    wanted.add(src?.type === "page" ? `pages/${b.id}` : `artboards/${b.id}.html`);
    links.push(
      `<li><a href="${escapeHtml(rel)}">${escapeHtml(b.name)}</a> <small>${b.width} x ${b.height}</small></li>`,
    );
  }
  for (const top of wanted) {
    const isFile = top.endsWith(".html");
    const names = isFile ? [top] : filesUnder(dir, top);
    for (const n of names) {
      let data: Buffer;
      try {
        data = fs.readFileSync(path.join(dir, n));
      } catch {
        continue;
      }
      out.push({ name: n, data });
    }
  }
  const index = `<!doctype html>\n<html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body>\n<h1>${escapeHtml(title)}</h1>\n<ul>\n${links.join("\n")}\n</ul>\n</body></html>\n`;
  return [{ name: "index.html", data: Buffer.from(index) }, ...out];
}

function pick(boards: CanvasArtboardFile[], ids: string[] | undefined): CanvasArtboardFile[] {
  if (!ids || ids.length === 0) return boards;
  const chosen = ids.map((id) => {
    const b = boards.find((x) => x.id === id);
    if (!b) throw new ExportError(`No artboard ${id} in this canvas.`);
    return b;
  });
  return [...new Set(chosen)];
}

function slugOf(dir: string): string {
  return path.basename(dir).replace(/\.canvas$/, "");
}

function write(outDir: string, name: string, data: Buffer): ExportedFile {
  const file = path.join(outDir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return { name, path: file, bytes: data.length };
}

/** An SVG of a rendered picture: the picture embedded at the artboard's own size. */
export function svgOf(png: Buffer, width: number, height: number): Buffer {
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">\n<image width="${width}" height="${height}" xlink:href="data:image/png;base64,${png.toString("base64")}"/>\n</svg>\n`,
  );
}

/** Where a canvas's exports go: `<pond>/exports/<slug>/` (a canvas lives at `<pond>/canvases/<slug>.canvas`). */
export function exportDirOf(canvasDir: string): string {
  return path.join(path.dirname(path.dirname(canvasDir)), "exports", slugOf(canvasDir));
}

/** Exports a canvas to `outDir` (default `exportDirOf`). Throws ExportError or CanvasError. */
export async function exportCanvas(
  dir: string,
  req: ExportRequest,
  opts: { renderer?: CanvasRenderer | null | undefined; outDir?: string } = {},
): Promise<ExportResult> {
  const detail = readCanvas(dir);
  const boards = pick(detail.artboards, req.artboards);
  if (boards.length === 0) throw new ExportError("This canvas has no artboards to export.");
  const outDir = opts.outDir ?? exportDirOf(dir);
  const slug = slugOf(dir);
  const scale = Math.round(req.scale ?? 1);
  const files: ExportedFile[] = [];

  if (req.format === "html" || req.format === "zip") {
    const entries = htmlEntries(dir, detail.canvas.title, boards);
    if (req.format === "zip") {
      files.push(write(outDir, `${slug}.zip`, zip(entries.map((e) => ({ name: `${slug}/${e.name}`, data: e.data })))));
    } else {
      for (const e of entries) files.push(write(outDir, `${slug}-html/${e.name}`, e.data));
    }
    return { files };
  }

  const renderer = opts.renderer;
  if (!renderer) throw new NoRendererError(req.format);
  if (req.format === "pdf") {
    files.push(write(outDir, `${slug}.pdf`, await renderer.pdf(dir, boards)));
    return { files };
  }
  const imageFormat = req.format === "svg" ? "png" : req.format;
  for (const b of boards) {
    const picture = await renderer.image({
      dir,
      artboard: b,
      scale: req.format === "svg" ? 1 : scale,
      format: imageFormat,
    });
    if (req.format === "svg") files.push(write(outDir, `${slug}-${b.id}.svg`, svgOf(picture, b.width, b.height)));
    else {
      const suffix = scale > 1 ? `@${scale}x` : "";
      files.push(write(outDir, `${slug}-${b.id}${suffix}.${req.format}`, picture));
    }
  }
  return { files };
}
