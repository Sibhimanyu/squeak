import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HooksSetup } from "./hooks-setup.js";
import {
  CLAUDE_HOOK_EVENTS,
  defaultHookInstallPaths,
  fleetHooksInstalled,
  installFleetHooks,
  mergeHookConfig,
  removeHookConfig,
  renderHookScript,
  uninstallFleetHooks,
} from "./hook-install.js";
import { classifyNotification, normalizeHookPayload, stateFromHookEvent } from "./hook-protocol.js";
import type { HookEvent } from "./types.js";

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function setup(env: NodeJS.ProcessEnv = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hooks-setup-"));
  dirs.push(root);
  const home = path.join(root, "home");
  const support = path.join(root, "support");
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  const settings = path.join(home, ".claude", "settings.json");
  const agents = path.join(home, ".codex", "AGENTS.md");
  const hooks = new HooksSetup({ supportDir: support, port: 8477, homeDir: home, env });
  return { root, home, support, settings, agents, hooks };
}

const other = { hooks: { Stop: [{ hooks: [{ type: "command", command: "other-tool --stop" }] }] }, theme: "dark" };

describe("HooksSetup", () => {
  it("reports missing when nothing is installed, without writing anything", () => {
    const t = setup();
    const status = t.hooks.status();
    expect(status.state).toBe("missing");
    expect(status.claude).toEqual({
      settingsFound: false,
      hooksInstalled: false,
      missing: [...CLAUDE_HOOK_EVENTS],
      askFormat: false,
    });
    expect(status.codex).toEqual({ agentsFound: false, askFormat: false });
    expect(fs.existsSync(t.support)).toBe(false);
  });

  it("installs, merges beside other tools, and reports installed", async () => {
    const t = setup();
    fs.writeFileSync(t.settings, JSON.stringify(other));
    const out = await t.hooks.install();
    expect(out.ok).toBe(true);
    expect(out.status.state).toBe("installed");
    expect(out.status.claude.missing).toEqual([]);
    expect(out.status.claude.askFormat && out.status.codex.askFormat).toBe(true);
    const written = JSON.parse(fs.readFileSync(t.settings, "utf8"));
    expect(written.theme).toBe("dark");
    expect(JSON.stringify(written.hooks.Stop)).toContain("other-tool --stop");
    expect(fs.existsSync(`${t.settings}.squeak.bak`)).toBe(true);
  });

  it("calls a missing event or a stale script path partial, and install repairs it", async () => {
    const t = setup();
    await t.hooks.install();
    const settings = JSON.parse(fs.readFileSync(t.settings, "utf8"));
    delete settings.hooks.Stop;
    settings.hooks.Notification[0].hooks[0].command = "SQUEAK_AGENT=claude /old/place/fleet-notify.sh";
    fs.writeFileSync(t.settings, JSON.stringify(settings));
    const partial = t.hooks.status();
    expect(partial.state).toBe("partial");
    expect(partial.claude.hooksInstalled).toBe(false);
    expect(partial.claude.missing.sort()).toEqual(["Notification", "Stop"]);
    expect(partial.steps.length).toBeGreaterThan(0);
    expect((await t.hooks.install()).status.state).toBe("installed");
  });

  it("is partial when only the ask format is missing, and honours SQUEAK_ASK_FORMAT=off", async () => {
    const t = setup();
    await t.hooks.install();
    fs.rmSync(t.agents);
    expect(t.hooks.status().state).toBe("partial");
    const off = new HooksSetup({
      supportDir: t.support,
      port: 8477,
      homeDir: t.home,
      env: { SQUEAK_ASK_FORMAT: "off" },
    });
    expect(off.status().state).toBe("partial");
    const out = await off.install();
    expect(out.status.state).toBe("installed");
    expect(out.status.claude.askFormat).toBe(false);
    expect(fs.readFileSync(t.settings, "utf8")).not.toContain("ask-format.sh");
  });

  it("reports error and writes nothing when a settings file is not valid JSON", async () => {
    const t = setup();
    fs.writeFileSync(t.settings, "{ not json");
    expect(t.hooks.status().state).toBe("error");
    const out = await t.hooks.install();
    expect(out.ok).toBe(false);
    expect(out.reason).toBeTruthy();
    expect(fs.readFileSync(t.settings, "utf8")).toBe("{ not json");
    expect((await t.hooks.uninstall()).ok).toBe(false);
  });

  it("uninstall removes only Squeak's entries, block and scripts", async () => {
    const t = setup();
    fs.writeFileSync(t.settings, JSON.stringify(other));
    fs.mkdirSync(path.dirname(t.agents), { recursive: true });
    fs.writeFileSync(t.agents, "# my notes\n");
    await t.hooks.install();
    const out = await t.hooks.uninstall();
    expect(out.ok).toBe(true);
    expect(out.status.state).toBe("missing");
    expect(JSON.parse(fs.readFileSync(t.settings, "utf8"))).toEqual(other);
    expect(fs.readFileSync(t.agents, "utf8")).toContain("# my notes");
    expect(fs.readFileSync(t.agents, "utf8")).not.toContain("squeak:ask-format");
    expect(fs.existsSync(path.join(t.support, "ask-format.sh"))).toBe(false);
    expect(fs.existsSync(path.join(t.support, "hooks", "fleet-notify.sh"))).toBe(false);
  });
});

