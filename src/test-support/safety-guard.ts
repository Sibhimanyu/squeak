// The test safety guard: makes it impossible for a vitest process to change the owner's real machine.
// Installed by `vitest-setup.ts` (vitest.config.ts `setupFiles`) before every test file. See docs/agents/testing.md.
//
// What it does, in order:
//   1. Remembers the REAL home, then points HOME and every Squeak/Claude/Codex config location at a fresh temp dir.
//   2. Throws when code WRITES under a real config location (fs, fs/promises, better-sqlite3).
//   3. Throws when code connects to the live daemon/host ports (8477, 8479) without a server of its own there.
//   4. Throws when code runs pmset, launchctl, caffeinate, osascript, `defaults write`, sudo, networksetup or
//      systemsetup through node:child_process (a test that mocks node:child_process or injects a runner never gets here).
import childProcess from "node:child_process";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { createRequire } from "node:module";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

/** Real-machine locations a test must never write to, relative to the real home. */
export const PROTECTED_HOME_SUBPATHS = [
  "Library/Application Support/squeak",
  "Library/Application Support/Squeak Mac",
  ".claude",
  ".codex",
  "Library/LaunchAgents",
] as const;

/** Binaries a test process may never run for real. `defaults` is blocked only for write/delete/import/rename. */
export const BLOCKED_BINARIES = [
  "pmset",
  "launchctl",
  "caffeinate",
  "osascript",
  "sudo",
  "networksetup",
  "systemsetup",
] as const;

/** The live daemon and session host. */
export const LIVE_PORTS = [8477, 8479] as const;

const STATE_KEY = Symbol.for("squeak.testSafetyGuard");

interface GuardState {
  realHome: string;
  tempHome: string;
  /** Environment as it was before the guard (for allowRealMachine). */
  originalEnv: Record<string, string | undefined>;
  allowed: string | null;
  /** Every refusal, so a test that swallows the thrown error still fails its file (vitest-setup.ts). */
  violations: string[];
  listeningPorts: Map<net.Server, number>;
  originalHomedir: () => string;
  originalUserInfo: typeof os.userInfo;
}

type GlobalWithGuard = typeof globalThis & { [STATE_KEY]?: GuardState };

export function guardState(): GuardState | undefined {
  return (globalThis as GlobalWithGuard)[STATE_KEY];
}

export function isGuardActive(): boolean {
  const state = guardState();
  return state !== undefined && state.allowed === null;
}

/** The temp HOME this process runs under; throws when the guard is not installed. */
export function guardTempHome(): string {
  const state = guardState();
  if (!state) throw new Error("test safety guard is not installed");
  return state.tempHome;
}

export function guardRealHome(): string {
  const state = guardState();
  if (!state) throw new Error("test safety guard is not installed");
  return state.realHome;
}

function protectedRoots(realHome: string): string[] {
  return PROTECTED_HOME_SUBPATHS.map((sub) => path.join(realHome, sub));
}

function within(candidate: string, root: string): boolean {
  return candidate === root || candidate.startsWith(root + path.sep);
}

/** Returns the protected root `target` falls under, or undefined. */
export function protectedRootFor(target: string, realHome: string): string | undefined {
  const resolved = path.resolve(target);
  for (const root of protectedRoots(realHome)) {
    if (within(resolved, root)) return root;
    // macOS spells the same folder through /private or case differences; compare case-insensitively as well.
    if (within(resolved.toLowerCase(), root.toLowerCase())) return root;
  }
  return undefined;
}

function toPath(arg: unknown): string | undefined {
  if (typeof arg === "string") return arg;
  if (arg instanceof URL) return arg.protocol === "file:" ? arg.pathname : undefined;
  if (Buffer.isBuffer(arg)) return arg.toString();
  return undefined;
}

function record(error: Error): Error {
  guardState()?.violations.push(error.message.split(". ")[0] ?? error.message);
  return error;
}

