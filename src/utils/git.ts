// Owns spawning `git` with uniform results ({ok, stdout, stderr, code}) over an injectable runner. Must not interpret
// output or decide what a failure means: each caller keeps its own null/throw/trim contract in a small adapter.
import { execFile } from "node:child_process";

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

export const execFileRunner: GitRunner = (file, args, opts) =>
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
        ...(opts.env ? { env: opts.env } : {}),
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

export class Git {
  constructor(private readonly runner: GitRunner = execFileRunner) {}

  async run(cwd: string, args: string[], options: GitRunOptions = {}): Promise<GitResult> {
    const r = await this.runner("git", args, {
      cwd,
      timeout: options.timeout ?? DEFAULT_GIT_TIMEOUT_MS,
      maxBuffer: options.maxBuffer,
      env: options.env,
    });
    if (r.killed) return { ok: false, stdout: r.stdout, stderr: r.stderr, code: "ETIMEDOUT" };
    return { ok: r.code === 0, stdout: r.stdout, stderr: r.stderr, code: r.code };
  }
}

export const defaultGit = new Git();
