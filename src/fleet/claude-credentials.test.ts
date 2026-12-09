import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeAccountSwitcher, type ClaudeAccountPaths } from "./claude-accounts.js";

import { parseCredentials, readClaudeKeychain, resolveClaudeCredentials } from "./claude-credentials.js";

const NOW = 1_800_000_000_000;
const SECRET = "sk-ant-oat01-SECRET-TOKEN";

function creds(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    claudeAiOauth: {
      accessToken: SECRET,
      expiresAt: NOW + 3_600_000,
      scopes: ["user:inference", "user:profile"],
      ...over,
    },
  });
}

function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "squeak-creds-"));
}

function write(dir: string, text: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, ".credentials.json"), text);
}

describe("resolveClaudeCredentials", () => {
  it("reads the default ~/.claude file and never touches the Keychain when it exists", async () => {
    const home = tempHome();
    write(path.join(home, ".claude"), creds());
    const readKeychain = vi.fn(async () => creds({ accessToken: "other" }));
    const result = await resolveClaudeCredentials({
      env: {},
      homedir: () => home,
      platform: "darwin",
      now: () => NOW,
      readKeychain,
    });
    expect(result).toEqual({ ok: true, accessToken: SECRET });
    expect(readKeychain).not.toHaveBeenCalled();
  });

  it("uses CLAUDE_CONFIG_DIR exclusively, and never the global Keychain", async () => {
    const home = tempHome();
    const custom = tempHome();
    write(path.join(home, ".claude"), creds({ accessToken: "default-account" }));
    write(custom, creds({ accessToken: "custom-account" }));
    const readKeychain = vi.fn(async () => creds());
    const deps = { homedir: () => home, platform: "darwin" as const, now: () => NOW, readKeychain };
    expect(await resolveClaudeCredentials({ ...deps, env: { CLAUDE_CONFIG_DIR: custom } })).toEqual({
      ok: true,
      accessToken: "custom-account",
    });
    const empty = tempHome();
    const missing = await resolveClaudeCredentials({ ...deps, env: { CLAUDE_CONFIG_DIR: empty } });
    expect(missing).toMatchObject({ ok: false });
    expect(JSON.stringify(missing)).toMatch(/selected Claude config directory/);
    expect(JSON.stringify(missing)).not.toMatch(/not signed in on this Mac/);
    expect(readKeychain).not.toHaveBeenCalled();
  });

  it("falls back to the Keychain on macOS only when the default file is missing", async () => {
    const home = tempHome();
    const readKeychain = vi.fn(async () => creds({ accessToken: "from-keychain" }));
    const base = { env: {}, homedir: () => home, now: () => NOW, readKeychain };
    expect(await resolveClaudeCredentials({ ...base, platform: "darwin" })).toEqual({
      ok: true,
      accessToken: "from-keychain",
    });
    expect(readKeychain).toHaveBeenCalledTimes(1);
    expect(await resolveClaudeCredentials({ ...base, platform: "linux" })).toMatchObject({ ok: false });
    expect(readKeychain).toHaveBeenCalledTimes(1);
  });

  it("does not swap an unusable default file for a Keychain token", async () => {
    const home = tempHome();
    write(path.join(home, ".claude"), creds({ expiresAt: NOW - 1 }));
    const readKeychain = vi.fn(async () => creds());
    const result = await resolveClaudeCredentials({
      env: {},
      homedir: () => home,
      platform: "darwin",
      now: () => NOW,
      readKeychain,
    });
    expect(result).toMatchObject({ ok: false });
    expect(readKeychain).not.toHaveBeenCalled();
  });

  it("reports a Keychain failure without its message", async () => {
    const result = await resolveClaudeCredentials({
      env: {},
      homedir: () => tempHome(),
      platform: "darwin",
      now: () => NOW,
      readKeychain: async () => {
        throw new Error(`security: ${SECRET}`);
      },
    });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });
});

describe("parseCredentials", () => {
  it("accepts a live credential with the usage scope", () => {
    expect(parseCredentials(creds(), NOW)).toEqual({ ok: true, accessToken: SECRET });
  });

  it("rejects an expired credential, including one expiring exactly now", () => {
    expect(parseCredentials(creds({ expiresAt: NOW }), NOW)).toMatchObject({ ok: false });
    expect(parseCredentials(creds({ expiresAt: NOW - 1000 }), NOW)).toMatchObject({ ok: false });
  });
});

describe("readClaudeKeychain", () => {
  const account = JSON.stringify({ mcpOAuth: {}, claudeAiOauth: { accessToken: "t" } });
  const toolsOnly = JSON.stringify({ mcpOAuth: {} });

  it("reads the user's own item before one found by service name alone", async () => {
    // A real Mac: a stale "unknown" item with only tool sign-ins came back from a lookup by service alone.
    const lookup = vi.fn(async (who: string | null) => (who === "me" ? account : toolsOnly));
    await expect(readClaudeKeychain(lookup, "me")).resolves.toBe(account);
    expect(lookup).toHaveBeenCalledTimes(1);
  });
});

describe("ClaudeAccountSwitcher", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  function setup(
    options: { accounts?: Record<string, unknown>; active?: string; exe?: boolean; rawConfig?: string } = {},
  ) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-accounts-"));
    dirs.push(dir);
    const accountsDir = path.join(dir, "accounts");
    fs.mkdirSync(accountsDir);
    const accounts = options.accounts ?? {
      work: { emailAddress: "w@x.com", organizationType: "claude_team" },
      home: { emailAddress: "h@x.com", organizationType: "claude_max" },
    };
    for (const [name, meta] of Object.entries(accounts)) {
      fs.writeFileSync(path.join(accountsDir, `${name}.json`), typeof meta === "string" ? meta : JSON.stringify(meta));
    }
    const configFile = path.join(dir, "claude.json");
    fs.writeFileSync(
      configFile,
      options.rawConfig ?? JSON.stringify({ oauthAccount: { emailAddress: options.active ?? "w@x.com" } }),
    );
    const exe = path.join(dir, "claude-swap");
    if (options.exe !== false) fs.writeFileSync(exe, "#!/bin/sh\n", { mode: 0o755 });
    const paths: ClaudeAccountPaths = { accountsDir, configFile, executables: [exe] };
    return { paths, configFile, exe };
  }

  it("runs the script with exactly use and the name, then reports the re-read current", async () => {
    const s = setup();
    const run = vi.fn(async () => {
      fs.writeFileSync(s.configFile, JSON.stringify({ oauthAccount: { emailAddress: "h@x.com" } }));
    });
    const out = await new ClaudeAccountSwitcher(s.paths, run).use("home");
    expect(run).toHaveBeenCalledWith(s.exe, ["use", "home"]);
    expect(out).toEqual({ ok: true, current: "home" });
  });

  it("refuses names that are invalid or not saved, without running anything", async () => {
    const s = setup();
    const run = vi.fn(async () => undefined);
    const switcher = new ClaudeAccountSwitcher(s.paths, run);
    for (const name of ["nobody", "../x", "a b", "", "x".repeat(41), 5, null]) {
      expect((await switcher.use(name)).ok).toBe(false);
    }
    expect(run).not.toHaveBeenCalled();
  });
});
