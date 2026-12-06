import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AddonHost } from "../../src/addon-host.js";
import type { AddonConfig, AddonContext, AddonHandle, AddonManifest } from "../../src/addons.js";
import { logger } from "../../src/utils/logger.js";
import addon from "./index.js";
import {
  DEBOUNCE_MS,
  FIGCRAFT_BIN,
  Figcraft,
  NativeToolSource,
  TOOL_PREFIX,
  findFigcraft,
  figcraftFile,
  renderArgv,
  type Runner,
  type ToolDone,
  type ToolSource,
} from "./figcraft.js";

const dirs: string[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "figcraft-"));
  dirs.push(dir);
  return dir;
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A fake PATH with (or without) an executable `figcraft-cli`. */
function fakePath(installed: boolean): { bin: string; env: NodeJS.ProcessEnv } {
  const dir = tmp();
  const bin = path.join(dir, FIGCRAFT_BIN);
  if (installed) fs.writeFileSync(bin, "#!/bin/sh\n", { mode: 0o755 });
  return { bin, env: { PATH: dir } };
}

/** A runner that "renders" by writing the `-o` file, and remembers every call. */
function fakeRunner(result: "ok" | "fail" | "throw" = "ok") {
  const calls: string[][] = [];
  let gate: (() => void) | null = null;
  let hold = false;
  const run: Runner = async (_bin, argv) => {
    calls.push(argv);
    if (hold) await new Promise<void>((resolve) => (gate = resolve));
    if (result === "throw") throw new Error("boom");
    if (result === "fail") return false;
    fs.writeFileSync(argv[argv.indexOf("-o") + 1]!, "png");
    return true;
  };
  return {
    run,
    calls,
    holdNext: () => (hold = true),
    release: () => {
      hold = false;
      gate?.();
    },
  };
}

function setup(opts: { installed?: boolean; enabled?: boolean; run?: Runner } = {}) {
  const dataDir = path.join(tmp(), "figcraft");
  const design = path.join(tmp(), "poster.figcraft");
  fs.writeFileSync(design, "{}");
  const path_ = fakePath(opts.installed ?? true);
  const state = { enabled: opts.enabled ?? true };
  const polled: ToolDone[][] = [];
  const source: ToolSource & { resets: number } = {
    resets: 0,
    poll: () => polled.shift() ?? [],
    reset() {
      this.resets += 1;
    },
  };
  const changed = vi.fn();
  const runner = fakeRunner();
  const figcraft = new Figcraft({
    dataDir,
    detect: () => findFigcraft(path_.env, []),
    enabled: () => state.enabled,
    source,
    run: opts.run ?? runner.run,
    changed,
  });
  const done = (over: Partial<ToolDone> = {}): ToolDone => ({
    sessionId: "s1",
    projectId: "p1",
    cwd: path.dirname(design),
    toolName: `${TOOL_PREFIX}edit`,
    input: { file: design },
    ...over,
  });
  return { figcraft, state, polled, source, changed, runner, design, done, path: path_, dataDir };
}

describe("figcraft detection and the MCP server", () => {
  it("not installed: no MCP server, nothing rendered, the view says so", async () => {
    const t = setup({ installed: false });
    expect(findFigcraft(t.path.env, [])).toBeNull();
    expect(t.figcraft.mcpServers()).toEqual({});
    t.polled.push([t.done()]);
    t.figcraft.tick();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
    expect(t.runner.calls).toEqual([]);
    expect(t.figcraft.view()).toEqual({ installed: false, enabled: true, openApp: "Figcraft", renders: [] });
  });

  it("disabled: no MCP server, nothing rendered", async () => {
    const t = setup({ enabled: false });
    expect(t.figcraft.mcpServers()).toEqual({});
    t.polled.push([t.done()]);
    t.figcraft.tick();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
    expect(t.runner.calls).toEqual([]);
    expect(t.source.resets).toBe(1); // a later enable never replays what happened while off
    expect(t.figcraft.view()).toMatchObject({ installed: true, enabled: false, renders: [] });
  });

  it("installed and enabled: the figcraft MCP server is offered, run as `figcraft-cli mcp`", () => {
    const t = setup();
    expect(t.figcraft.mcpServers()).toEqual({ figcraft: { command: t.path.bin, args: ["mcp"] } });
  });
});

