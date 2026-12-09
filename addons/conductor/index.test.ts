import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddonHost } from "../../src/addon-host.js";
import type { AddonConfig, AddonContext, AddonManifest } from "../../src/addons.js";
import { logger } from "../../src/utils/logger.js";
import addon from "./index.js";
import Database from "better-sqlite3";
import { listChatModels } from "./chat-models.js";
import { WorkspacePicks } from "./picks.js";
import { ProjectIcons, type RepositoryIcon } from "./project-icons.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-addon-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const manifest: AddonManifest = JSON.parse(
  fs.readFileSync(new URL("./addon.json", import.meta.url), "utf8"),
) as AddonManifest;

/** The add-on activated against a host over a temp support dir; Conductor's database does not exist. */
async function setup() {
  const host = new AddonHost(dir);
  const config = {
    supportDir: dir,
    dbPath: path.join(dir, "state.db"),
    workspacesRoot: path.join(dir, "ws"),
    defaultFallbackModel: "m",
    defaultPermissionMode: "default",
    claudeBin: "/nope/claude",
    codexBin: "/nope/codex",
    handsAppPath: null,
    activeWindowMs: 60_000,
    nativeDbPath: path.join(dir, "native.db"),
  } as AddonConfig;
  const env = { CONDUCTOR_DB_PATH: path.join(dir, "conductor", "conductor.db") };
  const context = {
    id: "conductor",
    supportDir: dir,
    config,
    env,
    logger,
    snapshot: () => ({ sessions: [], active: [], attention: [], generatedAt: "", codexUsage: null }),
    refresh: () => undefined,
    isEnabled: () => host.isEnabled("conductor"),
    setEnabled: (enabled: boolean) => host.setEnabled("conductor", enabled),
    services: { provide: () => undefined, get: () => undefined },
  } as unknown as AddonContext;
  const handle = await addon.activate(context);
  host.register(manifest, handle);
  return { host, handle };
}

const route = (handle: Awaited<ReturnType<typeof setup>>["handle"], method: string, p: string) =>
  handle.routes!.find((candidate) => candidate.method === method && candidate.path === p)!;

describe("the Conductor add-on", () => {
  it("is distributed and inert until enabled: no observer rows, no replier, no state beyond its own fields", async () => {
    expect(manifest.distributed).toBe(true);
    const { host } = await setup();
    expect(host.isEnabled("conductor")).toBe(false);
    expect(host.observers()[0]?.observe()).toEqual([]);
    expect(host.repliers()).toHaveLength(0);
    expect(host.newChat()).toBeNull();
    expect(host.stateFields()).toMatchObject({ addons: [], conductorLinked: false, conductorWorkspaces: [] });
    expect(fs.existsSync(path.join(dir, "conductor", "conductor.db"))).toBe(false);
  });

  it("keeps GET/POST /control/conductor/link working: linked:true is enabling the add-on", async () => {
    const { host, handle } = await setup();
    const read = (await route(handle, "GET", "/control/conductor/link").handle({}, {})) as {
      body: { linked: boolean };
    };
    expect(read.body).toMatchObject({ linked: false, available: false });
    const posted = await route(handle, "POST", "/control/conductor/link").handle({ linked: true }, {});
    expect(posted).toEqual({ status: 200, body: { ok: true, linked: true } });
    expect(host.isEnabled("conductor")).toBe(true);
    expect(host.repliers()).toHaveLength(1);
    expect(host.repliers()[0]?.ownsTarget("0a401f51-6093-442e-8437-9ca80979fb78")).toBe(true);
    expect(host.repliers()[0]?.ownsTarget("claude-transcript:x")).toBe(false);
    expect(await route(handle, "POST", "/control/conductor/link").handle({ linked: "yes" }, {})).toMatchObject({
      status: 400,
    });
    await route(handle, "POST", "/control/conductor/link").handle({ linked: false }, {});
    expect(host.isEnabled("conductor")).toBe(false);
  });

  it("stores workspace picks in its own file, starting empty", async () => {
    const { handle } = await setup();
    const view = await route(handle, "POST", "/control/conductor/workspaces").handle({ id: "w9", picked: true }, {});
    expect(view.status).toBe(200);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "conductor", "workspaces.json"), "utf8"))).toEqual({
      workspaces: ["w9"],
    });
    expect(await route(handle, "POST", "/control/conductor/workspaces").handle({ id: "w9" }, {})).toMatchObject({
      status: 400,
    });
  });
});

