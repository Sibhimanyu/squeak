import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AddonUninstallStep } from "../addons.js";
import { dropEarlyServer, listenEarly } from "./early-listen.js";
import { runStopSteps } from "./shutdown.js";
import { beginStartup, readDaemonVersion, startupPhase, STARTUP_FILE, StartupReporter } from "./startup.js";
import { realUninstallSystem, runUninstall, type UninstallEvent, type UninstallSystem } from "./uninstall.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-startup-"));
});
afterEach(() => {
  dropEarlyServer();
  fs.rmSync(dir, { recursive: true, force: true });
});

const read = (file: string): Record<string, unknown> => JSON.parse(fs.readFileSync(file, "utf8"));

describe("StartupReporter", () => {
  it("writes pid, version, phase and an ISO time, and replaces it atomically", () => {
    const file = path.join(dir, "nested", STARTUP_FILE);
    const reporter = new StartupReporter(file, 42, "1.2.3+abc", () => new Date("2026-11-11T10:00:00.000Z"));
    reporter.phase("loading");
    expect(read(file)).toEqual({ pid: 42, version: "1.2.3+abc", phase: "loading", at: "2026-11-11T10:00:00.000Z" });
    reporter.phase("ready");
    expect(read(file).phase).toBe("ready");
    expect(fs.readdirSync(path.dirname(file))).toEqual([STARTUP_FILE]);
  });

  it("records a short, secret-free error when failed", () => {
    const file = path.join(dir, STARTUP_FILE);
    new StartupReporter(file, 1, "v").phase(
      "failed",
      new Error(`bad 123456789:${"A".repeat(30)} in /Users/someone/x\nstack line`),
    );
    const record = read(file);
    expect(record.phase).toBe("failed");
    expect(record.error).toBe("bad [token] in /Users/[user]/x");
  });
});

describe("beginStartup", () => {
  it("logs one line first, writes loading, and later phases land in the same file", () => {
    const lines: string[] = [];
    beginStartup(dir, (line) => lines.push(line));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^squeak \S+ starting, pid \d+, node v\d+/);
    expect(read(path.join(dir, STARTUP_FILE)).phase).toBe("loading");
    startupPhase("listening");
    expect(read(path.join(dir, STARTUP_FILE)).phase).toBe("listening");
  });
});

describe("readDaemonVersion", () => {
  it("reads a VERSION file before package.json", () => {
    fs.mkdirSync(path.join(dir, "dist", "squeak"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: "9.9.9" }));
    expect(readDaemonVersion(path.join(dir, "dist", "squeak"))).toBe("9.9.9");
    fs.writeFileSync(path.join(dir, "VERSION"), "9.9.9+abc\n");
    expect(readDaemonVersion(path.join(dir, "dist", "squeak"))).toBe("9.9.9+abc");
  });
});

describe("isMainModule", () => {
  it("matches through a symlinked folder", async () => {
    const { isMainModule } = await import("./cli.js");
    const real = path.join(dir, "real");
    fs.mkdirSync(real);
    fs.writeFileSync(path.join(real, "cli.js"), "");
    fs.symlinkSync(real, path.join(dir, "link"));
    const url = new URL(`file://${fs.realpathSync(path.join(real, "cli.js"))}`).href;
    expect(isMainModule(path.join(dir, "link", "cli.js"), url)).toBe(true);
    expect(isMainModule(path.join(dir, "other.js"), url)).toBe(false);
    expect(isMainModule(undefined, url)).toBe(false);
  });
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function system(steps: AddonUninstallStep[]): UninstallSystem {
  const sys = realUninstallSystem({}, path.join(dir, "home"), path.join(dir, "home", "support"));
  return {
    ...sys,
    loadedLaunchLabels: async () => [],
    handsRunning: async () => false,
    adminPaths: [],
    keychainExists: async () => false,
    // The real ones run launchctl, sudo pmset, the fans helper, an admin prompt and the login keychain: never in a test.
    bootout: async () => false,
    quitHands: async () => false,
    runBackstop: async () => false,
    energyModeAutomatic: async () => false,
    fansAuto: async () => false,
    adminRemove: async () => ({ ok: false, cancelled: true }),
    keychainDelete: async () => false,
    notify: async () => undefined,
    addonSteps: () => steps,
  };
}

const step = (over: Partial<AddonUninstallStep> = {}): AddonUninstallStep => ({
  id: "fake-host",
  title: "Hand the host back",
  detail: "detail",
  plan: () => ["a setting"],
  run: async () => ({ status: "done", note: "back", acted: ["a setting"], restart: "Conductor" }),
  ...over,
});

describe("early listener", () => {
  it("answers /state as starting and control routes 503 before the ingress exists", async () => {
    const port = await freePort();
    expect(await listenEarly(port)).toBe(true);
    const state = await fetch(`http://127.0.0.1:${port}/state`);
    expect(state.status).toBe(200);
    expect(state.headers.get("access-control-allow-origin")).toBeNull();
    const body = (await state.json()) as Record<string, unknown>;
    expect(body.starting).toBe(true);
    expect(body.active).toEqual([]);
    expect(body.others).toEqual([]);
    const control = await fetch(`http://127.0.0.1:${port}/control/session/x/message`);
    expect(control.status).toBe(503);
    expect(await control.json()).toEqual({ error: "starting" });
    const hook = await fetch(`http://127.0.0.1:${port}/hook`, { method: "POST", body: "{}" });
    expect(hook.status).toBe(503);
  });
});

describe("runStopSteps", () => {
  it("logs a failing step by name and still runs the rest, in order", async () => {
    const order: string[] = [];
    const log = { warn: vi.fn() };
    const failed = await runStopSteps(
      [
        { name: "heat", run: () => order.push("heat") },
        {
          name: "lid-actions",
          run: async () => {
            order.push("lid-actions");
            throw new Error("pmset refused");
          },
        },
        {
          name: "sync-throw",
          run: () => {
            throw new Error("sync");
          },
        },
        { name: "awake", run: async () => order.push("awake") },
      ],
      { log },
    );
    expect(order).toEqual(["heat", "lid-actions", "awake"]);
    expect(failed).toEqual(["lid-actions", "sync-throw"]);
    expect(log.warn).toHaveBeenCalledWith('shutdown: "lid-actions" failed', { error: "pmset refused" });
  });
});

describe("add-on uninstall steps", () => {
  it("runs an add-on's step first, shows its plan, and carries its restart request", async () => {
    const events: UninstallEvent[] = [];
    const result = await runUninstall(system([step()]), { dryRun: false, skipAdmin: true, orphan: true }, (e) =>
      events.push(e),
    );
    const plan = events.find((event) => event.event === "plan");
    expect(plan && plan.event === "plan" && plan.steps[0]).toMatchObject({ id: "fake-host", items: ["a setting"] });
    expect(result.statuses["fake-host"]).toBe("done");
    expect(result.acted["fake-host"]).toEqual(["a setting"]);
    expect(result.restartConductor).toBe(true);
  });
});
