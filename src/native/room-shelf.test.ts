import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { createCanvas } from "./canvases.js";
import { artifactWireId } from "./artifacts.js";
import {
  artifactsOfTask,
  buildShelf,
  ownerOf,
  readShown,
  SHELF_MAX,
  type ShelfTask,
  type ShownFile,
} from "./room-shelf.js";

const T0 = 1_700_000_000_000;

const task = (over: Partial<ShelfTask> & { id: string }): ShelfTask => ({
  title: "Fix the footer",
  sessionId: "s1",
  createdAt: T0,
  updatedAt: T0 + 60_000,
  ...over,
});

const file = (id: string, kind: "canvas" | "screenshot" | "design", at: number, sessionId = "s1"): ShownFile => ({
  artifact: { id, kind, title: id, openPath: `/Users/sam/app/${id}` },
  sessionId,
  at,
});

describe("buildShelf", () => {
  it("lists files, PRs and releases newest first, each linked to its card", () => {
    const tasks = [
      task({
        id: "t1",
        pr: { number: 214, url: "https://github.com/example/squeak/pull/214" },
        release: { version: "0.2.55", url: "" },
      }),
      task({ id: "t2", sessionId: "s2", createdAt: T0 + 100_000, updatedAt: T0 + 200_000 }),
    ];
    const shelf = buildShelf(
      [file("canvas-a", "canvas", T0 + 10_000), file("shot-b", "screenshot", T0 + 150_000, "s2")],
      tasks,
    );
    expect(shelf).toEqual([
      { id: "shot-b", kind: "screenshot", title: "shot-b", cardId: "t2", at: T0 + 150_000 },
      {
        id: "pr:t1",
        kind: "pr",
        title: "PR #214: Fix the footer",
        url: "https://github.com/example/squeak/pull/214",
        cardId: "t1",
        at: T0 + 60_000,
      },
      { id: "release:t1", kind: "release", title: "Released 0.2.55", cardId: "t1", at: T0 + 60_000 },
      { id: "canvas-a", kind: "canvas", title: "canvas-a", cardId: "t1", at: T0 + 10_000 },
    ]);
  });

  it("caps at 40, keeps the newest, and leaves out design files and files no Task owns", () => {
    const files = Array.from({ length: 60 }, (_, i) =>
      file(`f${String(i).padStart(2, "0")}`, "screenshot", T0 + 1000 + i),
    );
    const shelf = buildShelf(
      [...files, file("psd", "design", T0 + 99_999), file("orphan", "canvas", T0 + 5000, "nobody")],
      [task({ id: "t1", updatedAt: T0 })],
    );
    expect(shelf).toHaveLength(SHELF_MAX);
    expect(shelf[0]!.id).toBe("f59");
    expect(shelf.at(-1)!.id).toBe("f20");
    expect(shelf.some((i) => i.id === "psd" || i.id === "orphan")).toBe(false);
  });

  it("is empty with nothing made", () => {
    expect(buildShelf([], [task({ id: "t1" })])).toEqual([]);
  });
});

describe("ownerOf and artifactsOfTask", () => {
  it("a file belongs to the newest Task of its chat made at or before it was shown", () => {
    const tasks = [task({ id: "a" }), task({ id: "b", createdAt: T0 + 1000 }), task({ id: "c", sessionId: "s9" })];
    expect(ownerOf(file("x", "canvas", T0 + 500), tasks)?.id).toBe("a");
    expect(ownerOf(file("x", "canvas", T0 + 2000), tasks)?.id).toBe("b");
    expect(ownerOf(file("x", "canvas", T0 - 1), tasks)).toBeUndefined();
    expect(
      artifactsOfTask("b", [file("x", "canvas", T0 + 2000), file("y", "design", T0 + 500)], tasks).map((a) => a.id),
    ).toEqual(["x"]);
  });
});

describe("readShown", () => {
  it("reads canvases, images and design files that exist; skips gone files and other kinds", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shelf-"));
    const canvas = createCanvas(dir, "Footer options");
    const png = path.join(dir, "shot.png");
    const psd = path.join(dir, "mock.psd");
    const ts = path.join(dir, "code.ts");
    for (const f of [png, psd, ts]) fs.writeFileSync(f, "x");
    const row = (p: string, at: number) => ({
      projectId: "p",
      path: p,
      duckId: null,
      sessionId: "s1",
      branch: null,
      at,
    });
    const out = readShown([
      row(png, 5),
      row(canvas.path, 4),
      row(psd, 3),
      row(ts, 2),
      row(path.join(dir, "gone.png"), 1),
      row(png, 0), // shown twice: once
    ]);
    expect(out.map((f) => [f.artifact.kind, f.artifact.title])).toEqual([
      ["screenshot", "shot"],
      ["canvas", "Footer options"],
      ["design", "mock"],
    ]);
    expect(out[0]!.artifact).toMatchObject({ id: artifactWireId(png), openPath: png });
  });
});

// The Swift side decodes room-v3/shelf.json, written by the real builder: `UPDATE_FIXTURES=1 npx vitest run src/native/room-shelf.test.ts`.
describe("shelf fixture", () => {
  it("matches the checked-in file the Mac decodes", () => {
    const tasks = [
      task({
        id: "task-footer",
        title: "Fix the footer cutoff",
        pr: { number: 214, url: "https://github.com/example/squeak/pull/214" },
      }),
      task({
        id: "task-release",
        title: "Release 0.2.55",
        sessionId: "s2",
        createdAt: T0 + 120_000,
        updatedAt: T0 + 300_000,
        release: { version: "0.2.55", url: "https://github.com/example/squeak/releases/tag/v0.2.55" },
      }),
    ];
    const shelf = buildShelf(
      [file("a1b2c3d4e5f60718", "canvas", T0 + 30_000), file("0718a1b2c3d4e5f6", "screenshot", T0 + 45_000)],
      tasks,
    );
    const target = path.join(process.cwd(), "macos/Tests/SqueakMacCoreTests/Fixtures/room-v3/shelf.json");
    const text = `${JSON.stringify({ shelf }, null, 2)}\n`;
    if (process.env.UPDATE_FIXTURES === "1") fs.writeFileSync(target, text);
    expect(fs.readFileSync(target, "utf8")).toBe(text);
    expect(shelf.map((i) => i.kind)).toEqual(["release", "pr", "screenshot", "canvas"]);
  });
});