describe("chat models", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  function conductor(favorites: unknown[], picker: Record<string, unknown>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-models-"));
    dirs.push(dir);
    const dbPath = path.join(dir, "conductor.db");
    const db = new Database(dbPath);
    db.exec(
      "CREATE TABLE favorite_models (organization_id TEXT, user_id TEXT, id TEXT, position INTEGER, configuration TEXT, created_at TEXT)",
    );
    favorites.forEach((config, i) =>
      db.prepare("INSERT INTO favorite_models (position, configuration) VALUES (?, ?)").run(i, JSON.stringify(config)),
    );
    db.close();
    fs.writeFileSync(
      path.join(dir, "local-storage.subsystem.model-picker-configs-v1.json"),
      JSON.stringify(Object.fromEntries(Object.entries(picker).map(([k, v]) => [k, JSON.stringify(v)]))),
    );
    return dbPath;
  }

  describe("listChatModels", () => {
    it("lists the favourites first, then the other models Conductor has settings for", () => {
      const db = conductor(
        [
          { type: "built-in", agent: "claude", model: "sonnet-5-5-1m", thinkingLevel: "medium" },
          { type: "built-in", agent: "codex", model: "gpt-6.1-sol", thinkingLevel: "high" },
          { type: "acp", agent: "acp", model: "opencode:x" },
        ],
        {
          "opus-5-5-1m": { effortLevel: "medium", fastMode: false },
          "sonnet-5-5-1m": { effortLevel: "medium", fastMode: false },
          "gpt-6.1-sol": { effortLevel: "high", fastMode: false },
          "haiku-4-5": { fastMode: false },
        },
      );
      const models = listChatModels(db);
      expect(models.map((m) => [m.id, m.favorite])).toEqual([
        ["sonnet-5-5-1m", true],
        ["gpt-6.1-sol", true],
        ["opus-5-5-1m", false],
        ["haiku-4-5", false],
      ]);
      expect(models[1]).toMatchObject({ agent: "codex", label: "GPT 6.1 Sol", defaultLevel: "high" });
      expect(models[1]!.levels).toEqual(["low", "medium", "high", "xhigh"]);
      expect(models[0]!.levels).toEqual(["low", "medium", "high", "xhigh", "max"]);
      // A model whose settings carry no effort takes no thinking level.
      expect(models[3]).toMatchObject({ agent: "claude", levels: [] });
      expect(models[3]!.defaultLevel).toBeUndefined();
    });
  });

  describe("listChatModels without Conductor", () => {
    it("falls back to Squeak's built-in catalog when conductor.db is absent or unreadable", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-models-none-"));
      dirs.push(dir);
      const absent = listChatModels(path.join(dir, "conductor.db"));
      expect(absent.length).toBeGreaterThan(3);
      expect(absent.find((m) => m.id === "opus-5-5-1m")).toMatchObject({
        agent: "claude",
        favorite: true,
        defaultLevel: "medium",
      });
      expect(absent.find((m) => m.agent === "codex")!.levels).toEqual(["low", "medium", "high", "xhigh"]);
      expect(absent.find((m) => m.id === "haiku-4-5")!.levels).toEqual([]);
      const bad = path.join(dir, "bad.db");
      fs.writeFileSync(bad, "not a database at all, just text");
      expect(listChatModels(bad).map((m) => m.id)).toEqual(absent.map((m) => m.id));
    });
  });
});

describe("workspace picks", () => {
  const dirs: string[] = [];
  function tmp(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-picks-"));
    dirs.push(dir);
    return dir;
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  describe("WorkspacePicks", () => {
    it("persists picks, tells listeners only when the set changed", () => {
      const dir = tmp();
      const picks = WorkspacePicks.in(dir);
      const listener = vi.fn();
      picks.onChange(listener);
      picks.setPicked("w1", true);
      picks.setPicked("w1", true);
      picks.setPicked("w2", true);
      picks.setPicked("w1", false);
      expect(listener).toHaveBeenCalledTimes(3);
      expect(WorkspacePicks.in(dir).workspaces).toEqual(["w2"]);
      expect(picks.isPicked(null)).toBe(false);
    });
  });
});

describe("project icons", () => {
  const png = (text: string) => `data:image/png;base64,${Buffer.from(text).toString("base64")}`;

  describe("ProjectIcons", () => {
    it("keeps a shrunk icon by repository name and ignores what is not a raster image", async () => {
      const rows: RepositoryIcon[] = [
        { name: "storefront", icon: png("big-storefront") },
        { name: "vector", icon: "data:image/svg+xml;base64,PHN2Zy8+" },
        { name: "broken", icon: "not a data uri" },
      ];
      const shrink = vi.fn(async (image: Buffer) => Buffer.from(`small:${image.toString()}`));
      const icons = new ProjectIcons(() => rows, shrink);
      expect(await icons.refresh()).toBe(true);
      expect(Object.keys(icons.current())).toEqual(["storefront"]);
      expect(Buffer.from(icons.current().storefront!, "base64").toString()).toBe("small:big-storefront");
    });
  });
});
