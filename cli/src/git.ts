import { execFile } from "node:child_process";
import { CliError } from "./errors.js";
import type { Ctx } from "./context.js";
import { normaliseRemote } from "./remote.js";

export interface GitResult {
  ok: boolean;
  out: string;
  err: string;
}

/** Run the user's own git. Never throws. */
export function git(c: Ctx, args: string[], cwd = c.cwd): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      { cwd, env: { PATH: process.env["PATH"], ...c.env, GIT_TERMINAL_PROMPT: "0" }, maxBuffer: 8 << 20 },
      (error, stdout, stderr) => resolve({ ok: !error, out: String(stdout).trim(), err: String(stderr).trim() }),
    );
  });
}

export interface Repo {
  /** The Git directory: each worktree has its own, which is where local state lives. */
  gitDir: string;
  root: string;
  /** Normalised remote, or undefined when the repository has none. */
  remote: string | undefined;
}

export async function findRepo(c: Ctx, cwd = c.cwd): Promise<Repo | undefined> {
  const dir = await git(c, ["rev-parse", "--absolute-git-dir"], cwd);
  if (!dir.ok || !dir.out) return undefined;
  const root = await git(c, ["rev-parse", "--show-toplevel"], cwd);
  return { gitDir: dir.out, root: root.out || cwd, remote: await remoteOf(c, cwd) };
}

export async function requireRepo(c: Ctx): Promise<Repo> {
  const repo = await findRepo(c);
  if (!repo) {
    throw new CliError(
      "This folder isn't a Git repository, and a Pond belongs to one.",
      "Run squeak in your repository, or join a teammate's with `squeak join <owner/repo>`.",
      "not_git",
    );
  }
  return repo;
}

async function remoteOf(c: Ctx, cwd: string): Promise<string | undefined> {
  let url = await git(c, ["remote", "get-url", "origin"], cwd);
  if (!url.ok || !url.out) {
    const names = await git(c, ["remote"], cwd);
    const first = names.out.split("\n")[0];
    if (!first) return undefined;
    url = await git(c, ["remote", "get-url", first], cwd);
  }
  return url.ok && url.out ? normaliseRemote(url.out) : undefined;
}

export interface Snapshot {
  branch?: string;
  changed: string[];
}

/** The branch and the files changed against the default branch (committed and not), for the heartbeat. */
export async function snapshot(c: Ctx): Promise<Snapshot> {
  const head = await git(c, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const branch = head.ok && head.out && head.out !== "HEAD" ? head.out : undefined;
  const files = new Set<string>();
  const base = await defaultBranchRef(c);
  if (base) {
    const diff = await git(c, ["diff", "--name-only", `${base}...HEAD`]);
    if (diff.ok) for (const f of diff.out.split("\n")) if (f) files.add(f);
  }
  const status = await git(c, ["status", "--porcelain", "--untracked-files=all"]);
  if (status.ok) {
    for (const line of status.out.split("\n")) {
      const path = line.slice(3).split(" -> ").pop()?.replace(/^"|"$/g, "");
      if (path) files.add(path);
    }
  }
  const changed = [...files].sort().slice(0, 200);
  return branch ? { branch, changed } : { changed };
}

async function defaultBranchRef(c: Ctx): Promise<string | undefined> {
  const head = await git(c, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (head.ok && head.out) return head.out;
  for (const ref of ["origin/main", "origin/master", "main", "master"]) {
    if ((await git(c, ["rev-parse", "--verify", "--quiet", ref])).ok) return ref;
  }
  return undefined;
}

/** Clone with the person's own git access. `SQUEAK_GIT_BASE` swaps the `https://` prefix (a mirror, or a test). */
export async function cloneRemote(c: Ctx, remote: string, into: string): Promise<void> {
  const base = c.env["SQUEAK_GIT_BASE"] ?? "https://";
  const result = await git(c, ["clone", `${base}${remote}.git`, into]);
  if (!result.ok) {
    throw new CliError(
      `Git couldn't clone ${remote}${result.err ? `: ${result.err.split("\n").pop()}` : "."}`,
      "Ask the Owner for access to the repository, then run the same line again.",
      "clone_failed",
    );
  }
}
