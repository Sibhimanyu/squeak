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
  /** Work that exists only on this computer: uncommitted, or committed but not pushed. */
  unpushed: boolean;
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
  const w = await workState(c);
  const unpushed = w.hasRemote && (w.dirty.length > 0 || w.unpushed);
  return branch ? { branch, changed, unpushed } : { changed, unpushed };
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
    const kind = classifyGit(result.err);
    throw new CliError(
      `Git couldn't clone ${remote}${result.err ? `: ${result.err.split("\n").pop()}` : "."}`,
      kind === "network"
        ? "The network failed, not the access. Run the same line again in a minute."
        : "Run `squeak join` again; it checks access and sign-in and says which is missing. Already cloned it? Run `squeak join` inside that folder.",
      "clone_failed",
    );
  }
}

/** What a failed Git call to GitHub means, read from what Git said. */
export type GitFailure = "auth" | "not_found" | "network" | "other";

export function classifyGit(err: string): GitFailure {
  if (
    /could not resolve host|unable to access.*(timed out|resolve|connect)|failed to connect|network is unreachable|connection (timed out|refused|reset)|operation timed out|ssl/i.test(
      err,
    )
  )
    return "network";
  if (
    /authentication failed|could not read (username|password)|terminal prompts disabled|invalid username or password|permission denied|\b403\b/i.test(
      err,
    )
  )
    return "auth";
  if (/not found|does not appear to be a git repository|\b404\b/i.test(err)) return "not_found";
  return "other";
}

const lastLine = (text: string): string => text.split("\n").filter(Boolean).pop() ?? "";

/** Where `squeak github setup` puts a `gh` it downloaded: no admin rights, no PATH change. */
export const localGhPath = (c: Ctx): string =>
  join(configDir(c), "bin", process.platform === "win32" ? "gh.exe" : "gh");

/** Folders a `gh` may live in when it isn't on the PATH of an agent's shell. `SQUEAK_GH_DIRS` (colon-separated) replaces them. */
function ghDirs(c: Ctx): string[] {
  const named = c.env["SQUEAK_GH_DIRS"];
  if (named !== undefined) return named.split(":").filter(Boolean);
  const home = c.env["HOME"] ?? "";
  return [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/opt/local/bin",
    "/usr/local/gh/bin",
    ...(home ? [join(home, ".local", "bin"), join(home, "bin")] : []),
  ];
}

/** Every place a `gh` may be, best first: the PATH, Squeak's own copy, then the usual folders. */
function ghCandidates(c: Ctx): string[] {
  const bin = process.platform === "win32" ? "gh.exe" : "gh";
  const found = ghDirs(c)
    .map((d) => join(d, bin))
    .filter((p) => existsSync(p));
  return ["gh", ...(existsSync(localGhPath(c)) ? [localGhPath(c)] : []), ...found];
}

/**
 * Run GitHub's `gh`. Never throws; a missing `gh` is `missing`. `SQUEAK_GH` names another binary (a test, a wrapper).
 * Without it: `gh` on the PATH, else the copy Squeak installed in its own folder, else the usual install folders.
 */
export async function gh(c: Ctx, args: string[]): Promise<GitResult & { missing: boolean }> {
  const named = c.env["SQUEAK_GH"];
  if (named) return runGh(named, c, args);
  let last: GitResult & { missing: boolean } = { ok: false, out: "", err: "", missing: true };
  for (const bin of ghCandidates(c)) {
    last = await runGh(bin, c, args);
    if (!last.missing) return last;
  }
  return last;
}