describe("live render", () => {
  it("a completed figcraft step renders its file once and records it", async () => {
    const t = setup();
    t.polled.push([t.done()]);
    t.figcraft.tick();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(t.runner.calls).toHaveLength(1);
    const argv = t.runner.calls[0]!;
    expect(argv.slice(0, 2)).toEqual(["render", t.design]);
    expect(argv[2]).toBe("-o");
    const view = t.figcraft.view();
    expect(view.renders).toHaveLength(1);
    const render = view.renders[0]!;
    expect(render).toMatchObject({ file: t.design, sessionId: "s1", projectId: "p1", openPath: t.design });
    expect(render.renderPath.startsWith(path.join(t.dataDir, "renders"))).toBe(true);
    expect(fs.readFileSync(render.renderPath, "utf8")).toBe("png");
    expect(Number.isNaN(Date.parse(render.renderedAt))).toBe(false);
    expect(t.changed).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(path.join(t.dataDir, "renders"))).toEqual([path.basename(render.renderPath)]); // no temp left
  });

  it("ignores another server's tools and steps that name no existing file", async () => {
    const t = setup();
    t.figcraft.request(t.done({ toolName: "mcp__squeak__show" }));
    t.figcraft.request(t.done({ input: { file: "/no/such/file.figcraft" } }));
    t.figcraft.request(t.done({ input: { n: 3 } }));
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
    expect(t.runner.calls).toEqual([]);
  });

  it("debounces a burst on one file into a leading render and one trailing render, never two at once", async () => {
    const t = setup();
    t.figcraft.request(t.done());
    await vi.advanceTimersByTimeAsync(0);
    expect(t.runner.calls).toHaveLength(1);
    // A burst right after: all fold into one more render, once the debounce window has passed.
    for (let i = 0; i < 5; i += 1) t.figcraft.request(t.done({ sessionId: `s${i + 2}` }));
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 1);
    expect(t.runner.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(t.runner.calls).toHaveLength(2);
    expect(t.figcraft.view().renders).toHaveLength(1); // one picture per file
    expect(t.figcraft.view().renders[0]!.sessionId).toBe("s6"); // the newest call wins
  });

  it("keeps one render in flight per file and runs the newest request after it", async () => {
    const t = setup();
    t.runner.holdNext();
    t.figcraft.request(t.done({ sessionId: "first" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.runner.calls).toHaveLength(1);
    t.figcraft.request(t.done({ sessionId: "second" }));
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 3);
    expect(t.runner.calls).toHaveLength(1); // still the first one
    t.runner.release();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 3);
    expect(t.runner.calls).toHaveLength(2);
    expect(t.figcraft.view().renders[0]!.sessionId).toBe("second");
  });

  it("a failed or throwing render records nothing and leaves no file behind", async () => {
    for (const result of ["fail", "throw"] as const) {
      const r = fakeRunner(result);
      const t = setup({ run: r.run });
      t.figcraft.request(t.done());
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
      expect(r.calls).toHaveLength(1);
      expect(t.figcraft.view().renders).toEqual([]);
      expect(t.changed).not.toHaveBeenCalled();
      const renders = path.join(t.dataDir, "renders");
      expect(fs.existsSync(renders) ? fs.readdirSync(renders) : []).toEqual([]);
      // and the next call still works
      t.figcraft.request(t.done());
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
      expect(r.calls).toHaveLength(2);
    }
  });

  it("remembers renders across a restart and keeps a render list per file, newest first", async () => {
    const t = setup();
    const other = path.join(path.dirname(t.design), "b.figcraft");
    fs.writeFileSync(other, "{}");
    t.figcraft.request(t.done());
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    t.figcraft.request(t.done({ input: { path: "b.figcraft" } }));
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(t.figcraft.view().renders.map((r) => r.file)).toEqual([other, t.design]);
    const again = new Figcraft({
      dataDir: t.dataDir,
      detect: () => t.path.bin,
      enabled: () => true,
      source: t.source,
    });
    expect(again.view().renders.map((r) => r.file)).toEqual([other, t.design]);
  });
});

describe("figcraftFile and the argv", () => {
  it("finds the design file among the inputs, relative to the chat's folder", () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "a.figcraft"), "{}");
    expect(figcraftFile({ name: "x", file: "a.figcraft" }, dir)).toBe(path.join(dir, "a.figcraft"));
    expect(figcraftFile({ other: "a.figcraft" }, dir)).toBe(path.join(dir, "a.figcraft"));
    expect(figcraftFile({ file: "missing" }, dir)).toBeNull();
    expect(renderArgv("/a.figcraft", "/o.png")).toEqual(["render", "/a.figcraft", "-o", "/o.png"]);
  });
});

