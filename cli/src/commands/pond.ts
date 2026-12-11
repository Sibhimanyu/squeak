import { mkdir } from "node:fs/promises";
import { basename, join as joinPath } from "node:path";
import { createApi, type Api } from "../api.js";
import { flag, type Args } from "../args.js";
import { accountOf, ensureLogin, linkGithub, signedInLine } from "./account.js";
import { clearPendingAccess, requireLogin, savePendingAccess } from "../config.js";
import type { Ctx } from "../context.js";
import { CliError } from "../errors.js";
import {
  type RepoAccess,
  checkRepoAccess,
  cloneRemote,
  findRepo,
  githubRepoOf,
  githubSigninSteps,
  repoVisibility,
  requireRepo,
  gh,
} from "../git.js";
import { normaliseRemote, pondNameFor, repoDirName } from "../remote.js";
import { callPlain, openSession } from "../session.js";
import { readState, writeState } from "../state.js";
import { autoSetup } from "../setup.js";
import type { Out, Pond, PondState } from "../types.js";
import { sayHello } from "./duck.js";
import { preflight } from "../preflight.js";
import { canWaitInBackground, listenLines } from "../listen.js";
import { nextFor, nextLine, rerunLine, stepOut } from "../next.js";

const roleName = (r: string): string => (r === "owner" ? "Owner" : "Member");

interface Invite {
  pond: { id: string; name: string; remote: string };
  from: { name: string };
  expiresAt: number | string;
}

/** `start`: sign in if needed, find or make this repository's Pond, say hello. */
export async function start(a: Args, c: Ctx): Promise<Out> {
  const gate = await preflight(c, a, "start");
  if ("out" in gate) return gate.out;
  const signed = await ensureLogin(c, a, rerunLine("start", a));
  if ("waiting" in signed) return { ...signed.waiting, lines: [...gate.lines, ...signed.waiting.lines] };
  const login = signed.login;
  const repo = await requireRepo(c);
  if (!repo.remote) {
    throw new CliError(
      "This repository has no Git remote, and a Pond is matched to one.",
      "Add it with `git remote add origin <url>`, then run `squeak start` again.",
      "no_remote",
    );
  }
  const api = createApi(c, login.token);
  const st = await readState(repo.gitDir);
  let pond: Pond | undefined = st.pond && st.pond.remote === repo.remote ? { ...st.pond } : undefined;
  let joined = false;
  if (!pond) {
    const found = await callPlain<{ ponds: Pond[] }>(
      api,
      "GET",
      `/cli/ponds?remote=${encodeURIComponent(repo.remote)}`,
    );
    pond = found.ponds[0];
  }
  if (!pond) {
    // Someone invited this account to this repository: join it rather than make a second Pond.
    const { invites } = await callPlain<{ invites: Invite[] }>(
      api,
      "GET",
      `/cli/invites?remote=${encodeURIComponent(repo.remote)}`,
    );
    const invite = invites.find((i) => normaliseRemote(i.pond.remote) === repo.remote);
    if (invite) {
      pond = (await callPlain<{ pond: Pond }>(api, "POST", `/cli/ponds/${invite.pond.id}/join`)).pond;
      joined = true;
    }
  }
  let made = false;
  if (!pond) {
    const r = await callPlain<{ pond: Pond }>(api, "POST", "/cli/ponds", {
      remote: repo.remote,
      name: pondNameFor(repo.remote),
    });
    pond = r.pond;
    made = true;
  }
  st.pond = { id: pond.id, name: pond.name, remote: pond.remote };
  await writeState(repo.gitDir, st);
  const s = await openSession(c, a, login);
  const account = accountOf(login);
  const lines: string[] = [...gate.lines, signedInLine(account), ...(await linkGithub(c, api, login))];
  const data: Record<string, unknown> = { account, pond: st.pond, made, joined };
  lines.push(
    made
      ? `${login.name} made Pond ${pond.name} for ${repo.remote}.`
      : joined
        ? `${login.name} joined Pond ${pond.name}.`
        : `${login.name} is in Pond ${pond.name}.`,
  );
  if (s.st.ducks.length === 0) {
    const hi = await sayHello(s);
    lines.push(...hi.lines);
    data["duck"] = hi.data["duck"];
  } else {
    const duck = s.duck();
    await s.beat();
    data["duck"] = duck;
    lines.push(`You're ${duck.name} in this folder.`);
  }
  const auto = await autoSetup(c);
  lines.push(...auto.lines);
  if (auto.setupPending) data["setup"] = "squeak setup";
  const step = nextFor(
    "in_pond",
    { after: made ? "invite" : "board" },
    { background: canWaitInBackground(c), setupPending: auto.setupPending },
  );
  return { data, lines: [...lines, ...listenLines(c)], ...stepOut(step) };
}

