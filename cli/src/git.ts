import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "./config.js";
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
      "Ask the Owner for access to the repository, then run the same line again. Already cloned it? Run `squeak join` inside that folder.",
      "clone_failed",
    );
  }
}

/** Where `squeak github setup` puts a `gh` it downloaded: no admin rights, no PATH change. */
export const localGhPath = (c: Ctx): string =>
  join(configDir(c), "bin", process.platform === "win32" ? "gh.exe" : "gh");

/**
 * Run GitHub's `gh`. Never throws; a missing `gh` is `missing`. `SQUEAK_GH` names another binary (a test, a wrapper).
 * Without it: `gh` on the PATH, else the copy Squeak downloaded into its own folder.
 */
export async function gh(c: Ctx, args: string[]): Promise<GitResult & { missing: boolean }> {
  const named = c.env["SQUEAK_GH"];
  if (named) return runGh(named, c, args);
  const r = await runGh("gh", c, args);
  if (r.missing && existsSync(localGhPath(c))) return runGh(localGhPath(c), c, args);
  return r;
}

/** What the person types to run `gh` themselves (`! gh auth login`): plain `gh`, or the full path of Squeak's own copy. */
export async function ghTypeable(c: Ctx): Promise<string> {
  const named = c.env["SQUEAK_GH"];
  if (named) return named;
  if ((await runGh("gh", c, ["--version"])).missing && existsSync(localGhPath(c))) {
    const p = localGhPath(c);
    return /\s/.test(p) ? `"${p}"` : p;
  }
  return "gh";
}

function runGh(bin: string, c: Ctx, args: string[]): Promise<GitResult & { missing: boolean }> {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { cwd: c.cwd, env: { PATH: process.env["PATH"], ...c.env }, timeout: 20_000, maxBuffer: 8 << 20 },
      (error, stdout, stderr) =>
        resolve({
          ok: !error,
          out: String(stdout).trim(),
          err: String(stderr).trim(),
          missing: (error as NodeJS.ErrnoException | null)?.code === "ENOENT",
        }),
    );
  });
}

/** `github.com/acme/payments` -> `acme/payments`; undefined for any other host. */
export function githubRepoOf(remote: string): string | undefined {
  const m = /^github\.com\/([^/]+\/[^/]+)$/.exec(remote);
  return m?.[1];
}

/** What stands between this person and the repository, found out before cloning. */
export type RepoAccess =
  | { state: "ok"; accepted?: boolean }
  | { state: "signin"; ghMissing: boolean; gitOnly: boolean }
  | { state: "no_access"; login: string };

export async function checkRepoAccess(c: Ctx, remote: string): Promise<RepoAccess> {
  const repo = githubRepoOf(remote);
  if (!repo) return { state: "ok" }; // another host: let the clone say what is wrong
  const base = c.env["SQUEAK_GIT_BASE"] ?? "https://";
  if ((await git(c, ["ls-remote", "--exit-code", `${base}${remote}.git`, "HEAD"])).ok) return { state: "ok" };
  const who = await gh(c, ["api", "user", "-q", ".login"]);
  if (who.missing) return { state: "signin", ghMissing: true, gitOnly: false };
  if (!who.ok || !who.out) return { state: "signin", ghMissing: false, gitOnly: false };
  // Access may be given but waiting for the person to accept GitHub's invitation: accept it, then look again.
  if (await acceptRepoInvitation(c, repo)) {
    if ((await git(c, ["ls-remote", "--exit-code", `${base}${remote}.git`, "HEAD"])).ok)
      return { state: "ok", accepted: true };
  }
  // gh can see the repository but git can't: git is not using gh's sign-in.
  if ((await gh(c, ["repo", "view", repo, "--json", "name"])).ok)
    return { state: "signin", ghMissing: false, gitOnly: true };
  return { state: "no_access", login: who.out.split("\n")[0] as string };
}

/** Accepts a pending GitHub invitation to `repo` (`owner/name`) with the person's own `gh`. True when one was accepted. */
export async function acceptRepoInvitation(c: Ctx, repo: string): Promise<boolean> {
  const found = await gh(c, [
    "api",
    "user/repository_invitations",
    "-q",
    `.[] | select(.repository.full_name | ascii_downcase == "${repo.toLowerCase()}") | .id`,
  ]);
  const id = found.ok ? (found.out.split("\n")[0] ?? "").trim() : "";
  if (!/^\d+$/.test(id)) return false;
  return (await gh(c, ["api", "-X", "PATCH", `user/repository_invitations/${id}`])).ok;
}

/** The steps for a person with no GitHub sign-in, as one paragraph the agent can follow. */
export function githubSigninSteps(access: { ghMissing: boolean; gitOnly: boolean }): string {
  const install =
    process.platform === "darwin" ? "`brew install gh` (or https://cli.github.com)" : "https://cli.github.com";
  if (access.gitOnly) {
    return "GitHub CLI is signed in but Git isn't using it. Run `gh auth setup-git`, then run `squeak join` again.";
  }
  return [
    access.ghMissing ? `1. Have your person install GitHub's CLI: ${install}.` : "1. GitHub's CLI (gh) is installed.",
    "2. Have your person sign in: tell them to type `! gh auth login` in this chat (it is interactive, so you can't run it).",
    "   No GitHub account yet? They create one at https://github.com/signup first.",
    "3. If `gh auth status` says signed in but Git still can't clone, run `gh auth setup-git`.",
    "4. Run `squeak join` again.",
  ].join("\n");
}

/** `public`, `private`, or `unknown` (no `gh`, not signed in, not a GitHub repository). */
export async function repoVisibility(c: Ctx, remote: string): Promise<"public" | "private" | "unknown"> {
  const repo = githubRepoOf(remote);
  if (!repo) return "unknown";
  const r = await gh(c, ["repo", "view", repo, "--json", "visibility"]);
  if (!r.ok) return "unknown";
  try {
    const v = String((JSON.parse(r.out) as { visibility?: string }).visibility ?? "").toLowerCase();
    return v === "public" ? "public" : v === "private" || v === "internal" ? "private" : "unknown";
  } catch {
    return "unknown";
  }
}
