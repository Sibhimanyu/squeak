import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  ExportError,
  NoRendererError,
  crc32,
  exportCanvas,
  exportDirOf,
  parseExportRequest,
  svgOf,
  zip,
  type CanvasRenderer,
} from "./canvas-export.js";
import { addArtboard, createCanvas, updateArtboard } from "./canvases.js";

const tmp = (): string => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "canvas-exp-")));

/** A fixture canvas: a design, a page and a live artboard, plus an asset. */
function fixture(): { root: string; dir: string } {
  const root = tmp();
  const { path: dir } = createCanvas(root, "Fixture Deck");
  updateArtboard(dir, "artboard-1", { html: "<p>one</p><img src='../assets/a.png'>" });
  fs.writeFileSync(path.join(dir, "assets", "a.png"), "PNGDATA");
  addArtboard(dir, {
    name: "Site",
    width: 1280,
    height: 800,
    files: { "index.html": "<h1>site</h1>", "css/s.css": "h1{}" },
  });
  addArtboard(dir, { name: "Dev", width: 390, height: 844, liveUrl: "http://localhost:5173/" });
  return { root, dir };
}

/** Reads the entries back out of a zip made by `zip`, checking each CRC. */
function unzip(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  const end = buf.length - 22;
  expect(buf.readUInt32LE(end)).toBe(0x06054b50);
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString();
    const lnlen = buf.readUInt16LE(off + 26);
    const data = inflateRawSync(buf.subarray(off + 30 + lnlen, off + 30 + lnlen + csize));
    expect(crc32(data)).toBe(crc);
    out[name] = data.toString();
    p += 46 + nlen;
  }
  return out;
}

const fake: CanvasRenderer & { jobs: string[] } = {
  jobs: [],
  async image(job) {
    this.jobs.push(`${job.artboard.id}@${job.scale}.${job.format}`);
    return Buffer.from(`${job.format}:${job.artboard.width * job.scale}x${job.artboard.height * job.scale}`);
  },
  async pdf(_dir, boards) {
    return Buffer.from(`pdf:${boards.map((b) => b.id).join(",")}`);
  },
};

describe("canvas export", () => {
  it("zip is a valid archive whose entries read back byte for byte", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
    const got = unzip(
      zip([
        { name: "a/b.txt", data: Buffer.from("hello hello hello") },
        { name: "c.txt", data: Buffer.alloc(0) },
      ]),
    );
    expect(got).toEqual({ "a/b.txt": "hello hello hello", "c.txt": "" });
  });

  it("html: the folder holds an index, each design and page with its files, the assets, and no live artboard", async () => {
    const { dir } = fixture();
    const res = await exportCanvas(dir, { format: "html" });
    const out = path.join(exportDirOf(dir), "fixture-deck-html");
    expect(exportDirOf(dir)).toBe(path.join(path.dirname(path.dirname(dir)), "exports", "fixture-deck"));
    expect(res.files.map((f) => path.relative(out, f.path)).sort()).toEqual([
      "artboards/artboard-1.html",
      "assets/a.png",
      "index.html",
      "pages/site/css/s.css",
      "pages/site/index.html",
    ]);
    const index = fs.readFileSync(path.join(out, "index.html"), "utf8");
    expect(index).toContain('href="artboards/artboard-1.html"');
    expect(index).toContain('href="pages/site/index.html"');
    expect(index).not.toContain("localhost");
    expect(fs.readFileSync(path.join(out, "assets", "a.png"), "utf8")).toBe("PNGDATA");
  });

  it("zip: one file with the same site under the canvas's name; a selection keeps only those artboards", async () => {
    const { dir } = fixture();
    const all = await exportCanvas(dir, { format: "zip" });
    expect(all.files).toHaveLength(1);
    const names = Object.keys(unzip(fs.readFileSync(all.files[0]!.path))).sort();
    expect(names).toContain("fixture-deck/index.html");
    expect(names).toContain("fixture-deck/pages/site/css/s.css");
    const one = await exportCanvas(dir, { format: "zip", artboards: ["site"] });
    const kept = unzip(fs.readFileSync(one.files[0]!.path));
    expect(Object.keys(kept)).not.toContain("fixture-deck/artboards/artboard-1.html");
    expect(Object.keys(kept)).toContain("fixture-deck/pages/site/index.html");
  });

  it("pictures: one file per artboard at the scale asked, named by artboard; svg embeds the picture; pdf is one file", async () => {
    const { dir } = fixture();
    fake.jobs.length = 0;
    const png = await exportCanvas(
      dir,
      { format: "png", artboards: ["artboard-1", "site"], scale: 2 },
      { renderer: fake },
    );
    expect(png.files.map((f) => f.name)).toEqual(["fixture-deck-artboard-1@2x.png", "fixture-deck-site@2x.png"]);
    expect(fs.readFileSync(png.files[1]!.path, "utf8")).toBe("png:2560x1600");
    const jpg = await exportCanvas(dir, { format: "jpg", artboards: ["dev"] }, { renderer: fake });
    expect(jpg.files.map((f) => f.name)).toEqual(["fixture-deck-dev.jpg"]);
    const svg = await exportCanvas(dir, { format: "svg", artboards: ["dev"], scale: 3 }, { renderer: fake });
    const text = fs.readFileSync(svg.files[0]!.path, "utf8");
    expect(text).toContain('width="390" height="844"');
    expect(text).toContain(Buffer.from("png:390x844").toString("base64"));
    const pdf = await exportCanvas(dir, { format: "pdf" }, { renderer: fake });
    expect(fs.readFileSync(pdf.files[0]!.path, "utf8")).toBe("pdf:artboard-1,site,dev");
    expect(svgOf(Buffer.from("x"), 10, 20).toString()).toContain('viewBox="0 0 10 20"');
  });

  it("refuses without a renderer, an unknown artboard, a bad scale or format", async () => {
    const { dir } = fixture();
    await expect(exportCanvas(dir, { format: "png" })).rejects.toBeInstanceOf(NoRendererError);
    await expect(exportCanvas(dir, { format: "html", artboards: ["nope"] })).rejects.toThrow(/No artboard nope/);
    expect(() => parseExportRequest({ format: "gif" })).toThrow(ExportError);
    expect(() => parseExportRequest({ format: "png", scale: 5 })).toThrow(/scale/);
    expect(() => parseExportRequest({ format: "png", scale: 0 })).toThrow(/scale/);
    expect(() => parseExportRequest({ format: "png", artboards: [1] })).toThrow(/artboards/);
    expect(parseExportRequest({ format: "png", scale: 2, artboards: ["a"] })).toEqual({
      format: "png",
      scale: 2,
      artboards: ["a"],
    });
  });
});
