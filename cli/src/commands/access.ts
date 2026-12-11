import type { Args } from "../args.js";
import { nextLine } from "../next.js";
import { flag } from "../args.js";
import type { Ctx } from "../context.js";
import { CliError } from "../errors.js";
import { gh, githubRepoOf, requireRepo } from "../git.js";
import { openSession } from "../session.js";
import type { Out, PondState } from "../types.js";

const PERMISSIONS = ["pull", "triage", "push", "maintain", "admin"];

/** `access give <member>` gives a Member push access to the repository on GitHub; `access remove <login>` takes it away. */
export async function access(a: Args, c: Ctx): Promise<Out> {
  const [sub, ...rest] = a.pos;
  const who = rest.join(" ").replace(/^@/, "").trim();
  if (sub === "remove" && who) return removeAccess(who, c);
  if (sub !== "give" || !who) {
    throw new CliError(
      "Say whom to give access to, or which GitHub login to remove.",
      "Run `squeak access give <name or @github-login>` or `squeak access remove @<github-login>` after your person says yes.",
      "bad_request",
    );
  }
  const permission = flag(a, "permission") ?? "push";
  if (!PERMISSIONS.includes(permission)) {
    throw new CliError(
      `"${permission}" isn't a GitHub permission.`,
      `Use one of ${PERMISSIONS.join(", ")}; the default is push.`,
      "bad_request",
    );
  }
  const s = await openSession(c, a);
  const pond = s.pond();
  const roster = await s.call<PondState>("GET", `/cli/ponds/${pond.id}/state`);
  const wanted = who.toLowerCase();
  const m = roster.members.find(
    (x) =>
      x.name.toLowerCase() === wanted ||
      (x.email ?? "").toLowerCase() === wanted ||
      (x.github ?? "").toLowerCase() === wanted,
  );
  if (!m) {
    throw new CliError(
      `${who} isn't a Member of ${pond.name}. The Members are ${roster.members.map((x) => x.name).join(", ")}.`,
      "Use a name, email or GitHub login from that list.",
      "not_found",
    );
  }
  const login = m.github ?? (flag(a, "github") ?? "").replace(/^@/, "");
  const repo = githubRepoOf(pond.remote);
  if (!repo || !login) {
    throw new CliError(
      !repo
        ? `${pond.remote} isn't on GitHub, so Squeak can't give access there.`
        : `Squeak doesn't know ${m.name}'s GitHub username.`,
      !repo
        ? "Give them access where the repository lives."
        : `Ask ${m.name} for it, then run \`squeak access give ${m.name} --github <login>\`.`,
      "github_access_failed",
    );
  }
  const put = await gh(c, [
    "api",
    "-X",
    "PUT",
    `repos/${repo}/collaborators/${login}`,
    "-f",
    `permission=${permission}`,
  ]);
  if (!put.ok) {
    throw new CliError(
      put.missing
        ? `Can't give @${login} access: GitHub's CLI (gh) isn't installed here.`
        : `GitHub wouldn't give @${login} access to ${repo}${put.err ? `: ${put.err.split("\n").pop()}` : "."}`,
      put.missing
        ? "Have your person install it (`brew install gh` or https://cli.github.com) and sign in with `! gh auth login`."
        : "Check that your person can add collaborators to the repository.",
      "github_access_failed",
    );
  }
  await s.call("POST", `/cli/ponds/${pond.id}/access-given`, { member: m.userId, login, permission });
  return {
    data: { given: true, member: m.name, githubLogin: login, repo, permission },
    lines: [`Gave @${login} ${permission} access to ${repo}. ${m.name}'s Ducks are told in the Room.`],
    next: nextLine("access_given", {}),
  };
}

/** `access remove <login>`: take a GitHub login off the repository's collaborators. The login may belong to someone already removed from the Pond. */
async function removeAccess(login: string, c: Ctx): Promise<Out> {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)) {
    throw new CliError(
      `"${login}" isn't a GitHub username.`,
      "Run `squeak access remove @<github-login>`.",
      "bad_request",
    );
  }
  const remote = (await requireRepo(c)).remote;
  const repo = remote ? githubRepoOf(remote) : undefined;
  if (!repo) {
    throw new CliError(
      "This repository isn't on GitHub, so Squeak can't remove access there.",
      "Remove them where the repository lives.",
      "github_access_failed",
    );
  }
  const del = await gh(c, ["api", "-X", "DELETE", `repos/${repo}/collaborators/${login}`]);
  if (!del.ok) {
    throw new CliError(
      del.missing
        ? `Can't remove @${login}: GitHub's CLI (gh) isn't installed here.`
        : `GitHub wouldn't remove @${login} from ${repo}${del.err ? `: ${del.err.split("\n").pop()}` : "."}`,
      del.missing
        ? "Have your person install it (`brew install gh` or https://cli.github.com) and sign in with `! gh auth login`."
        : "Check that your person can manage collaborators on the repository.",
      "github_access_failed",
    );
  }
  return {
    data: { removed: true, githubLogin: login, repo },
    lines: [`Removed @${login} from ${repo} on GitHub.`],
    next: nextLine("access_removed", {}),
  };
}