/** Refusals recorded in this process since the last clear. */
export function guardViolations(): readonly string[] {
  return guardState()?.violations ?? [];
}

export function clearGuardViolations(): void {
  const state = guardState();
  if (state) state.violations.length = 0;
}

function writeBlocked(op: string, target: string, root: string): Error {
  return record(
    new Error(
      `TEST SAFETY GUARD: ${op}(${JSON.stringify(target)}) would WRITE under the real machine location ${root}. ` +
        `Tests must never touch the owner's real files. Fix: write under a temp dir (fs.mkdtempSync(path.join(os.tmpdir(), "x-"))), ` +
        `or pass a temp path (SQUEAK_ENV_PATH, a support-dir argument, an injected store). ` +
        `HOME is already a per-worker temp dir, so this path came from the real home computed another way ` +
        `(os.userInfo(), a hard-coded "~/Library/Application Support/squeak" or an absolute /Users/... path). ` +
        `Only if the test truly needs the real machine: allowRealMachine("why") from src/test-support/real-machine.ts.`,
    ),
  );
}

const WRITE_FLAG = /[wa+]/;

function flagsWrite(flags: unknown): boolean {
  if (flags === undefined || flags === null) return false;
  if (typeof flags === "number") {
    return (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_APPEND)) !== 0;
  }
  return typeof flags === "string" && WRITE_FLAG.test(flags);
}

function check(op: string, args: unknown[], pathArgIndexes: number[]): void {
  const state = guardState();
  if (!state || state.allowed !== null) return;
  for (const index of pathArgIndexes) {
    const target = toPath(args[index]);
    if (target === undefined) continue;
    const root = protectedRootFor(target, state.realHome);
    if (root) throw writeBlocked(op, target, root);
  }
}

/** [function name, indexes of path arguments that are written, opening flags argument index (open-style)] */
const FS_WRITERS: Array<[string, number[]]> = [
  ["writeFile", [0]],
  ["appendFile", [0]],
  ["mkdir", [0]],
  ["rename", [0, 1]],
  ["copyFile", [1]],
  ["cp", [1]],
  ["rm", [0]],
  ["rmdir", [0]],
  ["unlink", [0]],
  ["createWriteStream", [0]],
  ["truncate", [0]],
  ["symlink", [1]],
  ["link", [1]],
  ["mkdtemp", [0]],
  ["chmod", [0]],
  ["utimes", [0]],
];

const patchedMarker = Symbol.for("squeak.testSafetyGuard.patched");

function patchObject(target: Record<string, unknown>, label: string): void {
  for (const [name, indexes] of FS_WRITERS) {
    for (const variant of [name, `${name}Sync`]) {
      const original = target[variant];
      if (typeof original !== "function" || (original as unknown as Record<symbol, unknown>)[patchedMarker]) continue;
      const wrapped = function (this: unknown, ...args: unknown[]) {
        if (label === "fs/promises") {
          try {
            check(`${label}.${variant}`, args, indexes);
          } catch (error) {
            return Promise.reject(error);
          }
        } else {
          check(`${label}.${variant}`, args, indexes);
        }
        return (original as (...a: unknown[]) => unknown).apply(this, args);
      };
      copyProps(original as object, wrapped);
      (wrapped as unknown as Record<symbol, unknown>)[patchedMarker] = true;
      target[variant] = wrapped;
    }
  }
  const open = target.open;
  if (typeof open === "function" && !(open as unknown as Record<symbol, unknown>)[patchedMarker]) {
    wrapOpen(target, "open", label);
  }
  const openSync = target.openSync;
  if (typeof openSync === "function" && !(openSync as unknown as Record<symbol, unknown>)[patchedMarker]) {
    wrapOpen(target, "openSync", label);
  }
}

