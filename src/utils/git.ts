// Owns spawning `git` with uniform results ({ok, stdout, stderr, code}) over an injectable runner. Must not interpret
// output or decide what a failure means: each caller keeps its own null/throw/trim contract in a small adapter.
import { execFile, spawnSync } from "node:child_process";

import { gitSpawnQueue } from "./spawn-queue.js";

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  /** 0 on success, the exit code, "ETIMEDOUT" when killed (timeout or buffer overflow), or the spawn error code ("ENOENT"). */
  code: number | string;
}

export interface GitRunOptions {
  /** Kill after this many ms. Default 15 s. */
  timeout?: number;
  maxBuffer?: number;
  env?: NodeJS.ProcessEnv;
}

/** What the runner reports for one spawn; `killed` is Node's own flag (timeout or maxBuffer). */
export interface RawRun {
  code: number | string;
  stdout: string;
  stderr: string;
  killed: boolean;
}

export type GitRunner = (
  file: string,
  args: string[],
  opts: { cwd: string; timeout: number; maxBuffer?: number | undefined; env?: NodeJS.ProcessEnv | undefined },
) => Promise<RawRun>;

export const DEFAULT_GIT_TIMEOUT_MS = 15_000;

const spawnOnce: GitRunner = (file, args, opts) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        cwd: opts.cwd,
        timeout: opts.timeout,
        encoding: "utf8",
        // Left out when unset: an explicit undefined would switch Node's default buffer limit off.
        ...(opts.maxBuffer !== undefined ? { maxBuffer: opts.maxBuffer } : {}),
        // No optional locks: `git status` and `git diff` otherwise rewrite the index to refresh its stat cache, which moves the
        // index file that the repository-state key and the Pond watchers read as "something changed" (a self-made change loop).
        // Writes that need a lock (commit, add) still take it.
        env: { ...(opts.env ?? process.env), GIT_OPTIONAL_LOCKS: "0" },
      },
      (error, stdout, stderr) => {
        if (!error) return resolve({ code: 0, stdout, stderr, killed: false });
        const e = error as NodeJS.ErrnoException & { killed?: boolean; code?: number | string };
        resolve({
          code: e.code ?? 1,
          stdout: stdout ?? "",
          stderr: stderr ?? String(e.message),
          killed: Boolean(e.killed),
        });
      },
    );
  });

/** Every spawn goes through the host-wide queue (`GIT_SPAWN_CAP` at once). */
export const execFileRunner: GitRunner = (file, args, opts) => gitSpawnQueue.run(() => spawnOnce(file, args, opts));

export const SPAWN_TRACE = process.env.SQUEAK_SPAWN_TRACE === "1";

/**
 * The first source frames outside this file, for the load harness's per-command counts (`SQUEAK_SPAWN_TRACE=1`, which only
 * the harness sets): "who spawned this git". Off in production: no stack is captured.
 */
export function callerTag(): string {
  const frames = (new Error().stack ?? "").split("\n").slice(2);
  const mine = frames.filter((f) => !f.includes("/utils/git.")).slice(0, 3);
  return mine.map((f) => /([\w.-]+\.ts):(\d+)/.exec(f)?.slice(1, 3).join(":") ?? "?").join("<");
}

export class Git {
  constructor(private readonly runner: GitRunner = execFileRunner) {}

  async run(cwd: string, args: string[], options: GitRunOptions = {}): Promise<GitResult> {
    const r = await this.runner("git", args, {
      cwd,
      timeout: options.timeout ?? DEFAULT_GIT_TIMEOUT_MS,
      maxBuffer: options.maxBuffer,
      env: SPAWN_TRACE ? { ...(options.env ?? process.env), SQUEAK_GIT_CALLER: callerTag() } : options.env,
    });
    if (r.killed) return { ok: false, stdout: r.stdout, stderr: r.stderr, code: "ETIMEDOUT" };
    return { ok: r.code === 0, stdout: r.stdout, stderr: r.stderr, code: r.code };
  }
}

export const defaultGit = new Git();

export type SyncGitRunner = (
  file: string,
  args: string[],
  opts: { cwd: string; timeout: number; maxBuffer?: number | undefined; env?: NodeJS.ProcessEnv | undefined },
) => RawRun;

/** stderr is not captured (ignored), as the one synchronous caller always did. */
export const spawnSyncRunner: SyncGitRunner = (file, args, opts) => {
  const r = spawnSync(file, args, {
    cwd: opts.cwd,
    timeout: opts.timeout,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    ...(opts.maxBuffer !== undefined ? { maxBuffer: opts.maxBuffer } : {}),
    ...(opts.env ? { env: opts.env } : {}),
  });
  const err = r.error as NodeJS.ErrnoException | undefined;
  // A timeout or buffer overflow surfaces as an ETIMEDOUT/ENOBUFS error plus a signal kill.
  const killed = err?.code === "ETIMEDOUT" || err?.code === "ENOBUFS" || r.signal !== null;
  if (err && !killed) return { code: err.code ?? 1, stdout: r.stdout ?? "", stderr: "", killed: false };
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: "", killed };
};

/** The synchronous twin of `Git.run`, for the rare caller that cannot await (a per-row lookup). Same result shape. */
export function runGitSync(
  cwd: string,
  args: string[],
  options: GitRunOptions & { runner?: SyncGitRunner } = {},
): GitResult {
  const r = (options.runner ?? spawnSyncRunner)("git", args, {
    cwd,
    timeout: options.timeout ?? DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer: options.maxBuffer,
    env: options.env,
  });
  if (r.killed) return { ok: false, stdout: r.stdout, stderr: r.stderr, code: "ETIMEDOUT" };
  return { ok: r.code === 0, stdout: r.stdout, stderr: r.stderr, code: r.code };
}

/** The error a throwing caller used to get from `execFile`: Node-style message, with `stdout`, `stderr` and `code` kept. */
export function gitFailure(
  args: string[],
  r: GitResult,
): Error & { stdout: string; stderr: string; code: number | string } {
  return Object.assign(new Error(`Command failed: git ${args.join(" ")}\n${r.stderr}`), {
    stdout: r.stdout,
    stderr: r.stderr,
    code: r.code,
  });
}
