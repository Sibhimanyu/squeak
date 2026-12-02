import childProcess, { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

import { allowRealMachine } from "./real-machine.js";
import {
  PROTECTED_HOME_SUBPATHS,
  blockedCommandReason,
  clearGuardViolations,
  guardViolations,
  guardRealHome,
  guardTempHome,
  isGuardActive,
  protectedRootFor,
} from "./safety-guard.js";

// These tests provoke refusals on purpose; the file-level "no swallowed refusals" check would otherwise fail them.
afterEach(() => clearGuardViolations());

const realSupport = () => path.join(guardRealHome(), "Library", "Application Support", "squeak");

describe("environment", () => {
  it("points HOME and every config location at a per-worker temp dir", () => {
    const temp = guardTempHome();
    expect(temp.startsWith(fs.realpathSync(os.tmpdir()))).toBe(true);
    expect(process.env.HOME).toBe(temp);
    expect(os.homedir()).toBe(temp);
    expect(os.userInfo().homedir).toBe(temp);
    for (const key of ["SQUEAK_SUPPORT_DIR", "SQUEAK_ENV_PATH", "SQUEAK_DB_PATH", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]) {
      expect(process.env[key]?.startsWith(temp), key).toBe(true);
    }
    expect(guardRealHome()).not.toBe(temp);
    expect(fs.existsSync(temp)).toBe(true);
  });

  it("protects exactly the documented real locations", () => {
    expect(PROTECTED_HOME_SUBPATHS).toEqual([
      "Library/Application Support/squeak",
      "Library/Application Support/Squeak Mac",
      ".claude",
      ".codex",
      "Library/LaunchAgents",
    ]);
    const home = "/Users/x";
    expect(protectedRootFor("/Users/x/.claude/projects/a", home)).toBe("/Users/x/.claude");
    expect(protectedRootFor("/Users/x/Library/Application Support/squeak/.env", home)).toBeDefined();
    expect(protectedRootFor("/Users/x/Library/Application Support/Squeak Mac/a", home)).toBeDefined();
    expect(protectedRootFor("/Users/x/.claudette", home)).toBeUndefined();
    expect(protectedRootFor("/Users/x/Documents/a", home)).toBeUndefined();
    expect(protectedRootFor("/tmp/.claude", home)).toBeUndefined();
  });
});

describe("filesystem writes", () => {
  const envFile = () => path.join(realSupport(), ".env");

  it("refuses every sync write API under the real support dir", () => {
    const file = envFile();
    expect(() => fs.writeFileSync(file, "x")).toThrow(/TEST SAFETY GUARD.*real machine/s);
    expect(() => fs.appendFileSync(file, "x")).toThrow(/TEST SAFETY GUARD/);
    expect(() => fs.mkdirSync(path.join(realSupport(), "d"), { recursive: true })).toThrow(/TEST SAFETY GUARD/);
    expect(() => fs.renameSync(path.join(os.tmpdir(), "nope"), file)).toThrow(/TEST SAFETY GUARD/);
    expect(() => fs.copyFileSync(path.join(os.tmpdir(), "nope"), file)).toThrow(/TEST SAFETY GUARD/);
    expect(() => fs.cpSync(os.tmpdir(), file)).toThrow(/TEST SAFETY GUARD/);
    expect(() => fs.rmSync(file, { force: true })).toThrow(/TEST SAFETY GUARD/);
    expect(() => fs.rmdirSync(realSupport())).toThrow(/TEST SAFETY GUARD/);
    expect(() => fs.unlinkSync(file)).toThrow(/TEST SAFETY GUARD/);
    expect(() => fs.createWriteStream(file)).toThrow(/TEST SAFETY GUARD/);
    expect(() => fs.openSync(file, "w")).toThrow(/TEST SAFETY GUARD/);
    expect(() => fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT)).toThrow(/TEST SAFETY GUARD/);
  });

  it("the async forms throw or reject loudly too", async () => {
    const file = envFile();
    const attempts: Array<() => unknown> = [
      () => fsPromises.writeFile(file, "x"),
      () => fsPromises.appendFile(file, "x"),
      () => fsPromises.mkdir(path.join(realSupport(), "d")),
      () => fsPromises.rm(file, { force: true }),
      () => fsPromises.unlink(file),
      () => fsPromises.open(file, "a"),
      () => fs.promises.writeFile(path.join(guardRealHome(), ".codex", "config.toml"), "x"),
    ];
    for (const attempt of attempts) {
      let message = "";
      try {
        await attempt();
      } catch (error) {
        message = String(error);
      }
      expect(message).toMatch(/TEST SAFETY GUARD/);
    }
    expect(() => fs.writeFile(file, "x", () => undefined)).toThrow(/TEST SAFETY GUARD/);
  });

  it("names the path and how to fix it", () => {
    let message = "";
    try {
      fs.writeFileSync(path.join(guardRealHome(), ".claude", "settings.json"), "{}");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(path.join(guardRealHome(), ".claude", "settings.json"));
    expect(message).toContain("temp dir");
    expect(message).toContain("allowRealMachine");
  });

  it("allows reads of real locations", () => {
    expect(() => fs.existsSync(envFile())).not.toThrow();
    expect(() => fs.readdirSync(guardRealHome())).not.toThrow();
    expect(() => fs.openSync(path.join(guardRealHome(), "."), "r")).not.toThrow();
  });

  it("allows writes under the temp home and os.tmpdir", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-ok-"));
    fs.writeFileSync(path.join(dir, "a"), "x");
    fs.writeFileSync(path.join(guardTempHome(), "a"), "x");
    fs.mkdirSync(path.join(guardTempHome(), "Library", "LaunchAgents"), { recursive: true });
    fs.rmSync(dir, { recursive: true });
  });

  it("guards better-sqlite3 opens of real paths but not :memory: or temp files", () => {
    const require = createRequire(import.meta.url);
    const Database = require("better-sqlite3") as new (f: string, o?: object) => { close(): void };
    expect(() => new Database(path.join(realSupport(), "squeak.db"))).toThrow(/TEST SAFETY GUARD/);
    new Database(":memory:").close();
    new Database(path.join(guardTempHome(), "ok.db")).close();
  });
});

