// Real thumbnails for a card's files and the Shelf: a small `data:image/jpeg;base64,...` (longest side about 160 px,
// at most `THUMB_MAX_BYTES`) so it travels inside the card, and so inside the sealed card a Member reads. Pictures are
// scaled with `sips`; the first page of a PDF, document or design file is rendered with `qlmanage -t` and then scaled
// the same way. Made off the request path (`peek` is sync and only reads the cache; `request` starts the work and
// calls `onReady` when a thumbnail is new), cached on disk keyed by path + mtime + size, best effort: a failure leaves
// the thumbnail absent and is not retried until the file changes. The tools are a port (`run`) so tests fake them.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const THUMB_SIDE = 160;
export const THUMB_MAX_BYTES = 12 * 1024;
const PARALLEL = 2;
const TOOL_TIMEOUT_MS = 20_000;
/** Qualities tried in turn until the picture fits `THUMB_MAX_BYTES`. */
const QUALITIES = [60, 45, 30, 20];

const PICTURE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".bmp", ".tif", ".tiff"]);
const DOCUMENT = new Set([
  ".pdf",
  ".psd",
  ".ai",
  ".doc",
  ".docx",
  ".pages",
  ".key",
  ".pptx",
  ".xlsx",
  ".numbers",
  ".rtf",
]);

/** Runs one macOS tool (`sips`, `qlmanage`); rejects when it fails. */
export type RunTool = (cmd: string, args: string[]) => Promise<void>;

export const defaultRunTool: RunTool = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: TOOL_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (error) =>
      error ? reject(error) : resolve(),
    );
  });

export interface ThumbsOptions {
  /** The cache folder (the daemon's support dir, `thumbs/`). */
  dir: string;
  run?: RunTool;
  /** A thumbnail is new for this file: the cards and the Shelf that name it are drawn again. */
  onReady?: (file: string) => void;
}

export class Thumbs {
  private readonly run: RunTool;
  private readonly memory = new Map<string, string>();
  private readonly failed = new Set<string>();
  private readonly inflight = new Set<string>();
  private readonly queue: Array<() => Promise<void>> = [];
  private running = 0;

  constructor(private readonly o: ThumbsOptions) {
    this.run = o.run ?? defaultRunTool;
  }

  /** Can a thumbnail be made for this file at all? */
  static eligible(file: string): boolean {
    const ext = path.extname(file).toLowerCase();
    return PICTURE.has(ext) || DOCUMENT.has(ext);
  }

  /** The cached thumbnail, or undefined; starts making one when there is none. Never waits. */
  get(file: string): string | undefined {
    if (!Thumbs.eligible(file)) return undefined;
    const key = this.keyOf(file);
    if (!key) return undefined;
    const hit = this.memory.get(key) ?? this.fromDisk(key);
    if (hit) return hit;
    if (!this.failed.has(key) && !this.inflight.has(key)) this.enqueue(file, key);
    return undefined;
  }

  /** Resolves when every thumbnail in progress is done (tests). */
  async idle(): Promise<void> {
    while (this.inflight.size > 0 || this.queue.length > 0 || this.running > 0) {
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  private keyOf(file: string): string | null {
    try {
      const st = fs.statSync(file);
      if (!st.isFile()) return null;
      return createHash("sha1")
        .update(`${path.resolve(file)}\0${Math.floor(st.mtimeMs)}\0${st.size}`)
        .digest("hex");
    } catch {
      return null;
    }
  }

  private cachePath(key: string): string {
    return path.join(this.o.dir, `${key}.txt`);
  }

  private fromDisk(key: string): string | undefined {
    try {
      const uri = fs.readFileSync(this.cachePath(key), "utf8");
      if (!uri.startsWith("data:image/jpeg;base64,")) return undefined;
      this.memory.set(key, uri);
      return uri;
    } catch {
      return undefined;
    }
  }

  private enqueue(file: string, key: string): void {
    this.inflight.add(key);
    this.queue.push(async () => {
      try {
        const uri = await this.make(file);
        if (uri) {
          this.memory.set(key, uri);
          try {
            fs.mkdirSync(this.o.dir, { recursive: true });
            fs.writeFileSync(this.cachePath(key), uri);
          } catch {
            // memory only
          }
          this.o.onReady?.(file);
        } else {
          this.failed.add(key);
        }
      } catch {
        this.failed.add(key);
      } finally {
        this.inflight.delete(key);
      }
    });
    this.pump();
  }

  private pump(): void {
    while (this.running < PARALLEL && this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.running += 1;
      void job().finally(() => {
        this.running -= 1;
        this.pump();
      });
    }
  }

  /** One thumbnail: the picture itself, or the first page a document renders, scaled and compressed to fit. */
  private async make(file: string): Promise<string | null> {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-thumb-"));
    try {
      let source = file;
      if (!PICTURE.has(path.extname(file).toLowerCase())) {
        await this.run("qlmanage", ["-t", "-s", String(THUMB_SIDE * 2), "-o", work, file]);
        const rendered = fs.readdirSync(work).find((n) => n.toLowerCase().endsWith(".png"));
        if (!rendered) return null;
        source = path.join(work, rendered);
      }
      for (const [i, quality] of QUALITIES.entries()) {
        const out = path.join(work, `thumb-${i}.jpg`);
        const side = i < 2 ? THUMB_SIDE : Math.round(THUMB_SIDE * 0.75);
        await this.run("sips", [
          "-Z",
          String(side),
          "-s",
          "format",
          "jpeg",
          "-s",
          "formatOptions",
          String(quality),
          source,
          "--out",
          out,
        ]);
        const bytes = fs.readFileSync(out);
        if (bytes.length > 0 && bytes.length <= THUMB_MAX_BYTES) {
          return `data:image/jpeg;base64,${bytes.toString("base64")}`;
        }
      }
      return null;
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
}