/** What the person types to run `gh` themselves (`! gh auth login`): plain `gh`, or the full path of the copy Squeak found. */
export async function ghTypeable(c: Ctx): Promise<string> {
  const named = c.env["SQUEAK_GH"];
  if (named) return named;
  for (const bin of ghCandidates(c)) {
    if (!(await runGh(bin, c, ["--version"])).missing) return bin === "gh" || !/\s/.test(bin) ? bin : `"${bin}"`;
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
  | { state: "ok"; accepted?: boolean; wired?: boolean; empty?: boolean }
  | { state: "signin"; ghMissing: boolean }
  | { state: "git_auth"; detail: string }
  | { state: "network"; detail: string }
  | { state: "no_access"; login: string };

/**
 * Looks at the repository the way Git will (`ls-remote`, which also works on a repository with no commits yet), and when that
 * fails says which of five things is wrong: no gh or GitHub sign-in, Git not using gh's sign-in (fixed here, then looked at
 * again), the network, or no access for this GitHub login. A pending GitHub invitation is accepted on the way.
 */
export async function checkRepoAccess(c: Ctx, remote: string): Promise<RepoAccess> {
  const repo = githubRepoOf(remote);
  if (!repo) return { state: "ok" }; // another host: let the clone say what is wrong
  const base = c.env["SQUEAK_GIT_BASE"] ?? "https://";
  const probe = () => git(c, ["ls-remote", `${base}${remote}.git`]);
  let r = await probe();
  if (r.ok) return { state: "ok", ...(r.out ? {} : { empty: true }) };
  if (classifyGit(r.err) === "network") return { state: "network", detail: lastLine(r.err) };
  const who = await gh(c, ["api", "user", "-q", ".login"]);
  if (who.missing) return { state: "signin", ghMissing: true };
  if (!who.ok || !who.out) return { state: "signin", ghMissing: false };
  // Access may be given but waiting for the person to accept GitHub's invitation: accept it, then look again.
  if (await acceptRepoInvitation(c, repo)) {
    r = await probe();
    if (r.ok) return { state: "ok", accepted: true, ...(r.out ? {} : { empty: true }) };
  }
  // gh can see the repository but git can't: git is not using gh's sign-in. Connect them, then look again.
  if ((await gh(c, ["repo", "view", repo, "--json", "name"])).ok) {
    await gh(c, ["auth", "setup-git"]);
    r = await probe();
    if (r.ok) return { state: "ok", wired: true, ...(r.out ? {} : { empty: true }) };
    return { state: "git_auth", detail: lastLine(r.err) };
  }
  return { state: "no_access", login: who.out.split("\n")[0] as string };
}

/** Makes Git use gh's sign-in for github.com (`gh auth setup-git`) when it doesn't yet. True when it just did. */
export async function wireGitToGh(c: Ctx): Promise<boolean> {
  const set = await git(c, ["config", "--get-all", "credential.https://github.com.helper"]);
  if (set.ok && /\bgh\b/.test(set.out)) return false;
  return (await gh(c, ["auth", "setup-git"])).ok;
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
export function githubSigninSteps(access: { ghMissing: boolean }): string {
  return [
    access.ghMissing
      ? "1. Run `squeak github setup`: it installs GitHub's CLI (gh) by itself."
      : "1. GitHub's CLI (gh) is installed.",
    "2. Have your person sign in: tell them to type `! gh auth login` in this chat (it is interactive, so you can't run it).",
    "   No GitHub account yet? They create one at https://github.com/signup first.",
    "3. Run `squeak join` again.",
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

export interface WorkState {
  branch?: string;
  /** Changed or new files not yet committed (the agent's own .claude/ folder aside). */
  dirty: string[];
  hasRemote: boolean;
  hasCommits: boolean;
  /** The branch is not on the remote yet, or has commits the remote lacks. */
  unpushed: boolean;
}

/** Whether this folder's work is safely on the remote: committed, on a branch, pushed. Reads local refs only. */
export async function workState(c: Ctx): Promise<WorkState> {
  const repo = await findRepo(c);
  const head = await git(c, ["symbolic-ref", "--short", "-q", "HEAD"]);
  const branch = head.ok && head.out ? head.out : undefined;
  const hasCommits = (await git(c, ["rev-parse", "--verify", "--quiet", "HEAD"])).ok;
  const status = await git(c, ["status", "--porcelain", "--untracked-files=all"]);
  const dirty = status.ok
    ? status.out
        .split("\n")
        .map((l) => l.slice(3).split(" -> ").pop()?.replace(/^"|"$/g, "") ?? "")
        .filter((p) => p && !p.startsWith(".claude/"))
    : [];
  let unpushed = false;
  if (hasCommits && branch) {
    const up = await git(c, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
    const remoteRef = up.ok && up.out ? up.out : `origin/${branch}`;
    if (!(await git(c, ["rev-parse", "--verify", "--quiet", remoteRef])).ok) unpushed = true;
    else unpushed = (Number((await git(c, ["rev-list", "--count", `${remoteRef}..HEAD`])).out) || 0) > 0;
  }
  return { ...(branch ? { branch } : {}), dirty, hasRemote: Boolean(repo?.remote), hasCommits, unpushed };
}
