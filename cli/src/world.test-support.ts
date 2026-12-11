import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx } from "./context.js";

const made: string[] = [];

export function cleanupWorlds(): void {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
}

export function tmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `squeak-cli-${prefix}-`));
  made.push(dir);
  return dir;
}

export function sh(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env["PATH"], HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
}

/** A temporary Git repository on `main` with one commit and an `origin` remote (never contacted). */
export function makeRepo(remote = "https://github.com/Acme/Payments.git"): string {
  const dir = tmp("repo");
  sh(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "hi\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "first");
  sh(dir, "remote", "add", "origin", remote);
  return dir;
}

export interface World {
  home: string;
  env: Record<string, string>;
  ctx: (cwd: string, extra?: Partial<Ctx>) => Partial<Ctx>;
  output: string[];
}

/** A temporary HOME and a fetch that must not be called unless a test supplies one. */
export function makeWorld(extraEnv: Record<string, string> = {}, fetchImpl?: typeof fetch): World {
  const home = tmp("home");
  mkdirSync(join(home, ".config"), { recursive: true });
  const env: Record<string, string> = { HOME: home, PATH: process.env["PATH"] ?? "", SQUEAK_GH_DIRS: "", ...extraEnv };
  const output: string[] = [];
  let clock = 1_800_000_000_000;
  return {
    home,
    env,
    output,
    ctx: (cwd, extra = {}) => ({
      env,
      cwd,
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
      },
      openUrl: () => {},
      progress: (t: string) => void output.push(t),
      write: (t: string) => void output.push(t),
      columns: 80,
      tty: false,
      fetch:
        fetchImpl ??
        (() => {
          throw new Error("this test must not reach the relay");
        }),
      ...extra,
    }),
  };
}

/** A signed-in machine: the token file the CLI would have written. */
export function signIn(world: World, name = "Sibhi"): void {
  const dir = join(world.home, ".config", "squeak");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "cli.json"),
    JSON.stringify({
      token: "ct.test",
      email: `${name.toLowerCase()}@example.com`,
      name,
      expiresAt: 1_900_000_000_000,
    }),
    { mode: 0o600 },
  );
}