/**
 * What a Member who can't open the repository does next. Signed out of GitHub: say how to sign in. Signed in but not
 * allowed: ask the inviter by the linked login, remember the wait for `squeak wait`, and return the waiting answer.
 */
async function waitForRepoAccess(
  c: Ctx,
  api: Api,
  access: Exclude<RepoAccess, { state: "ok" }>,
  pond: Pond,
  remote: string,
): Promise<Out> {
  const again = `squeak join ${remote}`;
  const haveClone = "Already cloned it? Run `squeak join` inside that folder and nothing is cloned.";
  if (access.state === "signin") {
    throw new CliError(
      `This machine isn't signed in to GitHub, so Git can't open ${remote}.`,
      `${githubSigninSteps(access)}\n${haveClone}`,
      "github_signin_needed",
      false,
      again,
    );
  }
  if (access.state === "network") {
    throw new CliError(
      `Squeak couldn't reach GitHub to open ${remote} (${access.detail}).`,
      "This is the network, not access or sign-in. Run the same line again in a minute.",
      "github_unreachable",
      false,
      again,
    );
  }
  if (access.state === "git_auth") {
    throw new CliError(
      `Git can't sign in to GitHub for ${remote}, although gh is signed in (${access.detail}).`,
      "Run `gh auth status`: if it shows another GitHub account than your person's, tell them; otherwise run `gh auth setup-git` and the same line again.",
      "git_auth_failed",
      false,
      again,
    );
  }
  let inviter = "";
  try {
    const r = await callPlain<{ inviter: { name: string } }>(api, "POST", `/cli/ponds/${pond.id}/access-request`, {
      githubLogin: access.login,
    });
    inviter = r.inviter.name;
  } catch {
    // No inviter to name: the lines below say who to ask.
  }
  const repo = githubRepoOf(remote) ?? remote;
  await savePendingAccess(c, { pondId: pond.id, remote, repo, ...(inviter ? { inviter } : {}) });
  const lines = inviter
    ? [
        `Asked ${inviter} to give @${access.login} access to ${repo}.`,
        `Tell your person you are waiting on ${inviter}, then start \`squeak wait\` as a background command. It exits when access is given; then run \`${again}\` to clone.`,
      ]
    : [
        `@${access.login} can't see ${repo} on GitHub. Tell your person to ask the Owner to give @${access.login} access.`,
        `Once they say it's done, run \`${again}\` again.`,
      ];
  lines.push(haveClone);
  return {
    data: { state: "waiting_for_repo_access", githubLogin: access.login, repo, pond, ...(inviter ? { inviter } : {}) },
    lines,
    ...stepOut(nextFor("access_pending", { inviter: Boolean(inviter), again })),
  };
}

