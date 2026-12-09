import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {} from "./thread-context.js";
import {} from "./agent-tools.js";
import { Artifacts, artifactKindFromPath, scanArtifactFolder } from "./artifacts.js";
import {
  CanvasError,
  addArtboard,
  applyCanvasOp,
  artboardPath,
  createCanvas,
  deleteArtboard,
  isCanvasDir,
  listCanvasesIn,
  packCanvasBundle,
  readCanvas,
  reorderArtboards,
  resolveCanvasDir,
  updateArtboard,
  validateCanvas,
} from "./canvases.js";
import { composeForTest } from "../test-support/compose.js";
import { type NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import { type Runner, type RunnerHooks, type SessionRow } from "./types.js";
import { SourceError, checkLiveUrl, isLocalUrl, pageFilePath, parseSource } from "./canvas-sources.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are read loosely in tests */

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

describe("canvas format", () => {
  it("validates canvas.json and drops unknown fields", () => {
    const ok = validateCanvas({
      version: 1,
      title: " T ",
      kind: "deck",
      extra: 1,
      artboards: [{ id: "a", name: "A", width: 1920, height: 1080, background: "#fff", junk: 1 }],
    });
    expect(ok).toEqual({
      version: 1,
      title: "T",
      artboards: [{ id: "a", name: "A", width: 1920, height: 1080, background: "#fff" }],
    });
    expect(() => validateCanvas(null)).toThrow(CanvasError);
    expect(() => validateCanvas({ version: 2, title: "x", artboards: [] })).toThrow(/version/);
    expect(() =>
      validateCanvas({ version: 1, title: "x", artboards: [{ id: "../x", name: "n", width: 100, height: 100 }] }),
    ).toThrow(/bad id/);
    expect(() =>
      validateCanvas({ version: 1, title: "x", artboards: [{ id: "a", name: "n", width: 5, height: 100 }] }),
    ).toThrow(/width/);
    const dup = { id: "a", name: "n", width: 100, height: 100 };
    expect(() => validateCanvas({ version: 1, title: "x", artboards: [dup, dup] })).toThrow(/Duplicate/);
    // An older canvas.json with a kind loads with the kind dropped and the artboards kept.
    const old = validateCanvas({ version: 1, title: "x", kind: "deck", artboards: [dup] });
    expect(old).toEqual({ version: 1, title: "x", artboards: [dup] });
    expect("kind" in old).toBe(false);
  });
});

describe("canvas files", () => {
  it("creates a blank canvas with one artboard, at the given size when asked", () => {
    const root = tmp("canvas-new-");
    const made = createCanvas(root, "My canvas");
    expect(made.canvas.artboards).toHaveLength(1);
    expect([made.canvas.artboards[0]!.width, made.canvas.artboards[0]!.height]).toEqual([1920, 1080]);
    expect(made.canvas.artboards[0]!.id).toBe("artboard-1");
    expect(fs.readFileSync(made.artboards[0]!.file, "utf8")).toContain("width: 1920px; height: 1080px");
    expect(isCanvasDir(made.path)).toBe(true);
    const tall = createCanvas(root, "Tall", { width: 1080, height: 1350 });
    expect([tall.canvas.artboards[0]!.width, tall.canvas.artboards[0]!.height]).toEqual([1080, 1350]);
    expect(() => createCanvas(root, "Bad", { width: 3 })).toThrow(/width/);
  });

  it("adds, updates, reorders and deletes artboards", () => {
    const root = tmp("canvas-edit-");
    const { path: dir } = createCanvas(root, "Deck");
    const s2 = addArtboard(dir, { name: "Slide Two", html: "<p>2</p>" });
    expect(s2).toMatchObject({ id: "slide-two", width: 1920, height: 1080 });
    const s3 = addArtboard(dir, { name: "Slide Two", width: 800, height: 600, html: "<p>3</p>" });
    expect(s3.id).toBe("slide-two-2");
    expect(s3.width).toBe(800);
    // The next one inherits the last artboard's size.
    expect(addArtboard(dir, { name: "four", html: "x" })).toMatchObject({ width: 800, height: 600 });
    updateArtboard(dir, "slide-two", { html: "<p>new</p>", name: "Renamed", width: 1000 });
    const detail = readCanvas(dir);
    expect(detail.artboards.find((a) => a.id === "slide-two")).toMatchObject({
      name: "Renamed",
      width: 1000,
      height: 1080,
    });
    expect(fs.readFileSync(artboardPath(dir, "slide-two"), "utf8")).toBe("<p>new</p>");
    expect(reorderArtboards(dir, ["four", "artboard-1", "artboard-1", "nope"]).map((a) => a.id)).toEqual([
      "four",
      "artboard-1",
      "slide-two",
      "slide-two-2",
    ]);
    deleteArtboard(dir, "four");
    expect(readCanvas(dir).canvas.artboards.map((a) => a.id)).not.toContain("four");
    expect(fs.existsSync(artboardPath(dir, "four"))).toBe(false);
    expect(() => updateArtboard(dir, "ghost", { name: "x" })).toThrow(/No artboard/);
    expect(() => deleteArtboard(dir, "ghost")).toThrow(/No artboard/);
    expect(() => addArtboard(dir, { name: "big", width: 99999, html: "x" })).toThrow(/width/);
    expect(() => addArtboard(dir, { name: "huge", html: "x".repeat(1024 * 1024 + 1) })).toThrow(/1 MB/);
  });

  it("lists a folder's canvases newest first and skips broken ones", () => {
    const root = tmp("canvas-list-");
    const old = createCanvas(root, "Old");
    const fresh = createCanvas(root, "Fresh");
    fs.utimesSync(path.join(old.path, "canvas.json"), 1000, 1000);
    fs.utimesSync(path.join(old.path, "artboards", "artboard-1.html"), 1000, 1000);
    fs.mkdirSync(path.join(root, "canvases", "broken.canvas"));
    fs.mkdirSync(path.join(root, "canvases", "plain-folder"));
    const list = listCanvasesIn(root, { duckId: "d", branch: "b" });
    expect(list.map((c) => c.title)).toEqual(["Fresh", "Old"]);
    expect(list[0]).toMatchObject({ artboards: 1, duckId: "d", branch: "b", slug: "fresh" });
    expect(list[0]!.path).toBe(fresh.path);
    expect(listCanvasesIn(tmp("canvas-none-"))).toEqual([]);
  });

  it("resolves a canvas only inside the allowed roots, by real path", () => {
    const root = tmp("canvas-resolve-");
    const outside = tmp("canvas-outside-");
    const mine = createCanvas(root, "Mine");
    const theirs = createCanvas(outside, "Theirs");
    expect(resolveCanvasDir(mine.path, [root])).toBe(fs.realpathSync(mine.path));
    expect(() => resolveCanvasDir(theirs.path, [root])).toThrow(/outside/);
    expect(() => resolveCanvasDir("canvases/mine.canvas", [root])).toThrow(/full path/);
    expect(() => resolveCanvasDir(path.join(root, "canvases", "nope.canvas"), [root])).toThrow(/No such/);
    expect(() => resolveCanvasDir(path.join(root, "canvases"), [root])).toThrow(/not a canvas/);
    fs.symlinkSync(theirs.path, path.join(root, "canvases", "link.canvas"));
    expect(() => resolveCanvasDir(path.join(root, "canvases", "link.canvas"), [root])).toThrow(/outside/);
  });
});

describe("canvas structure", () => {
  it("applies list operations: add, rename, duplicate, reorder, resize, delete", () => {
    const root = tmp("canvas-op-");
    const { path: dir } = createCanvas(root, "Poster", { width: 1080, height: 1350 });
    let d = applyCanvasOp(dir, { op: "add", name: "Wide", width: 1600, height: 900 });
    expect(d.canvas.artboards.map((a) => [a.id, a.width, a.height])).toEqual([
      ["artboard-1", 1080, 1350],
      ["wide", 1600, 900],
    ]);
    // A new artboard is a blank page of its own size.
    expect(fs.readFileSync(artboardPath(dir, "wide"), "utf8")).toContain("width: 1600px");
    d = applyCanvasOp(dir, { op: "add" });
    expect(d.canvas.artboards[2]).toMatchObject({ name: "Artboard 3", width: 1600 });
    d = applyCanvasOp(dir, { op: "rename", id: "wide", name: "Banner" });
    expect(d.canvas.artboards[1]!.name).toBe("Banner");
    d = applyCanvasOp(dir, { op: "resize", id: "wide", width: 1200, height: 628 });
    expect(d.canvas.artboards[1]).toMatchObject({ width: 1200, height: 628 });
    d = applyCanvasOp(dir, { op: "duplicate", id: "artboard-1" });
    expect(d.canvas.artboards.map((a) => a.id)).toEqual(["artboard-1", "artboard-1-copy", "wide", "artboard-3"]);
    d = applyCanvasOp(dir, { op: "reorder", order: ["wide", "artboard-1"] });
    expect(d.canvas.artboards.map((a) => a.id)).toEqual(["wide", "artboard-1", "artboard-1-copy", "artboard-3"]);
    d = applyCanvasOp(dir, { op: "delete", id: "artboard-1-copy" });
    expect(d.canvas.artboards.map((a) => a.id)).toEqual(["wide", "artboard-1", "artboard-3"]);
    expect(() => applyCanvasOp(dir, { op: "explode" })).toThrow(/Unknown/);
    expect(() => applyCanvasOp(dir, { op: "reorder", order: "x" })).toThrow(/order/);
    expect(() => applyCanvasOp(dir, { op: "rename", id: "ghost", name: "x" })).toThrow(/No artboard/);
    expect(() => applyCanvasOp(dir, { op: "resize", id: "wide", width: 1, height: 1 })).toThrow(/width/);
  });

  it("packs a canvas into one bundle: artboards and images, never links, dot files or past the cap", () => {
    const root = tmp("canvas-bundle-");
    const { path: dir } = createCanvas(root, "Deck");
    updateArtboard(dir, "artboard-1", { html: "<img src='../assets/a.png'>" });
    fs.writeFileSync(path.join(dir, "assets", "a.png"), Buffer.from([1, 2, 3]));
    fs.writeFileSync(path.join(dir, "assets", ".secret"), "no");
    const outside = tmp("canvas-bundle-out-");
    fs.writeFileSync(path.join(outside, "x.png"), "private");
    fs.symlinkSync(path.join(outside, "x.png"), path.join(dir, "assets", "link.png"));
    const bundle = JSON.parse(packCanvasBundle(dir).toString("utf8"));
    expect(bundle).toMatchObject({ format: "squeak-canvas-bundle", version: 1 });
    expect(bundle.canvas.artboards[0].id).toBe("artboard-1");
    expect(bundle.artboards["artboard-1"]).toContain("a.png");
    expect(Object.keys(bundle.assets)).toEqual(["a.png"]);
    expect(Buffer.from(bundle.assets["a.png"], "base64")).toEqual(Buffer.from([1, 2, 3]));
    expect(() => packCanvasBundle(dir, 20)).toThrow(/too large/);
  });
});

describe("canvases a remote member may be handed", () => {
  it("shares a canvas folder as an output, never one a private chat showed or outside the pond", () => {
    const store = new NativeStore(":memory:");
    const root = tmp("canvas-share-");
    const project = store.createProject({ name: "app", rootPath: root, defaultBranch: "main", kind: "folder" });
    const made = createCanvas(root, "Launch");
    const svc = new Artifacts({ store });
    const got = svc.shareable(project.id, new Set());
    expect(got.map((a) => `${a.name}:${a.kind}`)).toEqual(["launch.canvas:canvas"]);
    expect(got[0]!.path).toBe(path.resolve(made.path));
    expect(got[0]!.id).toMatch(/^[a-f0-9]{16}$/);
    // shown from outside the pond folders: not handed over
    const stray = createCanvas(tmp("canvas-share-out-"), "Stray");
    store.recordShownArtifact({ projectId: project.id, path: stray.path, sessionId: "s", duckId: null, at: 9 });
    expect(svc.shareable(project.id, new Set()).map((a) => a.name)).toEqual(["launch.canvas"]);
  });
});

describe("canvases as artifacts", () => {
  it("lists a canvas folder as one artifact of kind canvas", () => {
    const root = tmp("canvas-art-");
    createCanvas(root, "Deck");
    fs.writeFileSync(path.join(root, "pic.png"), "x");
    const found = scanArtifactFolder({ root });
    expect(found.map((a) => `${a.name}:${a.kind}`).sort()).toEqual(["deck.canvas:canvas", "pic.png:image"]);
    expect(artifactKindFromPath("/x/deck.canvas")).toBe("canvas");
  });
});

// ------------------------------------------------------------------------------------------------ over HTTP

interface Harness {
  base: string;
  token: string;
  store: NativeStore;
  dir: string;
  server: NativeServer;
}

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!();
});

