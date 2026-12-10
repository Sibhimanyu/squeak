import { mkdir } from "node:fs/promises";
import { basename, join as joinPath } from "node:path";
import { createApi } from "../api.js";
import type { Args } from "../args.js";
import { accountOf, ensureLogin, signedInLine } from "./account.js";
import { requireLogin } from "../config.js";
import type { Ctx } from "../context.js";
import { CliError } from "../errors.js";
import { cloneRemote, findRepo, requireRepo } from "../git.js";
import { normaliseRemote, pondNameFor, repoDirName } from "../remote.js";
import { callPlain, openSession } from "../session.js";
import { readState, writeState } from "../state.js";
import { setupHint } from "../setup.js";
import type { Out, Pond, PondState } from "../types.js";
import { sayHello } from "./duck.js";

interface Invite {
  pond: { id: string; name: string; remote: string };
  from: { name: string };
  expiresAt: number | string;
}

/** `start`: sign in if needed, find or make this repository's Pond, say hello. */
export async function start(a: Args, c: Ctx): Promise<Out> {
  const signed = await ensureLogin(c, a);
  if ("waiting" in signed) return signed.waiting;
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
  const lines: string[] = [signedInLine(account)];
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
  const hint = await setupHint(c);
  if (hint.length) data["setup"] = "squeak setup";
  return { data, lines, next: made ? "squeak invite <email>" : "squeak board", more: hint };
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
  const signed = await ensureLogin(c, a);
  if ("waiting" in signed) return signed.waiting;
  const login = signed.login;
  const api = createApi(c, login.token);
  const looksLikeRemote = target.includes("/");
  const remote = looksLikeRemote ? normaliseRemote(target) : undefined;
  let pond: Pond | undefined;
  const account = accountOf(login);
  const lines: string[] = [signedInLine(account)];
  if (remote) {
    const found = await callPlain<{ ponds: Pond[] }>(api, "GET", `/cli/ponds?remote=${encodeURIComponent(remote)}`);
    pond = found.ponds[0];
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
      pond = (await callPlain<{ pond: Pond }>(api, "POST", `/cli/ponds/${invite.pond.id}/join`)).pond;
      lines.push(`${login.name} joined Pond ${pond.name}.`);
    } else lines.push(`${login.name} is already in Pond ${pond.name}.`);
  } else {
    pond = (await callPlain<{ pond: Pond }>(api, "POST", `/cli/ponds/${encodeURIComponent(target)}/join`)).pond;
    lines.push(`${login.name} joined Pond ${pond.name}.`);
  }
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
  const hint = await setupHint(inner);
  if (hint.length) data["setup"] = "squeak setup";
  return { data, lines, next: `${cdNote}squeak board`, more: hint };
}

export async function invite(a: Args, c: Ctx): Promise<Out> {
  const email = a.pos[0];
  if (!email || !email.includes("@")) {
    throw new CliError("Give the email address to invite.", "Run `squeak invite priya@acme.com`.", "bad_request");
  }
  const s = await openSession(c, a);
  const r = await s.call<{
    invite: { email: string; expiresAt: number | string };
    pasteLine: string;
    mailed?: boolean;
  }>("POST", `/cli/ponds/${s.pond().id}/invites`, { email });
  return {
    data: { invite: r.invite, pasteLine: r.pasteLine, mailed: r.mailed === true },
    lines: [
      r.mailed
        ? `Invite emailed to ${r.invite.email}. You can also send them this line:`
        : "The invite is saved, but the email couldn't be sent. Send them this line yourself:",
      r.pasteLine,
      "The invite lasts 7 days.",
    ],
    next: "squeak invites",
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
    return {
      data: { invites: r.invites },
      lines: r.invites.length
        ? r.invites.map((i) => `${i.email} is invited to ${st.pond?.name}.`)
        : [`Nobody is waiting on an invite to ${st.pond.name}.`],
      next: "squeak invite <email>",
    };
  }
  const r = await callPlain<{ invites: Invite[] }>(api, "GET", "/cli/invites");
  return {
    data: { invites: r.invites },
    lines: r.invites.length
      ? r.invites.map((i) => `${i.from.name} invited you to ${i.pond.name}: squeak join ${i.pond.remote}`)
      : ["No invites are waiting for you."],
    next: r.invites[0] ? `squeak join ${r.invites[0].pond.remote}` : "squeak start",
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
    next: "squeak invites",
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
  return {
    data: { removed: m.name },
    lines: [`${s.login.name} removed ${m.name}. They and their Ducks lost access.`],
    next: "squeak who",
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
    next: "squeak start",
  };
}