function wrapOpen(target: Record<string, unknown>, name: string, label: string): void {
  const original = target[name] as (...a: unknown[]) => unknown;
  const wrapped = function (this: unknown, ...args: unknown[]) {
    if (flagsWrite(args[1])) {
      if (label === "fs/promises") {
        try {
          check(`${label}.${name}`, args, [0]);
        } catch (error) {
          return Promise.reject(error);
        }
      } else {
        check(`${label}.${name}`, args, [0]);
      }
    }
    return original.apply(this, args);
  };
  copyProps(original, wrapped);
  (wrapped as unknown as Record<symbol, unknown>)[patchedMarker] = true;
  target[name] = wrapped;
}

function copyProps(from: object, to: object): void {
  for (const key of Reflect.ownKeys(from)) {
    if (key === "length" || key === "name" || key === "prototype" || key === Symbol.for("nodejs.util.promisify.custom"))
      continue;
    const descriptor = Object.getOwnPropertyDescriptor(from, key);
    if (descriptor) Object.defineProperty(to, key, descriptor);
  }
}

function installFsGuard(): void {
  patchObject(fs as unknown as Record<string, unknown>, "fs");
  patchObject(fsPromises as unknown as Record<string, unknown>, "fs/promises");
  // fs.promises is the same object as fs/promises; fs.constants stays untouched.
  // Callback-style fs.writeFile etc. are covered above (same names); fs.promises.open returns a FileHandle (flags checked).
}

function installSqliteGuard(): void {
  const require = createRequire(import.meta.url);
  let resolved: string;
  try {
    resolved = require.resolve("better-sqlite3");
  } catch {
    return;
  }
  const Original = require("better-sqlite3") as new (file?: unknown, options?: { readonly?: boolean }) => unknown;
  const cached = require.cache[resolved];
  if ((Original as unknown as Record<symbol, unknown>)[patchedMarker]) return;
  class Guarded extends (Original as new (...a: unknown[]) => object) {
    constructor(file?: unknown, options?: { readonly?: boolean }) {
      const state = guardState();
      const target = toPath(file);
      if (state && state.allowed === null && target && !options?.readonly && target !== ":memory:") {
        const root = protectedRootFor(target, state.realHome);
        if (root) throw writeBlocked("better-sqlite3 open", target, root);
      }
      super(file, options);
    }
  }
  copyProps(Original, Guarded);
  (Guarded as unknown as Record<symbol, unknown>)[patchedMarker] = true;
  if (cached) cached.exports = Guarded;
}

// ---- network -------------------------------------------------------------------------------------------------

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0", "::", "127.0.0.2"]);

function liveConnectionError(host: string, port: number): Error {
  return record(
    new Error(
      `TEST SAFETY GUARD: connection to ${host}:${port} is the owner's LIVE ${port === 8477 ? "daemon" : "session host"}. ` +
        `A test must start its own server (listen on port 0 and use the port it reports) or inject a fake client/fetch. ` +
        `Only if the test truly needs the live machine: allowRealMachine("why") from src/test-support/real-machine.ts.`,
    ),
  );
}

function ownServerOn(port: number): boolean {
  const state = guardState();
  if (!state) return false;
  for (const listening of state.listeningPorts.values()) if (listening === port) return true;
  return false;
}

/** Throws when `host:port` is a live Squeak port with no test server of its own. Exported for the guard's tests. */
export function assertNotLive(host: string | undefined, port: number | string | undefined): void {
  const state = guardState();
  if (!state || state.allowed !== null) return;
  const numeric = Number(port);
  if (!(LIVE_PORTS as readonly number[]).includes(numeric)) return;
  const normalised = (host ?? "localhost").toLowerCase();
  if (!LOOPBACK.has(normalised)) return;
  if (ownServerOn(numeric)) return;
  throw liveConnectionError(normalised, numeric);
}

