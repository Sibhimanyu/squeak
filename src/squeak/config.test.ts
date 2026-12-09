import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { databaseUrl, loadSqueakEnv, localPort } from "./config.js";
import { FlagRegistry, flag, initFlags, readFlagFile } from "./flags.js";

const flagDirs: string[] = [];
function supportDir(content?: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-flags-"));
  flagDirs.push(dir);
  if (content !== undefined) fs.writeFileSync(path.join(dir, "flags.json"), content);
  return dir;
}
afterEach(() => {
  initFlags(supportDir());
  for (const dir of flagDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("databaseUrl", () => {
  it("accepts a Realtime Database instance root, normalized", () => {
    expect(databaseUrl("https://squeak-5c9gvo-default-rtdb.asia-southeast1.firebasedatabase.app/")).toBe(
      "https://squeak-5c9gvo-default-rtdb.asia-southeast1.firebasedatabase.app",
    );
    expect(databaseUrl(" https://squeak-5c9gvo-default-rtdb.firebaseio.com ")).toBe(
      "https://squeak-5c9gvo-default-rtdb.firebaseio.com",
    );
  });

  it("refuses anything the phone would refuse, rather than pairing phones to it", () => {
    for (const bad of [
      "http://x-default-rtdb.firebasedatabase.app",
      "https://evil.example.com",
      "https://firebasedatabase.app.evil.com",
      "https://x.firebasedatabase.app/channels",
      "https://x.firebasedatabase.app?ns=y",
      "not a url",
    ]) {
      expect(() => databaseUrl(bad), bad).toThrow(/SQUEAK_REMOTE_DATABASE_URL/);
    }
  });
});

describe("localPort", () => {
  it("pins a valid unprivileged port and otherwise leaves the choice to the system", () => {
    expect(localPort("48500")).toBe(48500);
    expect(localPort(" 8479 ")).toBe(8479);
    for (const bad of [undefined, "", "0", "80", "70000", "abc", "1.5"]) {
      expect(localPort(bad)).toBe(0);
    }
  });
});

describe("loadSqueakEnv", () => {
  it("loads the support folder's .env for the session host, without overriding what is already set", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-env-"));
    const file = path.join(dir, ".env");
    fs.writeFileSync(file, "SQUEAK_FLOTILLA=on\nSQUEAK_TEST_KEEP=from-file\n");
    const saved = { ...process.env };
    try {
      process.env.SQUEAK_ENV_PATH = file;
      delete process.env.SQUEAK_FLOTILLA;
      process.env.SQUEAK_TEST_KEEP = "already";
      loadSqueakEnv();
      expect(process.env.SQUEAK_FLOTILLA).toBe("on");
      expect(process.env.SQUEAK_TEST_KEEP).toBe("already");
    } finally {
      process.env = saved;
    }
  });
});

describe("Cliq secrets in the environment", () => {
  const KEYS = [
    "SQUEAK_ENV_PATH",
    "SQUEAK_CLIQ_RELAY_ID",
    "SQUEAK_CLIQ_RELAY_SECRET",
    "SQUEAK_CLIQ_KEY",
    "SQUEAK_CLIQ_WEBHOOK_URL",
    "SQUEAK_CLIQ_OWNER_ID",
    "SQUEAK_CLIQ_OWNER_EMAIL",
  ] as const;

  it("reads them into the config, then drops them from process.env so agents and their commands never inherit them", async () => {
    const { loadSqueakConfig } = await import("./config.js");
    const { redactLogString, forgetSecrets } = await import("../utils/log-redact.js");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-config-cliq-"));
    const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
    try {
      const envPath = path.join(dir, ".env");
      fs.writeFileSync(
        envPath,
        [
          "SQUEAK_CLIQ_RELAY_ID=relay-id-for-config-test",
          "SQUEAK_CLIQ_RELAY_SECRET=secret-for-config-test-0123456789",
          "SQUEAK_CLIQ_KEY=key-for-config-test-0123456789",
          "SQUEAK_CLIQ_WEBHOOK_URL=https://cliq.zoho.in/api/v2/bots/squeak/message?zapikey=zap-for-config-test-0123",
          "SQUEAK_CLIQ_OWNER_ID=owner-for-config-test",
          "SQUEAK_CLIQ_OWNER_EMAIL=owner@config-test.example",
          "",
        ].join("\n"),
      );
      for (const key of KEYS) delete process.env[key];
      process.env.SQUEAK_ENV_PATH = envPath;

      const first = loadSqueakConfig();
      expect(first.cliqTwoWay).toMatchObject({ relaySecret: "secret-for-config-test-0123456789" });
      expect(first.cliqWebhookUrl).toContain("zap-for-config-test-0123");
      for (const key of KEYS.slice(1)) expect(process.env[key], key).toBeUndefined();

      // A later load (the session host reads the config too) finds them again in the file.
      expect(loadSqueakConfig().cliqTwoWay).toMatchObject({ relaySecret: "secret-for-config-test-0123456789" });

      // And the logger now knows them: the secret and the key inside the webhook URL.
      const line = redactLogString(
        "x secret-for-config-test-0123456789 y zap-for-config-test-0123 z owner@config-test.example",
      );
      expect(line).toBe("x [REDACTED] y [REDACTED] z [REDACTED]");
    } finally {
      for (const key of KEYS) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      forgetSecrets();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("flags.json", () => {
  it("overrides the default, and the environment wins over the file", () => {
    const registry = new FlagRegistry(readFlagFile(supportDir('{"remote.local": false, "askFormat": false}')));
    expect(registry.resolve("remote.local", {})).toEqual({ value: false, source: "file" });
    expect(registry.resolve("remote.verbose", {})).toEqual({ value: true, source: "default" });
    expect(registry.resolve("remote.local", { SQUEAK_REMOTE_LOCAL: "on" })).toEqual({ value: true, source: "env" });
    expect(registry.resolve("askFormat", { SQUEAK_ASK_FORMAT: "off" })).toEqual({ value: false, source: "env" });
  });

  it("is read once at initFlags and drives flag()", () => {
    const dir = supportDir('{"remote.verbose": false}');
    initFlags(dir);
    fs.writeFileSync(path.join(dir, "flags.json"), "{}");
    expect(flag("remote.verbose", {})).toBe(false);
  });

  it("ignores a missing, invalid, non-object file and unknown or non-boolean entries", () => {
    expect(readFlagFile(supportDir())).toEqual({});
    expect(readFlagFile(supportDir("{nope"))).toEqual({});
    expect(readFlagFile(supportDir("[true]"))).toEqual({});
    expect(readFlagFile(supportDir('{"remote.local": "off", "nope": true, "caffeinate": false}'))).toEqual({
      caffeinate: false,
    });
  });
});