const temporaryDirs: string[] = [];

function makeHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-hooks-"));
  temporaryDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (temporaryDirs.length > 0) {
    fs.rmSync(temporaryDirs.pop() as string, { recursive: true, force: true });
  }
});

const ourCommand = { type: "command", command: "SQUEAK_AGENT=claude /tmp/hooks/fleet-notify.sh", timeout: 5 };

describe("hook-install", () => {
  it("upgrades an entry an older install wrote, instead of leaving it stale", () => {
    // An install from before a rename set a different variable; the new
    // script would not see it and would report the wrong agent.
    const stale = { type: "command", command: "OLD_AGENT=codex /tmp/hooks/fleet-notify.sh", timeout: 5 };
    const other = { type: "command", command: "/usr/local/bin/some-other-tool", timeout: 5 };
    const existing = { hooks: { Stop: [{ hooks: [stale, other] }] } };
    const { config, changed } = mergeHookConfig(existing, ["Stop"], ourCommand);
    expect(changed).toBe(true);
    const entries = (config.hooks as Record<string, Array<{ hooks: Array<{ command: string }> }>>).Stop![0]!.hooks;
    expect(entries.map((entry) => entry.command)).toEqual([ourCommand.command, other.command]);
  });

  it("removes only our entries", () => {
    const existing = {
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: "/some/other/tool/stop-hook" }] }, { hooks: [ourCommand] }],
        Notification: [{ hooks: [ourCommand] }],
      },
    };

    const { config, changed } = removeHookConfig(existing);
    const hooks = config.hooks as Record<string, { hooks: { command: string }[] }[]>;

    expect(changed).toBe(true);
    expect(hooks.Stop).toHaveLength(1);
    expect(hooks.Stop?.[0]?.hooks?.[0]?.command).toBe("/some/other/tool/stop-hook");
    // An event left with no hooks at all is dropped rather than left empty.
    expect(hooks.Notification).toBeUndefined();
  });

  it("cannot stall an agent", () => {
    const script = renderHookScript({ agent: "claude", port: 8477, tokenPath: "/tmp/token" });

    // These three are the whole safety story for installing into somebody's
    // global agent config: bounded, backgrounded, and always successful.
    expect(script).toContain("-m 2");
    expect(script).toMatch(/--data-binary @- >\/dev\/null 2>&1 &/);
    expect(script.trimEnd().endsWith("exit 0")).toBe(true);
  });

  it("round-trips cleanly through uninstall", () => {
    const home = makeHome();
    const paths = defaultHookInstallPaths(path.join(home, "support"), home);
    fs.mkdirSync(path.dirname(paths.claudeSettingsPath), { recursive: true });
    fs.writeFileSync(
      paths.claudeSettingsPath,
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "/other/tool" }] }] } }),
    );

    installFleetHooks({ paths, port: 8477 });
    uninstallFleetHooks(paths);

    expect(fleetHooksInstalled(paths)).toBe(false);
    const settings = JSON.parse(fs.readFileSync(paths.claudeSettingsPath, "utf8")) as {
      hooks: Record<string, { hooks: { command: string }[] }[]>;
    };
    expect(settings.hooks.Stop?.[0]?.hooks?.[0]?.command).toBe("/other/tool");
  });
});

// from hook-protocol
const receivedAt = "2026-09-20T12:00:00.000Z";

// from hook-protocol
function event(overrides: Partial<HookEvent>): HookEvent {
  return {
    agent: "claude",
    event: "Stop",
    sessionId: "abc",
    cwd: null,
    transcriptPath: null,
    message: null,
    toolName: null,
    receivedAt,
    ...overrides,
  };
}

describe("hook-protocol", () => {
  it("reads Claude Code's payload shape", () => {
    const event = normalizeHookPayload(
      "claude",
      {
        hook_event_name: "Notification",
        session_id: "abc",
        transcript_path: "/tmp/abc.jsonl",
        cwd: "/Users/someone/repo",
        message: "Claude needs your permission to use Bash",
      },
      receivedAt,
    );

    expect(event?.event).toBe("Notification");
    expect(event?.sessionId).toBe("abc");
    expect(event?.transcriptPath).toBe("/tmp/abc.jsonl");
  });

  it("separates a permission prompt from an idle wait", () => {
    expect(classifyNotification("Claude needs your permission to use Bash")).toBe("awaiting_approval");
    expect(classifyNotification("Claude is waiting for your input")).toBe("awaiting_input");
  });

  it("maps lifecycle events onto fleet states", () => {
    expect(stateFromHookEvent(event({ event: "Stop" }))).toBe("finished");
    expect(stateFromHookEvent(event({ event: "UserPromptSubmit" }))).toBe("working");
    // Conductor starts a chat's process when you open it or start typing; no turn has begun.
    expect(stateFromHookEvent(event({ event: "SessionStart" }))).toBeNull();
    expect(stateFromHookEvent(event({ event: "Interrupt" }))).toBe("idle");
    expect(stateFromHookEvent(event({ event: "SessionEnd" }))).toBe("idle");
  });

  it("PostToolUse and PermissionDenied clear a blocked state to working", () => {
    expect(stateFromHookEvent(event({ event: "PostToolUse" }))).toBe("working");
    expect(stateFromHookEvent(event({ event: "PermissionDenied" }))).toBe("working");
  });
});