/** `join <pond>`: accept an invite; clone the repository first when this folder isn't it. */
export async function join(a: Args, c: Ctx): Promise<Out> {
  const target = a.pos[0];
  if (!target) {
    throw new CliError(
      "Say which Pond to join.",
      "Run `squeak join <owner/repo>`, the way the invite line says.",
      "bad_request",
    );
  }
  const gate = await preflight(c, a, "join");
  if ("out" in gate) return gate.out;
  const signed = await ensureLogin(c, a, rerunLine("join", a));
  if ("waiting" in signed) return { ...signed.waiting, lines: [...gate.lines, ...signed.waiting.lines] };
  const login = signed.login;
  const api = createApi(c, login.token);
  const looksLikeRemote = target.includes("/");
  const remote = looksLikeRemote ? normaliseRemote(target) : undefined;
  let pond: Pond | undefined;
  let waiting: Out | undefined;
  const account = accountOf(login);
  const lines: string[] = [...gate.lines, signedInLine(account), ...(await linkGithub(c, api, login))];
  if (remote) {
    const found = await callPlain<{ ponds: Pond[] }>(api, "GET", `/cli/ponds?remote=${encodeURIComponent(remote)}`);
    pond = found.ponds[0];
    const here = await findRepo(c);
    const needsClone = !here || here.remote !== remote;
    let invitedTo: string | undefined;
    if (!pond) {
      const { invites } = await callPlain<{ invites: Invite[] }>(
        api,
        "GET",
        `/cli/invites?remote=${encodeURIComponent(remote)}`,
      );
      const invite = invites.find((i) => normaliseRemote(i.pond.remote) === remote);
      if (!invite) {
        throw new CliError(
          `There's no invite to ${remote} for ${login.email || "this account"}.`,
          "Ask the Owner to run `squeak invite <your email>`. If the invite went to another address, run `squeak logout` and sign in with that one.",
          "invite_required",
        );
      }
      invitedTo = invite.pond.id;
    }
    // Member first, then the repository: a person Squeak can't clone for yet is still in the Pond.
    const access: RepoAccess = needsClone ? await checkRepoAccess(c, remote) : { state: "ok" };
    const joined = (
      await callPlain<{ pond: Pond }>(api, "POST", `/cli/ponds/${(pond?.id ?? invitedTo) as string}/join`, {
        repoAccess: access.state === "ok" ? "ok" : "none",
      })
    ).pond;
    lines.push(pond ? `${login.name} is already in Pond ${pond.name}.` : `${login.name} joined Pond ${joined.name}.`);
    pond = joined;
    if (access.state === "ok" && access.accepted)
      lines.push(`Accepted GitHub's invitation to ${githubRepoOf(remote)}.`);
    if (access.state === "ok" && access.wired)
      lines.push("Connected Git to your GitHub sign-in (gh auth setup-git), so clone and push work.");
    if (access.state === "ok" && access.empty)
      lines.push(`${githubRepoOf(remote) ?? remote} has no commits yet; Squeak clones it empty and carries on.`);
    if (access.state !== "ok") waiting = await waitForRepoAccess(c, api, access, pond, remote);
  } else {
    pond = (await callPlain<{ pond: Pond }>(api, "POST", `/cli/ponds/${encodeURIComponent(target)}/join`, {})).pond;
    lines.push(`${login.name} joined Pond ${pond.name}.`);
  }
  if (waiting) return { ...waiting, lines: [...lines, ...waiting.lines] };
  const wanted = normaliseRemote(pond.remote);

  // Land in the right folder: this repository if we're in it, otherwise clone it with the person's own git.
  let repo = await findRepo(c);
  let where = c.cwd;
  if (!repo || repo.remote !== wanted) {
    const into = joinPath(c.cwd, repoDirName(wanted));
    await mkdir(c.cwd, { recursive: true });
    await cloneRemote(c, wanted, into);
    repo = await findRepo(c, into);
    if (!repo)
      throw new CliError(
        "The clone finished but isn't a Git repository.",
        "Clone it yourself and run `squeak start` inside.",
        "clone_failed",
      );
    where = into;
    lines.push(`Cloned ${wanted} into ${basename(into)}.`);
  }
  await clearPendingAccess(c);
  const st = await readState(repo.gitDir);
  st.pond = { id: pond.id, name: pond.name, remote: pond.remote };
  await writeState(repo.gitDir, st);
  const data: Record<string, unknown> = { account, pond: st.pond, folder: where };
  const inner: Ctx = { ...c, cwd: where };
  const s = await openSession(inner, a, login);
  if (s.st.ducks.length === 0) {
    const hi = await sayHello(s);
    lines.push(...hi.lines);
    data["duck"] = hi.data["duck"];
  }
  const cdNote = where !== c.cwd ? `cd ${where} && ` : "";
  const auto = await autoSetup(inner);
  lines.push(...auto.lines);
  if (auto.setupPending) data["setup"] = "squeak setup";
  const step = nextFor(
    "in_pond",
    { after: "board", cd: cdNote },
    { background: canWaitInBackground(inner), setupPending: auto.setupPending },
  );
  return { data, lines: [...lines, ...listenLines(inner)], ...stepOut(step) };
}

