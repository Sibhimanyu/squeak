import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { AgentTools } from "./agent-tools.js";
import { newestClaude } from "./chat-starter.js";
import { decodeRgbaPng, encodeRgbaPng, trimTransparentMargins } from "./icon-trim.js";
import { LIMITS } from "./limits.js";
import { PrefsError, ProjectPrefs, readLabels } from "./project-prefs.js";
import { NativeStore } from "./store.js";
import { composeForTest } from "../test-support/compose.js";

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(40, 1)]);
const encode = async (b: Buffer): Promise<Buffer | null> => (b.length > 8 ? PNG : null);

describe("labels", () => {
  it("trims, dedupes ignoring case, and enforces limits", () => {
    expect(readLabels([" Work ", "work", "Home"])).toEqual(["Work", "Home"]);
    expect(() => readLabels([""])).toThrow(PrefsError);
    expect(() => readLabels(["x".repeat(25)])).toThrow(PrefsError);
    expect(() => readLabels(Array.from({ length: 9 }, (_, i) => `l${i}`))).toThrow(PrefsError);
    expect(() => readLabels("a")).toThrow(PrefsError);
  });
});

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "prefs-"));
  dirs.push(d);
  return d;
};

describe("ProjectPrefs", () => {
  it("keeps hidden and labels, counts labels, drops empty entries", () => {
    const p = new ProjectPrefs(tmp(), encode);
    p.patch("a", { labels: ["Work", "Mac"] });
    p.patch("b", { labels: ["work"], hidden: true });
    expect(p.get("b")).toEqual({ hidden: true, labels: ["work"] });
    expect(p.labels()).toEqual([
      { label: "Mac", count: 1 },
      { label: "Work", count: 2 },
    ]);
    p.patch("b", { hidden: false, labels: [] });
    expect(p.labels()).toHaveLength(2);
    expect(() => p.patch("a", { bogus: 1 })).toThrow(PrefsError);
    expect(() => p.patch("a", {})).toThrow(PrefsError);
    expect(() => p.patch("a", { hidden: "yes" })).toThrow(PrefsError);
  });

  it("stores, replaces and clears an icon after checking it", async () => {
    const p = new ProjectPrefs(tmp(), encode);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);
    await p.setIcon("a", `data:image/jpeg;base64,${jpeg.toString("base64")}`);
    expect(p.iconPng("a")).toEqual(PNG);
    expect(p.iconUpdatedAt("a")).toBeTypeOf("number");
    await expect(p.setIcon("a", Buffer.from("not an image at all"))).rejects.toThrow(PrefsError);
    await expect(p.setIcon("a", Buffer.alloc(600 * 1024, 1))).rejects.toMatchObject({ status: 413 });
    await expect(p.setIcon("a", "data:text/plain;base64,AAAA")).rejects.toThrow(PrefsError);
    p.clearIcon("a");
    expect(p.iconPng("a")).toBeNull();
  });
});

