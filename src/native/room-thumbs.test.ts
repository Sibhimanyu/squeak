// Thumbnails through a fake tool: the real `sips` and `qlmanage` never run here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { THUMB_MAX_BYTES, Thumbs, type RunTool } from "./room-thumbs.js";

const dirs: string[] = [];
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "room-thumbs-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A fake `sips` (writes `bytes(quality)` to --out) and `qlmanage` (writes `<file>.png` into -o). */
function tools(bytes: (quality: number) => number = () => 500) {
  const calls: string[] = [];
  const run: RunTool = async (cmd, args) => {
    calls.push(cmd);
    if (cmd === "qlmanage") {
      const out = args[args.indexOf("-o") + 1]!;
      fs.writeFileSync(path.join(out, `${path.basename(args.at(-1)!)}.png`), "png");
    } else if (cmd === "sips") {
      const quality = Number(args[args.indexOf("formatOptions") + 1]);
      fs.writeFileSync(args[args.indexOf("--out") + 1]!, Buffer.alloc(bytes(quality), 7));
    } else throw new Error("unexpected tool");
  };
  return { run, calls };
}

describe("Thumbs", () => {
  it("makes a small data-URI off the request path, then serves it from the cache", async () => {
    const dir = tmp();
    const file = path.join(dir, "shot.png");
    fs.writeFileSync(file, "pixels");
    const t = tools();
    const ready: string[] = [];
    const thumbs = new Thumbs({ dir: path.join(dir, "cache"), run: t.run, onReady: (f) => ready.push(f) });
    expect(thumbs.get(file)).toBeUndefined(); // miss: starts the work, answers now
    await thumbs.idle();
    expect(ready).toEqual([file]);
    const uri = thumbs.get(file)!;
    expect(uri.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(t.calls).toEqual(["sips"]);
    // A new process (empty memory) reads the disk cache: no tool runs.
    const again = new Thumbs({ dir: path.join(dir, "cache"), run: t.run });
    expect(again.get(file)).toBe(uri);
    expect(t.calls).toEqual(["sips"]);
  });

  it("a changed file (mtime or size) is a miss", async () => {
    const dir = tmp();
    const file = path.join(dir, "shot.png");
    fs.writeFileSync(file, "pixels");
    const t = tools();
    const thumbs = new Thumbs({ dir: path.join(dir, "cache"), run: t.run });
    thumbs.get(file);
    await thumbs.idle();
    fs.writeFileSync(file, "different pixels");
    expect(thumbs.get(file)).toBeUndefined();
    await thumbs.idle();
    expect(t.calls).toEqual(["sips", "sips"]);
  });

  it("renders a document's first page with qlmanage, then scales it", async () => {
    const dir = tmp();
    const file = path.join(dir, "spec.pdf");
    fs.writeFileSync(file, "%PDF");
    const t = tools();
    const thumbs = new Thumbs({ dir: path.join(dir, "cache"), run: t.run });
    thumbs.get(file);
    await thumbs.idle();
    expect(t.calls).toEqual(["qlmanage", "sips"]);
    expect(thumbs.get(file)).toMatch(/^data:image\/jpeg;base64,/);
  });

  it("steps the quality down until it fits the budget, and gives up past it", async () => {
    const dir = tmp();
    const file = path.join(dir, "big.png");
    fs.writeFileSync(file, "pixels");
    const fits = tools((q) => (q <= 30 ? THUMB_MAX_BYTES : THUMB_MAX_BYTES + 1));
    const a = new Thumbs({ dir: path.join(dir, "a"), run: fits.run });
    a.get(file);
    await a.idle();
    expect(a.get(file)).toBeDefined();
    expect(fits.calls.length).toBe(3);
    const never = tools(() => THUMB_MAX_BYTES * 3);
    const b = new Thumbs({ dir: path.join(dir, "b"), run: never.run });
    b.get(file);
    await b.idle();
    expect(b.get(file)).toBeUndefined();
  });

  it("a failing tool leaves the thumbnail absent and is not retried until the file changes", async () => {
    const dir = tmp();
    const file = path.join(dir, "shot.png");
    fs.writeFileSync(file, "pixels");
    let n = 0;
    const thumbs = new Thumbs({
      dir: path.join(dir, "cache"),
      run: async () => {
        n += 1;
        throw new Error("sips: no such tool");
      },
    });
    expect(thumbs.get(file)).toBeUndefined();
    await thumbs.idle();
    expect(thumbs.get(file)).toBeUndefined();
    await thumbs.idle();
    expect(n).toBe(1);
  });

  it("ignores a gone file and a kind it cannot picture", () => {
    const dir = tmp();
    const t = tools();
    const thumbs = new Thumbs({ dir: path.join(dir, "cache"), run: t.run });
    expect(thumbs.get(path.join(dir, "gone.png"))).toBeUndefined();
    const txt = path.join(dir, "a.zip");
    fs.writeFileSync(txt, "x");
    expect(thumbs.get(txt)).toBeUndefined();
    expect(t.calls).toEqual([]);
  });
});