export async function invite(a: Args, c: Ctx): Promise<Out> {
  const email = a.pos[0];
  if (!email || !email.includes("@")) {
    throw new CliError("Give the email address to invite.", "Run `squeak invite priya@acme.com`.", "bad_request");
  }
  const s = await openSession(c, a);
  const roster = await s.call<PondState>("GET", `/cli/ponds/${s.pond().id}/state`);
  const already = roster.members.find((m) => m.email?.toLowerCase() === email.trim().toLowerCase());
  if (already) {
    return {
      data: { alreadyMember: true, member: already.name },
      lines: [`${already.name} is already a Member of ${roster.pond.name}. No invite was sent.`],
      ...stepOut(nextFor("already_member", {})),
    };
  }
  const remote = s.pond().remote;
  const repo = githubRepoOf(remote);
  const github = flag(a, "github")?.replace(/^@/, "");
  const extra: string[] = [];
  let visibility: "public" | "private" | "unknown" = "unknown";
  let granted: string | undefined;
  if (repo) {
    visibility = await repoVisibility(c, remote);
    // Inviting someone is already the decision to let them in: when their GitHub login is known (--github, or the one
    // they linked to their Squeak account), access is given now, with no question to anyone.
    let login = github;
    let fromAccount = false;
    if (!login && visibility !== "public") {
      const known = await s
        .call<{ github?: string }>("GET", `/cli/ponds/${s.pond().id}/invitee?email=${encodeURIComponent(email)}`)
        .catch(() => ({}) as { github?: string });
      login = known.github;
      fromAccount = Boolean(login);
    }
    if (login) {
      const put = await gh(c, ["api", "-X", "PUT", `repos/${repo}/collaborators/${login}`, "-f", "permission=push"]);
      if (put.ok) {
        granted = login;
        extra.push(
          `Gave @${login} access to ${repo}${fromAccount ? " (the GitHub account linked to that email)" : ""}: GitHub emails them an invitation, and Squeak accepts it for them when they join.`,
        );
      } else if (!fromAccount) {
        throw new CliError(
          put.missing
            ? `Can't give @${login} access: GitHub's CLI (gh) isn't installed here.`
            : `GitHub wouldn't give @${login} access to ${repo}${put.err ? `: ${put.err.split("\n").pop()}` : "."}`,
          put.missing
            ? "Run `squeak github setup`, have your person type `! gh auth login`, then invite again. Nothing was invited."
            : "Check the username, and that your person can add collaborators to the repository. Nothing was invited.",
          "github_access_failed",
        );
      } else {
        extra.push(
          `Couldn't give @${login} access to ${repo} just now${put.err ? ` (${put.err.split("\n").pop()})` : ""}. Their request is granted automatically on your next squeak command once they join; \`squeak access give @${login}\` does it by hand.`,
        );
      }
    } else if (visibility !== "public") {
      extra.push(
        `${repo} is ${visibility === "private" ? "private" : "possibly private"}. Your invite includes access: when ${email} joins and asks, your next squeak command gives them push access on its own. Nothing to ask your person.`,
      );
    }
  }
  const r = await s.call<{
    invite: { email: string; expiresAt: number | string };
    pasteLine: string;
    mailed?: boolean;
  }>("POST", `/cli/ponds/${s.pond().id}/invites`, { email, ...(granted ? { githubLogin: granted } : {}) });
  return {
    data: {
      invite: r.invite,
      pasteLine: r.pasteLine,
      mailed: r.mailed === true,
      ...(repo ? { repo: { name: repo, visibility } } : {}),
      ...(granted ? { githubLogin: granted } : {}),
    },
    lines: [
      r.mailed
        ? `Invite emailed to ${r.invite.email}. You can also send them this line:`
        : "The invite is saved, but the email couldn't be sent. Send them this line yourself:",
      r.pasteLine,
      "The invite lasts 7 days.",
      ...extra,
    ],
    next: nextLine("invited", {}),
  };
}