function installNetworkGuard(): void {
  const state = guardState();
  if (!state) return;
  const proto = net.Socket.prototype as unknown as Record<string | symbol, unknown>;
  if (!proto[patchedMarker]) {
    const originalConnect = net.Socket.prototype.connect as (...a: unknown[]) => unknown;
    const connect = function (this: net.Socket, ...args: unknown[]) {
      // net.connect() hands over already-normalised arguments: [options, callback].
      const normalised = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
      const first = normalised[0];
      if (first && typeof first === "object" && !Array.isArray(first)) {
        const o = first as { port?: number | string; host?: string; path?: string };
        if (o.path === undefined) assertNotLive(o.host, o.port);
      } else if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) {
        assertNotLive(typeof normalised[1] === "string" ? normalised[1] : undefined, first);
      }
      return originalConnect.apply(this, args);
    };
    net.Socket.prototype.connect = connect as typeof net.Socket.prototype.connect;
    proto[patchedMarker] = true;

    // Track servers the test started itself so connecting to them stays legal.
    const originalEmit = net.Server.prototype.emit as (...a: unknown[]) => boolean;
    net.Server.prototype.emit = function (this: net.Server, event: string | symbol, ...rest: unknown[]) {
      const current = guardState();
      if (current) {
        if (event === "listening") {
          const address = this.address();
          if (address && typeof address === "object") current.listeningPorts.set(this, address.port);
        } else if (event === "close") {
          current.listeningPorts.delete(this);
        }
      }
      return originalEmit.call(this, event, ...rest);
    } as typeof net.Server.prototype.emit;
  }

  for (const [mod, scheme] of [
    [http, "http"],
    [https, "https"],
  ] as const) {
    for (const name of ["request", "get"] as const) {
      const original = mod[name] as unknown as ((...a: unknown[]) => unknown) & Record<symbol, unknown>;
      if (original[patchedMarker]) continue;
      const wrapped = function (this: unknown, ...args: unknown[]) {
        const first = args[0];
        if (typeof first === "string" || first instanceof URL) {
          const url = new URL(String(first));
          assertNotLive(url.hostname, url.port || (scheme === "https" ? 443 : 80));
        } else if (first && typeof first === "object") {
          const o = first as { host?: string; hostname?: string; port?: number | string };
          assertNotLive(o.hostname ?? o.host, o.port ?? (scheme === "https" ? 443 : 80));
        }
        return original.apply(this, args);
      } as typeof original;
      copyProps(original, wrapped);
      wrapped[patchedMarker] = true;
      (mod as unknown as Record<string, unknown>)[name] = wrapped;
    }
  }

  const fetchHolder = globalThis as unknown as { fetch?: typeof fetch & Record<symbol, unknown> };
  const originalFetch = fetchHolder.fetch;
  if (originalFetch && !originalFetch[patchedMarker]) {
    const guardedFetch = function (input: unknown, init?: unknown) {
      try {
        const raw =
          typeof input === "string" ? input : input instanceof URL ? input.href : (input as { url?: string })?.url;
        if (raw) {
          const url = new URL(raw);
          const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
          assertNotLive(url.hostname, port);
        }
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("TEST SAFETY GUARD")) return Promise.reject(error);
      }
      return (originalFetch as (...a: unknown[]) => Promise<Response>)(input, init);
    } as typeof fetch & Record<symbol, unknown>;
    guardedFetch[patchedMarker] = true;
    fetchHolder.fetch = guardedFetch;
  }
}

// ---- child processes -----------------------------------------------------------------------------------------

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const DEFAULTS_WRITE = /^(write|delete|import|rename|remove)$/;

/** Why `command args` must not run for real, or undefined when it may. Exported for the guard's tests. */
export function blockedCommandReason(
  command: string,
  args: readonly string[] = [],
  viaShell = false,
): string | undefined {
  const base = path.basename(command.trim().split(/\s+/)[0] ?? "");
  if ((BLOCKED_BINARIES as readonly string[]).includes(base)) return base;
  if (base === "defaults" && args.some((arg) => DEFAULTS_WRITE.test(arg))) return "defaults write";
  if (SHELLS.has(base)) {
    const at = args.indexOf("-c");
    const script = at >= 0 ? args[at + 1] : undefined;
    if (typeof script === "string") return blockedShellScript(script);
  }
  if (viaShell) return blockedShellScript([command, ...args].join(" "));
  return undefined;
}

