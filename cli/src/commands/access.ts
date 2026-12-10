import type { Args } from "../args.js";
import { flag } from "../args.js";
import type { Ctx } from "../context.js";
import { CliError } from "../errors.js";
import { gh, githubRepoOf } from "../git.js";
import { openSession } from "../session.js";
import type { Out, PondState } from "../types.js";

const PERMISSIONS = ["pull", "triage", "push", "maintain", "admin"];

/** `access give <member>`: give a Member push access to the repository on GitHub, and tell them in the Room. */
export async function access(a: Args, c: Ctx): Promise<Out> {
  const [sub, ...rest] = a.pos;
  const who = rest.join(" ").replace(/^@/, "").trim();
  if (sub !== "give" || !who) {
    throw new CliError(
      "Say whom to give access to.",
      "Run `squeak access give <name or @github-login>` after your person says yes.",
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
    next: "squeak wait",
  };
}
