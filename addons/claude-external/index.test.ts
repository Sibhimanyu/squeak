import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AddonHost } from "../../src/addon-host.js";
import type { Addon, AddonConfig, AddonContext, AddonHandle, AddonManifest } from "../../src/addons.js";
import { logger } from "../../src/utils/logger.js";
import claude from "./index.js";
import type { FleetSession } from "../../src/fleet/types.js";
import { createTerminalAddonReplier } from "../external-shared/terminal-addon-replier.js";
import type { TerminalReplier } from "../external-shared/terminal-reply.js";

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
});

describe("process liveness comes only from the external add-ons that are on", () => {
  it("claude-external off registers a source that reports nothing; on, it is asked", async () => {
    const host = loaded("claude-external", claude, null);
    expect(await host.liveness().observe()).toEqual([]);
    host.setEnabled("claude-external", true);
    expect(await host.liveness().observe()).toEqual(expect.any(Array));
  });
});

describe("terminal add-on replier", () => {
  const claudeSession = { key: "claude-transcript:t1", agent: "claude", origin: "terminal" } as FleetSession;
  const codexSession = { key: "codex-rollout:c1", agent: "codex", origin: "terminal" } as FleetSession;

  function replier(sent: string[] = []) {
    const terminal = {
      canReply: () => true,
      lastTurnText: () => "text",
      lastTurnId: () => "turn",
      send: async (session: FleetSession, text: string) => {
        sent.push(`${session.key} ${text}`);
        return { status: "started", via: "terminal" };
      },
    } as unknown as TerminalReplier;
    return createTerminalAddonReplier({
      hostId: "claude-external",
      agent: "claude",
      handsAppPath: null,
      terminal,
      sessions: () => [claudeSession, codexSession],
    })!;
  }

  describe("createTerminalAddonReplier", () => {
    it("answers only its own agent's hostless sessions, by fleet key", async () => {
      const sent: string[] = [];
      const mine = replier(sent);
      expect(mine.canHandle(claudeSession)).toBe(true);
      expect(mine.canHandle(codexSession)).toBe(false);
      expect(mine.canHandle({ ...claudeSession, hostId: "conductor" } as FleetSession)).toBe(false);
      expect(mine.ownsTarget("claude-transcript:t1")).toBe(false);
      expect((await mine.send("codex-rollout:c1", "go", () => undefined)).status).toBe("refused");
      expect(await mine.send("claude-transcript:t1", "go", () => undefined)).toEqual({
        status: "started",
        via: "terminal",
        delivery: "sent",
      });
      expect(sent).toEqual(["claude-transcript:t1 go"]);
    });
  });
});