function blockedShellScript(script: string): string | undefined {
  const match =
    /(?:^|[\s;&|(`$/])(pmset|launchctl|caffeinate|osascript|sudo|networksetup|systemsetup)(?=$|[\s;&|)`])/.exec(script);
  if (match) return match[1];
  if (/(?:^|[\s;&|(/])defaults\s+(write|delete|import|rename|remove)\b/.test(script)) return "defaults write";
  return undefined;
}

function commandBlocked(binary: string): Error {
  return record(
    new Error(
      `TEST SAFETY GUARD: a test process tried to run "${binary}" for real. That changes the owner's actual Mac ` +
        `(power mode, launch agents, sleep, volume, Wi-Fi...). Fix: inject a runner into the code under test ` +
        `(every machine-changing module takes one; see docs/agents/testing.md) or vi.mock("node:child_process") ` +
        `in this test file. Only if the test truly needs the real machine: allowRealMachine("why") from src/test-support/real-machine.ts.`,
    ),
  );
}

function assertCommandAllowed(command: unknown, args: unknown, options: unknown): void {
  const state = guardState();
  if (!state || state.allowed !== null) return;
  if (typeof command !== "string") return;
  const argv = Array.isArray(args) ? args.filter((a): a is string => typeof a === "string") : [];
  const opts = (Array.isArray(args) ? options : args) as { shell?: unknown } | undefined;
  const viaShell = Boolean(opts && typeof opts === "object" && opts.shell);
  const reason = blockedCommandReason(command, argv, viaShell);
  if (reason) throw commandBlocked(reason);
}

function installChildProcessGuard(): void {
  const cp = childProcess as unknown as Record<string, unknown>;
  const names = ["spawn", "spawnSync", "execFile", "execFileSync"] as const;
  for (const name of names) {
    const original = cp[name] as ((...a: unknown[]) => unknown) & Record<symbol, unknown>;
    if (typeof original !== "function" || original[patchedMarker]) continue;
    const wrapped = function (this: unknown, ...args: unknown[]) {
      assertCommandAllowed(args[0], args[1], args[2]);
      return original.apply(this, args);
    } as ((...a: unknown[]) => unknown) & Record<symbol, unknown>;
    copyProps(original, wrapped);
    if (name === "execFile") {
      // util.promisify(execFile) must still resolve { stdout, stderr }.
      const custom = original[Symbol.for("nodejs.util.promisify.custom") as symbol] as
        | ((...a: unknown[]) => unknown)
        | undefined;
      if (custom) {
        Object.defineProperty(wrapped, Symbol.for("nodejs.util.promisify.custom"), {
          value: (...args: unknown[]) => {
            try {
              assertCommandAllowed(args[0], args[1], args[2]);
            } catch (error) {
              return Promise.reject(error);
            }
            return custom(...args);
          },
        });
      }
    }
    wrapped[patchedMarker] = true;
    cp[name] = wrapped;
  }
  for (const name of ["exec", "execSync"] as const) {
    const original = cp[name] as ((...a: unknown[]) => unknown) & Record<symbol, unknown>;
    if (typeof original !== "function" || original[patchedMarker]) continue;
    const wrapped = function (this: unknown, ...args: unknown[]) {
      const state = guardState();
      if (state && state.allowed === null && typeof args[0] === "string") {
        const reason = blockedShellScript(args[0]);
        if (reason) throw commandBlocked(reason);
      }
      return original.apply(this, args);
    } as ((...a: unknown[]) => unknown) & Record<symbol, unknown>;
    copyProps(original, wrapped);
    const custom = original[Symbol.for("nodejs.util.promisify.custom") as symbol];
    if (typeof custom === "function") {
      Object.defineProperty(wrapped, Symbol.for("nodejs.util.promisify.custom"), {
        value: (...args: unknown[]) => {
          if (typeof args[0] === "string") {
            const reason = blockedShellScript(args[0]);
            if (reason) return Promise.reject(commandBlocked(reason));
          }
          return (custom as (...a: unknown[]) => unknown)(...args);
        },
      });
    }
    wrapped[patchedMarker] = true;
    cp[name] = wrapped;
  }
}

// ---- environment ---------------------------------------------------------------------------------------------

/** Env vars that resolve to a real Squeak/Claude/Codex location, all forced into the temp home. */
function guardedEnv(tempHome: string): Record<string, string> {
  const support = path.join(tempHome, "Library", "Application Support", "squeak");
  return {
    HOME: tempHome,
    USERPROFILE: tempHome,
    SQUEAK_SUPPORT_DIR: support,
    SQUEAK_ENV_PATH: path.join(support, ".env"),
    SQUEAK_DB_PATH: path.join(support, "squeak.db"),
    CLAUDE_CONFIG_DIR: path.join(tempHome, ".claude"),
    CODEX_HOME: path.join(tempHome, ".codex"),
    XDG_CONFIG_HOME: path.join(tempHome, ".config"),
    XDG_DATA_HOME: path.join(tempHome, ".local", "share"),
    XDG_STATE_HOME: path.join(tempHome, ".local", "state"),
    XDG_CACHE_HOME: path.join(tempHome, ".cache"),
  };
}

export function installTestSafetyGuard(): GuardState {
  const existing = guardState();
  if (existing) return existing;

  const originalHomedir = os.homedir;
  const originalUserInfo = os.userInfo;
  // The real home, before anything is overridden.
  const realHome = (() => {
    try {
      return originalUserInfo().homedir;
    } catch {
      return originalHomedir();
    }
  })();

  const tempHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "squeak-test-home-")));
  const env = guardedEnv(tempHome);
  const originalEnv: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    originalEnv[key] = process.env[key];
    process.env[key] = value;
  }
  fs.mkdirSync(path.join(tempHome, "Library", "Application Support", "squeak"), { recursive: true });
  // git reads $HOME/.gitconfig: tests that run real git need an identity and the default branch name the suite assumes.
  fs.writeFileSync(
    path.join(tempHome, ".gitconfig"),
    "[user]\n\tname = Squeak Test\n\temail = test@squeak.invalid\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n",
  );

  const state: GuardState = {
    realHome,
    tempHome,
    originalEnv,
    allowed: null,
    violations: [],
    listeningPorts: new Map(),
    originalHomedir,
    originalUserInfo,
  };
  (globalThis as GlobalWithGuard)[STATE_KEY] = state;

  // os.homedir() follows $HOME on macOS already; pin it (and os.userInfo().homedir) so a test that deletes HOME
  // or reads userInfo still lands in the temp dir.
  os.homedir = () => (state.allowed !== null ? realHome : process.env.HOME || tempHome);
  os.userInfo = ((options?: { encoding: "buffer" }) => {
    const info = originalUserInfo(options as never) as os.UserInfo<string>;
    return state.allowed !== null ? info : { ...info, homedir: process.env.HOME || tempHome };
  }) as typeof os.userInfo;

  installFsGuard();
  installSqliteGuard();
  installNetworkGuard();
  installChildProcessGuard();
  syncBuiltinESMExports();

  process.once("exit", () => removeTempHome(tempHome));
  return state;
}

function removeTempHome(tempHome: string): void {
  try {
    if (tempHome.includes("squeak-test-home-")) fs.rmSync(tempHome, { recursive: true, force: true });
  } catch {
    // best effort
  }
}

/** Test-only: the guard's escape hatch. Prefer `allowRealMachine` from real-machine.ts. */
export function setRealMachineAllowed(reason: string | null): void {
  const state = guardState();
  if (!state) return;
  state.allowed = reason;
  for (const [key, original] of Object.entries(state.originalEnv)) {
    if (reason !== null) {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    } else {
      process.env[key] = guardedEnv(state.tempHome)[key];
    }
  }
}