describe("routes", () => {
  it("lists, patches, serves the icon and counts labels", async () => {
    const dir = tmp();
    const tokenPath = path.join(dir, "token");
    const { store, server } = composeForTest({
      dir,
      tokenPath,
      routines: false,
      iconEncoder: encode,
      host: {
        runnerFactory: () => ({ canSteer: false, send: async () => {}, close: async () => {} }) as never,
      },
      workspaces: { squeakRoot: path.join(dir, "ws") },
    });
    const port = await server.start();
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const call = (
      method: string,
      url: string,
      body?: unknown,
      type = "application/json",
    ): Promise<{ status: number; body: Buffer }> =>
      new Promise((resolve, reject) => {
        const data = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
        const r = http.request(
          { host: "127.0.0.1", port, path: url, method, headers: { "x-squeak-token": token, "content-type": type } },
          (res) => {
            const c: Buffer[] = [];
            res.on("data", (d: Buffer) => c.push(d));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(c) }));
          },
        );
        r.on("error", reject);
        r.end(data);
      });
    try {
      const project = store.createProject({ name: "p", rootPath: "/tmp/p", defaultBranch: "main" });
      const base = `/native/projects/${project.id}`;
      expect((await call("PATCH", `${base}/prefs`, { hidden: true, labels: ["Work"] })).status).toBe(200);
      expect((await call("PATCH", `${base}/prefs`, { nope: 1 })).status).toBe(400);
      expect((await call("GET", `${base}/icon`)).status).toBe(404);
      expect((await call("PUT", `${base}/icon`, PNG, "image/png")).status).toBe(200);
      const list = JSON.parse((await call("GET", "/native/projects")).body.toString()) as {
        projects: Record<string, unknown>[];
      };
      expect(list.projects[0]).toMatchObject({ hidden: true, labels: ["Work"], iconUrl: base + "/icon" });
      expect((await call("GET", `${base}/icon`)).body).toEqual(PNG);
      expect(JSON.parse((await call("GET", "/native/labels")).body.toString())).toEqual({
        labels: [{ label: "Work", count: 1 }],
      });
      expect((await call("DELETE", `${base}/icon`)).status).toBe(200);
      expect((await call("GET", `${base}/icon`)).status).toBe(404);

      const order = async (m: string, b?: unknown) => {
        const r = await call(m, "/native/pond-order", b);
        return { status: r.status, json: JSON.parse(r.body.toString()) as unknown };
      };
      expect(await order("GET")).toEqual({ status: 200, json: { mode: "recent", order: [] } });
      expect(await order("PUT", { mode: "manual", order: ["Repo", project.id, "gone"] })).toEqual({
        status: 200,
        json: { mode: "manual", order: ["Repo", project.id, "gone"] },
      });
      expect((await order("PUT", { order: ["a", "a"] })).status).toBe(400);
      expect((await order("PUT", { order: [""] })).status).toBe(400);
      expect((await order("PUT", { order: ["x".repeat(201)] })).status).toBe(400);
      expect((await order("PUT", { order: Array.from({ length: 501 }, (_, i) => `k${i}`) })).status).toBe(400);
      expect((await order("PUT", { mode: "sideways" })).status).toBe(400);
      expect((await order("PUT", { nope: 1 })).status).toBe(400);
      expect((await order("PUT", {})).status).toBe(400);
      expect((await order("GET")).json).toEqual({ mode: "manual", order: ["Repo", project.id, "gone"] });
      expect((await call("GET", "/native/labels")).status).toBe(200);
      expect((await call("DELETE", base)).status).toBe(200);
      expect((await order("GET")).json).toEqual({ mode: "manual", order: ["Repo", "gone"] });
    } finally {
      await server.stop();
    }
  });

  it("writes and reads model setup per Pond and updates defaultsFor", async () => {
    const dir = tmp();
    const tokenPath = path.join(dir, "token");
    const { server, host, workspaces, starter } = composeForTest({
      dir,
      tokenPath,
      routines: false,
      workspaces: { squeakRoot: path.join(dir, "ws") },
    });
    const folder = path.join(dir, "notes");
    fs.mkdirSync(folder);
    const pond = workspaces.addProject(folder);
    const port = await server.start();
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const balanced = {
      preset: "balanced",
      agent: "claude",
      modelId: "opus-5-5",
      level: "medium",
      code: "sonnet",
      run: "haiku",
      planFirst: false,
    };
    const callSetup = async (method: string, url: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${port}${url}`, {
        method,
        headers: { "x-squeak-token": token, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      return { status: res.status, json: text ? JSON.parse(text) : null };
    };
    try {
      expect(await callSetup("PUT", `/native/projects/${pond.id}/model-setup`, { setup: balanced })).toMatchObject({
        status: 200,
      });
      expect((await callSetup("GET", `/native/projects/${pond.id}/model-setup`)).json).toEqual({ setup: balanced });
      expect(starter.defaultsFor(pond.id)).toEqual({ agent: "claude", model: "opus-5-5", setup: balanced });
      expect(starter.defaultsFor(null)).toEqual(newestClaude());
      expect(
        (await callSetup("PUT", `/native/projects/${pond.id}/model-setup`, { setup: { ...balanced, code: "gpt" } }))
          .status,
      ).toBe(400);
      expect((await callSetup("PUT", "/native/projects/nope/model-setup", { setup: balanced })).status).toBe(404);
    } finally {
      await server.stop();
      await host.stop();
    }
  });
});

describe("pond upkeep and icon trim", () => {
  const setupUpkeep = (opts: { now?: () => number } = {}) => {
    const support = fs.realpathSync(tmp());
    const root = fs.realpathSync(tmp());
    const wsPath = path.join(root, "ws");
    fs.mkdirSync(wsPath);
    const store = new NativeStore(":memory:");
    const prefs = new ProjectPrefs(support, encode);
    const project = store.createProject({ name: "Blume", rootPath: path.join(root, "repo"), defaultBranch: "main" });
    const ws = store.createWorkspace({ projectId: project.id, name: "ws", path: wsPath, branch: "b" });
    const s = store.createSession({
      cwd: wsPath,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "Logo",
      workspaceId: ws.id,
    });
    const tools = new AgentTools({
      store,
      send: async () => ({ queued: false }),
      create: async () => s,
      post: () => {},
      pond: { prefs, ripple: () => {} },
      ...(opts.now ? { now: opts.now } : {}),
    });
    return { prefs, project, s, wsPath, root, tools };
  };

  it("refuses outside icon paths and symlink escapes, accepts in-chat icon", async () => {
    const h = setupUpkeep();
    fs.writeFileSync(path.join(h.wsPath, "logo.png"), PNG);
    fs.writeFileSync(path.join(h.root, "outside.png"), PNG);
    fs.symlinkSync(path.join(h.root, "outside.png"), path.join(h.wsPath, "link.png"));
    await expect(h.tools.call(h.s.id, "set_pond_icon", { path: "../outside.png" })).rejects.toThrow(/inside this chat/);
    await expect(h.tools.call(h.s.id, "set_pond_icon", { path: "link.png" })).rejects.toThrow(/inside this chat/);
    await h.tools.call(h.s.id, "set_pond_icon", { path: "logo.png" });
    expect(h.prefs.iconPng(h.project.id)).toEqual(PNG);
  });

  it("limits pond upkeep changes per chat per hour", async () => {
    let t = 1_000_000;
    const h = setupUpkeep({ now: () => t });
    for (let i = 0; i < LIMITS.pondChangesPerHour; i++)
      await h.tools.call(h.s.id, "set_pond_colour", { colour: "blue" });
    await expect(h.tools.call(h.s.id, "set_pond_colour", { colour: "red" })).rejects.toThrow(
      /enough this hour\. Wait until/,
    );
    t += 3_600_001;
    await h.tools.call(h.s.id, "set_pond_colour", { colour: "red" });
  });

  it("trimTransparentMargins crops to the opaque box and pads square", () => {
    const w = 100;
    const h = 80;
    const data = Buffer.alloc(w * h * 4);
    for (let y = 10; y < 50; y++) for (let x = 20; x < 80; x++) data.set([0, 120, 60, 255], (y * w + x) * 4);
    const out = decodeRgbaPng(trimTransparentMargins(encodeRgbaPng({ width: w, height: h, data }))!)!;
    expect(out.width).toBe(60);
    expect(out.height).toBe(60);
    expect(out.data[(30 * 60 + 30) * 4 + 3]).toBe(255);
    expect(out.data[3]).toBe(0);
  });
});