describe("live ports", () => {
  it("refuses fetch, http and net connections to 8477 and 8479 on loopback", async () => {
    await expect(fetch("http://127.0.0.1:8477/state")).rejects.toThrow(/TEST SAFETY GUARD.*8477/s);
    await expect(fetch("http://localhost:8479/x")).rejects.toThrow(/TEST SAFETY GUARD.*8479/s);
    expect(() => http.request({ host: "127.0.0.1", port: 8477, path: "/" }).end()).toThrow(/TEST SAFETY GUARD/);
    expect(() => net.connect(8479, "127.0.0.1")).toThrow(/TEST SAFETY GUARD/);
    expect(() => net.connect({ port: 8477 })).toThrow(/TEST SAFETY GUARD/);
  });

  it("allows other ports and servers the test started itself", async () => {
    const server = http.createServer((_req, res) => res.end("ok")).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as net.AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/`);
    expect(await response.text()).toBe("ok");
    server.close();
  });
});

describe("machine commands", () => {
  it("classifies blocked commands", () => {
    for (const bin of ["pmset", "launchctl", "caffeinate", "osascript", "sudo", "networksetup", "systemsetup"]) {
      expect(blockedCommandReason(`/usr/bin/${bin}`, ["x"]), bin).toBe(bin);
    }
    expect(blockedCommandReason("defaults", ["write", "a", "b"])).toBe("defaults write");
    expect(blockedCommandReason("defaults", ["read", "a"])).toBeUndefined();
    expect(blockedCommandReason("bash", ["-c", "sudo -n pmset -a powermode 1"])).toBe("sudo");
    expect(blockedCommandReason("git", ["status"])).toBeUndefined();
    expect(blockedCommandReason("node", ["-e", "1"])).toBeUndefined();
  });

  it("throws on every child_process entry point", async () => {
    expect(() => spawn("/usr/bin/pmset", ["-a", "powermode", "1"])).toThrow(/TEST SAFETY GUARD.*pmset/s);
    expect(() => childProcess.spawnSync("caffeinate", ["-u", "-t", "2"])).toThrow(/TEST SAFETY GUARD/);
    expect(() => execFile("/bin/launchctl", ["list"], () => undefined)).toThrow(/TEST SAFETY GUARD/);
    expect(() => childProcess.execFileSync("/usr/bin/osascript", ["-e", "1"])).toThrow(/TEST SAFETY GUARD/);
    expect(() => childProcess.exec("sudo -n true", () => undefined)).toThrow(/TEST SAFETY GUARD/);
    expect(() => childProcess.execSync("networksetup -listallhardwareports")).toThrow(/TEST SAFETY GUARD/);
    expect(() => childProcess.execSync("echo hi && systemsetup -gettimezone")).toThrow(/TEST SAFETY GUARD/);
    expect(() => spawn("defaults", ["write", "com.apple.dock", "x", "1"])).toThrow(/TEST SAFETY GUARD/);
    await expect(promisify(execFile)("/usr/bin/pmset", ["-g"])).rejects.toThrow(/TEST SAFETY GUARD/);
  });

  it("still runs ordinary commands, and promisify(execFile) keeps resolving { stdout }", async () => {
    const { stdout } = await promisify(execFile)("echo", ["hi"]);
    expect(stdout.trim()).toBe("hi");
    expect(childProcess.execFileSync("echo", ["ok"]).toString().trim()).toBe("ok");
    expect(childProcess.execSync("echo fine").toString().trim()).toBe("fine");
  });
});

describe("opt-in", () => {
  it("allowRealMachine demands a reason and nothing in the repo uses it by default", () => {
    expect(isGuardActive()).toBe(true);
    expect(() => allowRealMachine("")).toThrow(/real reason/);
    expect(() => allowRealMachine("short")).toThrow(/real reason/);
    expect(isGuardActive()).toBe(true);
  });
});

describe("swallowed refusals", () => {
  it("records every refusal so a test that catches the error still fails its file", () => {
    clearGuardViolations();
    try {
      fs.writeFileSync(path.join(guardRealHome(), ".codex", "x"), "x");
    } catch {
      // swallowed on purpose
    }
    expect(guardViolations()).toHaveLength(1);
    expect(guardViolations()[0]).toMatch(/TEST SAFETY GUARD/);
  });
});