export async function invites(a: Args, c: Ctx): Promise<Out> {
  const login = await requireLogin(c);
  const repo = await findRepo(c);
  const st = repo ? await readState(repo.gitDir) : undefined;
  const api = createApi(c, login.token);
  if (st?.pond && a.flags["mine"] !== true) {
    const r = await callPlain<{ invites: { email: string; expiresAt: number | string }[] }>(
      api,
      "GET",
      `/cli/ponds/${st.pond.id}/invites`,
    );
    const roster = await callPlain<PondState>(api, "GET", `/cli/ponds/${st.pond.id}/state`);
    const members = roster.members.map((m) => `${m.name} (${roleName(m.role)})`).join(", ");
    return {
      data: { invites: r.invites, members: roster.members },
      lines: [
        ...(r.invites.length
          ? r.invites.map((i) => `${i.email} is invited to ${st.pond?.name}.`)
          : [`No invites waiting for ${st.pond.name}.`]),
        `Members: ${members}.`,
      ],
      next: nextLine("pond_invites", {}),
    };
  }
  const r = await callPlain<{ invites: Invite[] }>(api, "GET", "/cli/invites");
  return {
    data: { invites: r.invites },
    lines: r.invites.length
      ? r.invites.map((i) => `${i.from.name} invited you to ${i.pond.name}: squeak join ${i.pond.remote}`)
      : ["No invites are waiting for you."],
    next: nextLine("my_invites", { first: r.invites[0]?.pond.remote }),
  };
}

export async function uninvite(a: Args, c: Ctx): Promise<Out> {
  const email = a.pos[0];
  if (!email)
    throw new CliError("Give the email address to cancel.", "Run `squeak uninvite priya@acme.com`.", "bad_request");
  const s = await openSession(c, a);
  await s.call("DELETE", `/cli/ponds/${s.pond().id}/invites/${encodeURIComponent(email)}`);
  return {
    data: { cancelled: email },
    lines: [`${s.login.name} cancelled the invite to ${email}.`],
    next: nextLine("uninvited", {}),
  };
}

export async function remove(a: Args, c: Ctx): Promise<Out> {
  const who = a.pos[0];
  if (!who) throw new CliError("Say which Member to remove.", "Run `squeak remove <name or email>`.", "bad_request");
  const s = await openSession(c, a);
  const detail = await s.call<Pick<PondState, "members">>("GET", `/cli/ponds/${s.pond().id}`);
  const wanted = who.replace(/^@/, "").toLowerCase();
  const m = detail.members.find(
    (x) => x.name.toLowerCase() === wanted || (x.email ?? "").toLowerCase() === wanted || x.userId === who,
  );
  if (!m) {
    throw new CliError(
      `${who} isn't a Member of ${s.pond().name}. The Members are ${detail.members.map((x) => x.name).join(", ")}.`,
      "Use a name or email from that list.",
      "not_found",
    );
  }
  await s.call("DELETE", `/cli/ponds/${s.pond().id}/members/${m.userId}`);
  const repo = githubRepoOf(s.pond().remote);
  const login = m.github;
  const ask = repo
    ? login
      ? `Also remove @${login} from ${repo} on GitHub? If yes: \`squeak access remove @${login}\`.`
      : `If ${m.name} had GitHub access to ${repo}, ask them for their login, then run \`squeak access remove @<login>\` once your person says yes.`
    : undefined;
  return {
    data: { removed: m.name, ...(repo ? { repo, ...(login ? { githubLogin: login } : {}) } : {}) },
    lines: [
      `${s.login.name} removed ${m.name}. Their Ducks left, and their Tasks are open again.`,
      ...(ask ? [ask] : []),
    ],
    next: nextLine("member_removed", { ask, login }),
  };
}

export async function leave(a: Args, c: Ctx): Promise<Out> {
  const s = await openSession(c, a);
  const pond = s.pond();
  await s.call("POST", `/cli/ponds/${pond.id}/leave`);
  delete s.st.pond;
  s.st.ducks = [];
  s.st.seen = {};
  await s.save();
  return {
    data: { left: pond.name },
    lines: [`${s.login.name} left Pond ${pond.name}.`],
    next: nextLine("left", {}),
  };
}
