import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { AddonHost } from "../../src/addon-host.js";
import type { Addon, AddonConfig, AddonContext, AddonHandle, AddonManifest } from "../../src/addons.js";
import { logger } from "../../src/utils/logger.js";
import claude from "./index.js";
import codex from "../codex-external/index.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function loaded(id: "claude-external" | "codex-external", addon: Addon, handsAppPath: string | null) {
  const supportDir = fs.mkdtempSync(path.join(os.tmpdir(), "external-addons-"));
  dirs.push(supportDir);
  const host = new AddonHost(supportDir);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(import.meta.dirname, "..", id, "addon.json"), "utf8"),
  ) as AddonManifest;
  const context = {
    id,
    supportDir,
    config: { activeWindowMs: 1000, idleAfterMs: 1000, hookPort: 0, handsAppPath } as unknown as AddonConfig,
    env: {},
    logger,
    snapshot: () => ({ sessions: [] }),
    refresh: () => undefined,
    isEnabled: () => host.isEnabled(id),
    setEnabled: (enabled: boolean) => host.setEnabled(id, enabled),
    services: { provide: () => undefined, get: () => undefined },
  } as unknown as AddonContext;
  host.register(manifest, addon.activate(context) as AddonHandle);
  return host;
}

describe("the Cowork observer and the Terminal replier load only through the external add-ons", () => {
  it("claude-external off: the Cowork observer does not run and no replier reaches core", () => {
    const host = loaded("claude-external", claude, "/Applications/Squeak Hands.app");
    // Registered but silent: the host skips an observer's work (the Cowork scan included) while its add-on is off.
    expect(host.observers().flatMap((observer) => observer.observe())).toEqual([]);
    expect(host.repliers()).toEqual([]);
    expect(host.watchSpecs()).toEqual([]);
  });

  it("claude-external on: Cowork, the transcript observer and the Terminal replier are there", () => {
    const host = loaded("claude-external", claude, "/Applications/Squeak Hands.app");
    host.setEnabled("claude-external", true);
    expect(host.observers().map((observer) => observer.source)).toEqual(["claude-transcript", "claude-cowork"]);
    expect(host.repliers().map((replier) => replier.hostId)).toEqual(["claude-external"]);
  });

  it("without Squeak Hands the Terminal stays watch-only: no replier even when on", () => {
    const host = loaded("claude-external", claude, null);
    host.setEnabled("claude-external", true);
    expect(host.repliers()).toEqual([]);
  });

  it("codex-external has a Terminal replier when on and never a Cowork observer", () => {
    const host = loaded("codex-external", codex, "/Applications/Squeak Hands.app");
    expect(host.repliers()).toEqual([]);
    host.setEnabled("codex-external", true);
    expect(host.observers().map((observer) => observer.source)).toEqual(["codex-rollout"]);
    expect(host.repliers().map((replier) => replier.hostId)).toEqual(["codex-external"]);
  });
});

describe("process liveness comes only from the external add-ons that are on", () => {
  it("claude-external off registers a source that reports nothing; on, it is asked", async () => {
    const host = loaded("claude-external", claude, null);
    expect(await host.liveness().observe()).toEqual([]);
    host.setEnabled("claude-external", true);
    expect(await host.liveness().observe()).toEqual(expect.any(Array));
  });

  it("each add-on supplies a liveness source only while on", () => {
    for (const [id, addon] of [
      ["claude-external", claude],
      ["codex-external", codex],
    ] as const) {
      const host = loaded(id, addon, null);
      expect((host as unknown as { active(): unknown[] }).active()).toEqual([]);
      host.setEnabled(id, true);
      expect((host as unknown as { active(): unknown[] }).active()).toHaveLength(1);
    }
  });
});
