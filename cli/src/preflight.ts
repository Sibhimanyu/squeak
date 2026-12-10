import { basename } from "node:path";
import { flag, has, type Args } from "./args.js";
import { loadLogin } from "./config.js";
import type { Ctx } from "./context.js";
import { CliError } from "./errors.js";
import { gh, ghTypeable, git, findRepo } from "./git.js";
import { installGh } from "./gh-install.js";
import { createApi } from "./api.js";
import { linkGithub } from "./commands/account.js";
import { normaliseRemote } from "./remote.js";
import type { Out } from "./types.js";

type GhState = { state: "missing" } | { state: "signed_out" } | { state: "ok"; login: string };

async function ghState(c: Ctx): Promise<GhState> {
  const auth = await gh(c, ["auth", "status"]);
  if (auth.missing) return { state: "missing" };
  if (!auth.ok) return { state: "signed_out" };
  const who = await gh(c, ["api", "user", "-q", ".login"]);
  const login = who.ok ? (who.out.split("\n")[0] ?? "").trim() : "";
  return login ? { state: "ok", login } : { state: "signed_out" };
}

/** The command that redoes what the agent ran, so every waiting state ends on one `Next:` the agent can rerun. */
export function rerunLine(name: string, a: Args): string {
  const flags = Object.entries(a.flags)
    .filter(([k]) => k !== "json")
    .map(([k, v]) => (v === true ? `--${k}` : `--${k} ${v}`));
  return ["squeak", name, ...a.pos, ...flags].join(" ");
}

const waiting = (state: string, lines: string[], next: string, data: Record<string, unknown> = {}): Out => ({
  data: { state, ...data },
  lines,
  next,
});

async function signinOut(c: Ctx, rerun: string, done: string[] = []): Promise<Out> {
  const cmd = await ghTypeable(c);
  return waiting(
    "waiting_for_github_signin",
    [
      ...done,
      "GitHub isn't signed in on this machine.",
      `Ask your person: type \`! ${cmd} auth login\` in this chat and follow the browser steps. No GitHub account yet? Create one at https://github.com/signup first.`,
      "When they say done, run the Next line.",
    ],
    rerun,
  );
}

/** gh installed and signed in, or the one step that is missing. Installs gh itself when it can. */
async function ensureGh(c: Ctx, rerun: string): Promise<{ out: Out } | { login: string; lines: string[] }> {
  let s = await ghState(c);
  const lines: string[] = [];
  if (s.state === "missing") {
    const r = await installGh(c, c.ghInstall);
    if (r.how === "failed") {
      return {
        out: waiting(
          "waiting_for_github_cli",
          [
            `Squeak couldn't install GitHub's CLI (gh) by itself: ${r.err}.`,
            "Ask your person: install GitHub's CLI from https://cli.github.com, then tell you when it's done.",
            "When they say done, run the Next line.",
          ],
          rerun,
        ),
      };
    }
    lines.push(
      r.how === "brew" ? "Installed GitHub's CLI (gh) with Homebrew." : `Installed GitHub's CLI (gh) in ${r.path}.`,
    );
    s = await ghState(c);
  }
  if (s.state !== "ok") return { out: await signinOut(c, rerun, lines) };
  return { login: s.login, lines };
}

/** `github setup`: make sure `gh` is here and signed in, then link the GitHub login to the Squeak account. */
export async function githubSetup(_a: Args, c: Ctx): Promise<Out> {
  const r = await ensureGh(c, "squeak github setup");
  if ("out" in r) return r.out;
  const stored = await loadLogin(c);
  const linked = stored ? await linkGithub(c, createApi(c, stored.token), stored) : [];
  return {
    data: { state: "ready", github: r.login },
    lines: [...r.lines, `GitHub's CLI is installed and signed in as @${r.login}.`, ...linked],
    next: "squeak start",
  };
}

const SECRET =
  /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12|pfx)|id_(rsa|ed25519|ecdsa)(\.pub)?|\.npmrc|\.netrc|credentials(\.json)?)$/i;
const MANY_FILES = 200;

const repoSlug = (s: string) =>
  s
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+|-+$/g, "")
    .slice(0, 100) || "my-project";

