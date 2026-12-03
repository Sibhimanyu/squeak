import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  SourceError,
  checkLiveUrl,
  isLocalUrl,
  pageFilePath,
  parseSource,
  relayable,
  safePageRel,
  scriptsAllowed,
  writePageFiles,
} from "./canvas-sources.js";
import {
  CanvasError,
  addArtboard,
  createCanvas,
  deleteArtboard,
  duplicateArtboard,
  packCanvasBundle,
  readCanvas,
  updateArtboard,
  validateCanvas,
} from "./canvases.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "canvas-src-"));

describe("artboard sources", () => {
  it("scripts run for pages and live artboards, never for designs", () => {
    expect(scriptsAllowed(undefined)).toBe(false);
    expect(scriptsAllowed({ type: "design" })).toBe(false);
    expect(scriptsAllowed({ type: "page", entry: "index.html" })).toBe(true);
    expect(scriptsAllowed({ type: "live", url: "http://localhost:3000" })).toBe(true);
    expect(relayable({ type: "live", url: "http://localhost:3000" })).toBe(false);
    expect(relayable({ type: "page", entry: "index.html" })).toBe(true);
  });

  it("a live artboard refuses a non-localhost address, and a port no Duck here started", () => {
    expect(isLocalUrl("http://localhost:5173/")).toBe(true);
    expect(isLocalUrl("http://127.0.0.1:3000")).toBe(true);
    expect(isLocalUrl("http://[::1]:3000")).toBe(true);
    for (const bad of [
      "https://example.com",
      "http://localhost.evil.com",
      `http://${"user"}:${"pw"}@localhost:3000`,
      "http://10.0.0.5:3000",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "localhost:3000",
    ]) {
      expect(isLocalUrl(bad), bad).toBe(false);
      expect(() => parseSource({ type: "live", url: bad }), bad).toThrow(SourceError);
    }
    expect(checkLiveUrl("http://localhost:3000", new Set([3000]))).toBe("http://localhost:3000");
    expect(() => checkLiveUrl("http://localhost:3001", new Set([3000]))).toThrow(/started/);
  });

  it("page file names stay inside the page folder", () => {
    expect(safePageRel("css/site.css")).toBe("css/site.css");
    for (const bad of ["../x.html", "/etc/passwd", "a/../../b", ".hidden", "a\\b", "", "a//b"]) {
      expect(() => safePageRel(bad), bad).toThrow(SourceError);
    }
  });

  it("a page keeps to its folder even through a symlink", () => {
    const root = tmp();
    const { path: dir } = createCanvas(root, "Site");
    addArtboard(dir, { name: "Home", files: { "index.html": "<h1>hi</h1>" }, width: 1280, height: 800 });
    const outside = tmp();
    fs.writeFileSync(path.join(outside, "secret.txt"), "s");
    fs.symlinkSync(outside, path.join(dir, "pages", "home", "link"));
    expect(() => pageFilePath(dir, "home", "link/secret.txt")).toThrow(/outside/);
  });
});

describe("page and live artboards in a canvas", () => {
  it("adds a page: files under pages/<id>, entry index.html, size is the viewport", () => {
    const { path: dir } = createCanvas(tmp(), "Site");
    const board = addArtboard(dir, {
      name: "Desktop",
      width: 1440,
      height: 900,
      files: { "index.html": "<script src=app.js></script>", "app.js": "1" },
    });
    expect(board.source).toEqual({ type: "page", entry: "index.html" });
    expect(fs.readFileSync(path.join(dir, "pages", board.id, "app.js"), "utf8")).toBe("1");
    const detail = readCanvas(dir);
    const got = detail.artboards.find((a) => a.id === board.id)!;
    expect(got.file).toBe(path.join(dir, "pages", board.id, "index.html"));
    expect(got).toMatchObject({ width: 1440, height: 900 });
    // The source survives a reload from canvas.json.
    expect(detail.canvas.artboards.find((a) => a.id === board.id)!.source).toEqual({
      type: "page",
      entry: "index.html",
    });
    // Updating the files replaces same-named ones and keeps the rest.
    updateArtboard(dir, board.id, { files: { "app.js": "2" } });
    expect(fs.readFileSync(path.join(dir, "pages", board.id, "app.js"), "utf8")).toBe("2");
    expect(fs.existsSync(path.join(dir, "pages", board.id, "index.html"))).toBe(true);
    expect(() => updateArtboard(dir, board.id, { html: "<p>x</p>" })).toThrow(/page/);
    // A copy brings its own page folder; deleting removes it.
    const copy = duplicateArtboard(dir, board.id);
    expect(fs.existsSync(path.join(dir, "pages", copy.id, "app.js"))).toBe(true);
    deleteArtboard(dir, board.id);
    expect(fs.existsSync(path.join(dir, "pages", board.id))).toBe(false);
  });

  it("needs an entry, and refuses an entry that is not among the files", () => {
    const { path: dir } = createCanvas(tmp(), "Site");
    expect(() => addArtboard(dir, { name: "A", files: { "a.txt": "x" } })).toThrow(CanvasError);
    expect(() => addArtboard(dir, { name: "A", files: { "index.html": "x" }, entry: "nope.html" })).toThrow(/entry/);
    expect(() => addArtboard(dir, { name: "A" })).toThrow(/required/);
  });

  it("a live artboard keeps its URL, refuses a remote one, and is left out of a shared bundle", () => {
    const { path: dir } = createCanvas(tmp(), "Dev");
    const live = addArtboard(dir, { name: "Phone", width: 390, height: 844, liveUrl: "http://localhost:5173/" });
    expect(readCanvas(dir).canvas.artboards.find((a) => a.id === live.id)!.source).toEqual({
      type: "live",
      url: "http://localhost:5173/",
    });
    expect(() => addArtboard(dir, { name: "Bad", liveUrl: "https://example.com" })).toThrow(/localhost/);
    const bundle = JSON.parse(packCanvasBundle(dir).toString());
    expect(JSON.stringify(bundle)).not.toContain("localhost");
    expect(bundle.canvas.artboards.map((a: { id: string }) => a.id)).toContain(live.id);
  });

  it("an older canvas.json with no sources is all designs; a bad source is refused", () => {
    const old = validateCanvas({
      version: 1,
      title: "t",
      artboards: [{ id: "a", name: "A", width: 100, height: 100 }],
    });
    expect(old.artboards[0]!.source).toBeUndefined();
    expect(() =>
      validateCanvas({
        version: 1,
        title: "t",
        artboards: [{ id: "a", name: "A", width: 100, height: 100, source: { type: "live", url: "https://x.com" } }],
      }),
    ).toThrow(CanvasError);
    expect(writePageFiles(createCanvas(tmp(), "x").path, "a", { "p.html": "x" })).toBe("p.html");
  });
});
