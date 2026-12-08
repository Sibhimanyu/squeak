#!/usr/bin/env node
// Renders one PNG per Duck colour from the brand duck (website/assets/duck-brand.svg): 256x256, white ground,
// named duck-<colour>.png. Only the body and wing fills are tinted (palette colour, wing a shade darker); the
// shape, beak, contour and eye are the brand artwork untouched. Needs macOS (CoreSVG through swift).
// Usage: node scripts/render-duck-colours.mjs <output-dir>
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] && resolve(process.argv[2]);
if (!out) {
  console.error("usage: render-duck-colours.mjs <output-dir>");
  process.exit(2);
}
mkdirSync(out, { recursive: true });

// Same palette and hsb as src/shared/duck-colour.ts (hue per colour; light rendering 0.70 / 0.80).
const PALETTE = [
  ["red", 355],
  ["coral", 10],
  ["lime", 95],
  ["green", 140],
  ["teal", 175],
  ["cyan", 195],
  ["blue", 220],
  ["indigo", 245],
  ["violet", 270],
  ["purple", 295],
  ["pink", 325],
];
function hex(hue, s, v) {
  const h = (((hue % 360) + 360) % 360) / 60;
  const c = v * s,
    x = c * (1 - Math.abs((h % 2) - 1)),
    m = v - c;
  const rgb = [
    [c, x, 0],
    [x, c, 0],
    [0, c, x],
    [0, x, c],
    [x, 0, c],
    [c, 0, x],
  ][Math.min(5, Math.trunc(h))];
  return (
    "#" +
    rgb
      .map((n) =>
        Math.round((n + m) * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
      .toUpperCase()
  );
}

const svg = readFileSync(join(here, "..", "website", "assets", "duck-brand.svg"), "utf8");
const work = mkdtempSync(join(tmpdir(), "duck-colours-"));
for (const [name, hue] of PALETTE) {
  const tinted = svg
    .replace('id="full-yellow" fill="#FFDA1A"', `id="full-yellow" fill="${hex(hue, 0.7, 0.8)}"`)
    .replace('id="full-wing" fill="#FFC812"', `id="full-wing" fill="${hex(hue, 0.78, 0.68)}"`);
  if (tinted === svg) throw new Error("brand svg fills changed");
  writeFileSync(join(work, `duck-${name}.svg`), tinted);
}

const swift = `
import AppKit
let dir = CommandLine.arguments[1], out = CommandLine.arguments[2]
let size = 256, inset = 24.0
for f in try! FileManager.default.contentsOfDirectory(atPath: dir).sorted() where f.hasSuffix(".svg") {
  guard let img = NSImage(contentsOfFile: dir + "/" + f) else { fatalError("cannot load " + f) }
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8,
    samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  NSColor.white.setFill(); NSRect(x: 0, y: 0, width: size, height: size).fill()
  let box = Double(size) - inset * 2, w = img.size.width, h = img.size.height, k = min(box / w, box / h)
  let r = NSRect(x: (Double(size) - w * k) / 2, y: (Double(size) - h * k) / 2, width: w * k, height: h * k)
  img.draw(in: r, from: .zero, operation: .sourceOver, fraction: 1)
  NSGraphicsContext.restoreGraphicsState()
  try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out + "/" + f.replacingOccurrences(of: ".svg", with: ".png")))
}
`;
const script = join(work, "render.swift");
writeFileSync(script, swift);
execFileSync("swift", [script, work, out], { stdio: "inherit" });
console.log(`wrote ${PALETTE.length} duck PNGs to ${out}`);