/** Turns this folder into a private GitHub repository: git init, a first commit, `gh repo create --push`. */
async function createRepo(c: Ctx, a: Args, login: string, rerun: string): Promise<{ out: Out } | { lines: string[] }> {
  let repo = await findRepo(c);
  const lines: string[] = [];
  if (!repo) {
    const init = await git(c, ["init", "-b", "main"]);
    if (!init.ok && !(await git(c, ["init"])).ok) {
      throw new CliError(`Git couldn't make a repository here: ${init.err}`, undefined, "git_init_failed");
    }
    repo = await findRepo(c);
    lines.push("Made this folder a Git repository.");
  }
  if (!repo)
    throw new CliError("This folder still isn't a Git repository after git init.", undefined, "git_init_failed");
  const root = repo.root;
  if (!(await git(c, ["rev-parse", "--verify", "--quiet", "HEAD"], root)).ok) {
    const listed = await git(c, ["ls-files", "--others", "--exclude-standard"], root);
    const files = listed.out ? listed.out.split("\n") : [];
    const secrets = files.filter((f) => SECRET.test(f));
    const count = files.length - secrets.length;
    if (count > MANY_FILES && !has(a, "yes")) {
      return {
        out: waiting(
          "waiting_for_commit_ok",
          [
            `This folder has ${count} files that would go into the first commit.`,
            "Ask your person: commit all of them to the new private repo? If yes, run the Next line.",
          ],
          `${rerun} --yes`,
          { files: count },
        ),
      };
    }
    await git(c, ["add", "-A"], root);
    if (secrets.length) await git(c, ["rm", "--cached", "-q", "-r", "--ignore-unmatch", "--", ...secrets], root);
    const ident = (await git(c, ["config", "user.email"], root)).out
      ? []
      : ["-c", `user.name=${login}`, "-c", `user.email=${login}@users.noreply.github.com`];
    const commit = await git(c, [...ident, "commit", "-q", "--allow-empty", "-m", "Initial commit"], root);
    if (!commit.ok) throw new CliError(`Git couldn't make the first commit: ${commit.err}`, undefined, "commit_failed");
    lines.push(`Made the first commit (${count} file${count === 1 ? "" : "s"}).`);
    if (secrets.length)
      lines.push(`Left out ${secrets.join(", ")} (looks like secrets); they stay on this machine only.`);
  }
  const slug = `${flag(a, "org") ?? login}/${repoSlug(flag(a, "name") ?? basename(root))}`;
  await gh(c, ["auth", "setup-git"]);
  const made = await gh(c, ["repo", "create", slug, "--private", "--source", root, "--remote", "origin", "--push"]);
  if (!made.ok) {
    if (/already exists|name already/i.test(made.err)) {
      return {
        out: waiting(
          "waiting_for_repo_name",
          [
            `GitHub already has a repository called ${slug}.`,
            "Ask your person: what should the new private repo be called? Then run the Next line with that name.",
          ],
          `${rerun.replace(/ --name \S+/, "")} --name <name>`,
        ),
      };
    }
    throw new CliError(
      `GitHub wouldn't create ${slug}${made.err ? `: ${made.err.split("\n").pop()}` : "."}`,
      "Tell your person what GitHub said.",
      "repo_create_failed",
    );
  }
  lines.push(`Created the private GitHub repo ${slug} and pushed this folder to it.`);
  return { lines };
}

export type Gate = { out: Out } | { lines: string[] };

/**
 * The setup `start` and `join` need before Squeak can sign anyone in, in order: gh installed, GitHub signed in, this
 * folder a Git repository with a GitHub remote (`start` only). Stops at the first gap with one `Next:` step and a
 * waiting state (exit 0), never a failure. Another Git host skips it all: those folders work as before.
 */
export async function preflight(c: Ctx, a: Args, name: "start" | "join"): Promise<Gate> {
  if (c.env["SQUEAK_PREFLIGHT"] === "0") return { lines: [] };
  const rerun = rerunLine(name, a);
  let repo;
  if (name === "start") {
    repo = await findRepo(c);
    if (repo?.remote && !repo.remote.startsWith("github.com/")) return { lines: [] };
  } else {
    const target = a.pos[0] ?? "";
    if (!target.includes("/") || !normaliseRemote(target).startsWith("github.com/")) return { lines: [] };
  }
  const g = await ensureGh(c, rerun);
  if ("out" in g) return g;
  if (name === "join" || repo?.remote) return { lines: g.lines };
  if (!has(a, "create")) {
    const folder = repoSlug(flag(a, "name") ?? basename(repo?.root ?? c.cwd));
    const slug = `${flag(a, "org") ?? g.login}/${folder}`;
    return {
      out: waiting(
        "waiting_for_repo",
        [
          ...g.lines,
          repo ? "This repository has no GitHub remote." : "This folder isn't a Git repository yet.",
          `Ask your person: create a private GitHub repo ${slug} for this folder? If yes, run the Next line.`,
          "A different name or an organisation: add `--name <name>` or `--org <org>` to the Next line.",
        ],
        `${rerun} --create`,
        { repo: slug },
      ),
    };
  }
  const made = await createRepo(c, a, g.login, rerun);
  return "out" in made ? made : { lines: [...g.lines, ...made.lines] };
}