async function start(): Promise<Harness> {
  const dir = tmp("canvas-http-");
  const tokenPath = path.join(dir, "hook-token");
  const { store, host, server } = composeForTest({
    dir,
    tokenPath,
    heartbeatMs: 50,
    host: {
      runnerFactory: (_s: SessionRow, h: RunnerHooks): Runner => ({
        canSteer: false,
        send: async () => h.onStatus("working"),
        steer: async () => false,
        interrupt: async () => {},
        setPermissionMode: async () => {},
        close: async () => {},
      }),
    },
    workspaces: { squeakRoot: path.join(dir, "ws") },
  });
  const port = await server.start();
  open.push(async () => {
    await server.stop();
    await host.stop();
  });
  return { base: `http://127.0.0.1:${port}`, token: fs.readFileSync(tokenPath, "utf8").trim(), store, dir, server };
}

async function call(h: Harness, method: string, url: string, body?: unknown, token: string | null = h.token) {
  const res = await fetch(h.base + url, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { "x-squeak-token": token } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
}

const pond = (h: Harness) => {
  const root = tmp("canvas-pond-");
  return {
    root,
    project: h.store.createProject({ name: "app", rootPath: root, defaultBranch: "main", kind: "folder" }),
  };
};

const mcp = async (h: Harness, sessionId: string, name: string, args: Record<string, unknown>) => {
  const ep = h.server.mcpEndpoint(sessionId)!;
  const res = await fetch(ep.url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ep.token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return ((await res.json()) as any).result as { content: { text: string }[]; isError?: boolean };
};

describe("canvas routes", () => {
  it("creates, lists and reads a canvas; gated by the token with no CORS header", async () => {
    const h = await start();
    const { project } = pond(h);
    const url = `/native/projects/${project.id}/canvases`;
    expect((await call(h, "GET", url, undefined, null)).status).toBe(401);
    expect((await call(h, "GET", url)).json.canvases).toEqual([]);
    const made = await call(h, "POST", url, { title: "Launch", kind: "artboard-1", width: 1080, height: 1350 });
    expect(made.status).toBe(201);
    expect(made.json.canvas).toMatchObject({ title: "Launch", artboards: 1 });
    expect(made.json.canvas.kind).toBeUndefined();
    expect(made.headers.get("access-control-allow-origin")).toBeNull();
    const list = (await call(h, "GET", url)).json.canvases;
    expect(list).toHaveLength(1);
    const detail = await call(h, "GET", `/native/canvases?path=${encodeURIComponent(list[0].path)}`);
    expect(detail.status).toBe(200);
    expect(detail.json.canvas.artboards[0]).toMatchObject({ width: 1080, height: 1350 });
    expect(detail.json.artboards[0].file).toContain("artboards");
    expect((await call(h, "POST", url, { width: 1080 })).status).toBe(400);
    expect((await call(h, "POST", url, { title: "x", width: 3 })).status).toBe(400);
    expect((await call(h, "GET", "/native/projects/nope/canvases")).status).toBe(404);
  });

  it("refuses a canvas outside every pond and a missing path", async () => {
    const h = await start();
    pond(h);
    const stray = createCanvas(tmp("canvas-stray-"), "Stray");
    expect((await call(h, "GET", `/native/canvases?path=${encodeURIComponent(stray.path)}`)).status).toBe(404);
    expect((await call(h, "GET", "/native/canvases")).status).toBe(400);
  });

  it("exports over the route: html lands in the pond, a bad format is 400, no token is 401", async () => {
    const h = await start();
    const { project } = pond(h);
    const made = await call(h, "POST", `/native/projects/${project.id}/canvases`, { title: "Out" });
    const dir = made.json.canvas.path as string;
    const url = `/native/canvases/export?path=${encodeURIComponent(dir)}`;
    expect((await call(h, "POST", url, { format: "html" }, null)).status).toBe(401);
    expect((await call(h, "POST", url, { format: "gif" })).status).toBe(400);
    expect((await call(h, "POST", url, { format: "png" })).status).toBe(400);
    const ok = await call(h, "POST", url, { format: "html" });
    expect(ok.status).toBe(200);
    expect(ok.json.files.map((f: any) => f.name)).toContain("out-html/index.html");
    expect(ok.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("applies list operations by POST (no whole-HTML save route); token-gated, no CORS, inside ponds only", async () => {
    const h = await start();
    const { project } = pond(h);
    const made = await call(h, "POST", `/native/projects/${project.id}/canvases`, { title: "Edit" });
    const dir = made.json.canvas.path as string;
    const q = (extra = "") => `?path=${encodeURIComponent(dir)}${extra}`;
    expect((await call(h, "PUT", `/native/canvases/artboard${q("&id=artboard-1")}`, { html: "x" })).status).toBe(404);
    const added = await call(h, "POST", `/native/canvases/manage${q()}`, { op: "add", name: "Two" });
    expect(added.status).toBe(200);
    expect(added.json.canvas.artboards.map((a: any) => a.id)).toEqual(["artboard-1", "two"]);
    expect((await call(h, "POST", `/native/canvases/manage${q()}`, { op: "nope" })).status).toBe(400);
    expect((await call(h, "POST", `/native/canvases/manage${q()}`, { op: "add" }, null)).status).toBe(401);
  });

  it("streams hello, then changed when an artboard is written", async () => {
    const h = await start();
    const { project } = pond(h);
    const made = await call(h, "POST", `/native/projects/${project.id}/canvases`, { title: "Live" });
    const dir = made.json.canvas.path as string;
    const events: string[] = [];
    const req = http.get(
      `${h.base}/native/canvases/stream?path=${encodeURIComponent(dir)}`,
      { headers: { "x-squeak-token": h.token } },
      (res) => {
        res.setEncoding("utf8");
        res.on("data", (c: string) => {
          for (const m of c.matchAll(/^event: (\w+)/gm)) events.push(m[1]!);
        });
      },
    );
    open.push(async () => void req.destroy());
    const waitFor = async (ok: () => boolean) => {
      const end = Date.now() + 4000;
      while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
    };
    await waitFor(() => events.includes("hello"));
    await new Promise((r) => setTimeout(r, 300));
    updateArtboard(dir, "artboard-1", { html: "<p>changed</p>" });
    await waitFor(() => events.includes("changed"));
    expect(events).toContain("changed");
    expect((await call(h, "GET", "/native/canvases/stream", undefined, null)).status).toBe(401);
  });
});

describe("canvas tools", () => {
  it("creates, adds, updates and opens a canvas in the chat's folder", async () => {
    const h = await start();
    const cwd = tmp("canvas-chat-");
    const s = h.store.createSession({ cwd, agent: "claude", model: "sonnet", permissionMode: "default", title: "A" });
    const created = await mcp(h, s.id, "canvas_create", { title: "Pitch" });
    expect(created.isError).toBeFalsy();
    const dir = path.join(fs.realpathSync(cwd), "canvases", "pitch.canvas");
    expect(created.content[0]!.text).toContain("pitch.canvas");
    expect(isCanvasDir(dir)).toBe(true);
    const added = await mcp(h, s.id, "canvas_add_artboard", {
      canvas: "pitch",
      name: "Agenda",
      html: "<h1>Agenda</h1>",
    });
    expect(added.content[0]!.text).toMatch(/agenda \(1920x1080\)/);
    const upd = await mcp(h, s.id, "canvas_update_artboard", {
      canvas: "pitch.canvas",
      id: "agenda",
      html: "<h1>2</h1>",
      width: 1280,
      height: 720,
    });
    expect(upd.content[0]!.text).toMatch(/1280x720/);
    expect(fs.readFileSync(artboardPath(dir, "agenda"), "utf8")).toBe("<h1>2</h1>");
    const opened = await mcp(h, s.id, "show", { path: dir });
    expect(opened.isError).toBeFalsy();
    const ev = h.store.messagesAfter(s.id).find((m) => m.kind === "squeak/show");
    expect((ev!.payload as any).relative).toBe(path.join("canvases", "pitch.canvas"));
    expect((ev!.payload as any).title).toBe("Pitch");
    // A short name works too, with no file path.
    expect((await mcp(h, s.id, "show", { path: "pitch" })).isError).toBeFalsy();
  });

  it("exports a canvas as a zip into the pond's exports folder, and says picture formats need the renderer", async () => {
    const h = await start();
    const cwd = tmp("canvas-chat3-");
    const s = h.store.createSession({ cwd, agent: "claude", model: "sonnet", permissionMode: "default", title: "A" });
    await mcp(h, s.id, "canvas_create", { title: "Pitch" });
    const page = await mcp(h, s.id, "canvas_add_artboard", {
      canvas: "pitch",
      name: "Site",
      files: { "index.html": "<h1>x</h1>" },
      width: 800,
      height: 600,
    });
    expect(page.isError).toBeFalsy();
    const done = await mcp(h, s.id, "canvas_export", { canvas: "pitch", format: "zip" });
    expect(done.isError).toBeFalsy();
    const zipPath = path.join(fs.realpathSync(cwd), "exports", "pitch", "pitch.zip");
    expect(done.content[0]!.text).toContain(zipPath);
    expect(fs.existsSync(zipPath)).toBe(true);
    const png = await mcp(h, s.id, "canvas_export", { canvas: "pitch", format: "png" });
    expect(png.isError).toBe(true);
    expect(png.content[0]!.text).toMatch(/renderer/);
    expect((await mcp(h, s.id, "canvas_export", { canvas: "pitch", format: "gif" })).isError).toBe(true);
  });
});

const sourceTmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "canvas-src-"));

describe("artboard sources", () => {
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

  it("a page keeps to its folder even through a symlink", () => {
    const root = sourceTmp();
    const { path: dir } = createCanvas(root, "Site");
    addArtboard(dir, { name: "Home", files: { "index.html": "<h1>hi</h1>" }, width: 1280, height: 800 });
    const outside = sourceTmp();
    fs.writeFileSync(path.join(outside, "secret.txt"), "s");
    fs.symlinkSync(outside, path.join(dir, "pages", "home", "link"));
    expect(() => pageFilePath(dir, "home", "link/secret.txt")).toThrow(/outside/);
  });
});

describe("page and live artboards in a canvas", () => {
  it("a live artboard keeps its URL, refuses a remote one, and is left out of a shared bundle", () => {
    const { path: dir } = createCanvas(sourceTmp(), "Dev");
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
});