describe("NativeToolSource", () => {
  function makeDb(): { db: InstanceType<typeof Database>; file: string } {
    const file = path.join(tmp(), "native.db");
    const db = new Database(file);
    db.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, root_path TEXT);
      CREATE TABLE workspaces (id TEXT PRIMARY KEY, project_id TEXT, path TEXT);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, workspace_id TEXT, cwd TEXT);
      CREATE TABLE messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, kind TEXT, payload TEXT, created_at TEXT);
      INSERT INTO projects VALUES ('p1', 'Poster', '/proj');
      INSERT INTO workspaces VALUES ('w1', 'p1', '/proj/ws');
      INSERT INTO sessions VALUES ('s1', 'w1', '/proj/ws');
    `);
    return { db, file };
  }
  const add = (db: InstanceType<typeof Database>, kind: string, payload: unknown): void => {
    db.prepare(
      "INSERT INTO messages (session_id, role, kind, payload, created_at) VALUES ('s1','agent',?,?,'now')",
    ).run(kind, JSON.stringify(payload));
  };
  const use = (id: string, name: string, input: unknown) => ({
    message: { content: [{ type: "tool_use", id, name, input }] },
  });
  const result = (id: string, error = false) => ({
    message: { content: [{ type: "tool_result", tool_use_id: id, is_error: error }] },
  });

  it("reports a figcraft call only once its result arrives, never the history, never a failed call", () => {
    const { db, file } = makeDb();
    add(db, "assistant", use("old", `${TOOL_PREFIX}edit`, { file: "old" })); // history
    const source = new NativeToolSource(file);
    expect(source.poll()).toEqual([]); // sets the position
    add(db, "assistant", use("t1", `${TOOL_PREFIX}edit`, { file: "a.figcraft" }));
    add(db, "assistant", use("t2", `${TOOL_PREFIX}edit`, { file: "b.figcraft" }));
    add(db, "assistant", use("t3", "Read", { file_path: "c" }));
    expect(source.poll()).toEqual([]); // running, no result yet
    add(db, "user", result("t1"));
    add(db, "user", result("t2", true));
    expect(source.poll()).toEqual([
      {
        sessionId: "s1",
        projectId: "p1",
        cwd: "/proj/ws",
        toolName: `${TOOL_PREFIX}edit`,
        input: { file: "a.figcraft" },
      },
    ]);
    expect(source.poll()).toEqual([]); // reported once
    db.close();
  });

  it("is quiet when the database is missing", () => {
    expect(new NativeToolSource(path.join(tmp(), "none.db")).poll()).toEqual([]);
  });
});

/** What the session host reads (`addon-mcp-servers.json` in the support dir), without importing core's reader. */
function readAddonMcpServers(supportDir: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(path.join(supportDir, "addon-mcp-servers.json"), "utf8"));
  } catch {
    return {};
  }
}

describe("as an add-on in the host", () => {
  function loaded(env: NodeJS.ProcessEnv) {
    const supportDir = tmp();
    const host = new AddonHost(supportDir);
    const manifest = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "addon.json"), "utf8")) as AddonManifest;
    const context = {
      id: "figcraft",
      supportDir,
      config: {} as AddonConfig,
      env,
      logger,
      snapshot: () => ({ sessions: [] }),
      refresh: () => undefined,
      isEnabled: () => host.isEnabled("figcraft"),
      setEnabled: (enabled: boolean) => host.setEnabled("figcraft", enabled),
      services: { provide: () => undefined, get: () => undefined },
    } as unknown as AddonContext;
    host.register(manifest, addon.activate(context) as AddonHandle);
    return { host, supportDir };
  }

  it("is off by default, and a missing tool changes nothing even when it is on", () => {
    const missing = loaded(fakePath(false).env);
    expect(missing.host.catalogue()).toMatchObject([{ id: "figcraft", enabled: false, available: true }]);
    expect(missing.host.stateFields().figcraft).toEqual({
      installed: false,
      enabled: false,
      openApp: "Figcraft",
      renders: [],
    });
    missing.host.setEnabled("figcraft", true);
    expect(readAddonMcpServers(missing.supportDir)).toEqual({});
    expect(missing.host.stateFields().figcraft).toMatchObject({ installed: false, enabled: true, renders: [] });
  });

  it("enabled with the tool installed: the server reaches the file the host reads; disabling takes it away", () => {
    const p = fakePath(true);
    const { host, supportDir } = loaded(p.env);
    expect(readAddonMcpServers(supportDir)).toEqual({});
    host.setEnabled("figcraft", true);
    expect(readAddonMcpServers(supportDir)).toEqual({ figcraft: { command: p.bin, args: ["mcp"] } });
    expect(host.stateFields().figcraft).toEqual({ installed: true, enabled: true, openApp: "Figcraft", renders: [] });
    host.setEnabled("figcraft", false);
    expect(readAddonMcpServers(supportDir)).toEqual({});
  });
});
