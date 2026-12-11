import { type Api, ApiError, createApi, explain } from "../api.js";
import { nextLine } from "../next.js";
import type { Args } from "../args.js";
import { has } from "../args.js";
import {
  clearLogin,
  clearPending,
  loadLogin,
  loadPending,
  type PendingSignin,
  requireLogin,
  saveLogin,
  savePending,
  type Stored,
} from "../config.js";
import type { Ctx } from "../context.js";
import { serviceUnavailable } from "../errors.js";
import { findRepo, gh } from "../git.js";
import { readState } from "../state.js";
import type { Out } from "../types.js";

interface SigninDone {
  state: "pending" | "done";
  token?: string;
  email?: string;
  name?: string;
  expiresAt?: number;
}

const SIGNIN_WAIT_MS = 90_000;

/** Signed in, or a request waiting for a person to approve (the Out says what to show them). */
export type SignIn = { login: Stored } | { waiting: Out };

function waitingOut(p: PendingSignin): Out {
  return {
    data: { state: "waiting_for_signin", url: p.url, code: p.code, expiresAt: p.expiresAt },
    lines: [
      "Sign-in needs your person. Show them this link and code in chat, then run `squeak login --wait` right away, without waiting for a reply (it keeps checking until they approve):",
      p.url,
      `Code: ${p.code}`,
    ],
    next: nextLine("signin_pending", {}),
  };
}

/**
 * Device sign-in in two phases. A host shows a command's output only when it finishes, so the first phase must not
 * block: create (or resume) the request, open the browser and return the link and code at once. Only
 * `squeak login --wait` polls, for about 90 seconds, and keeps the request on disk if the person hasn't approved.
 */
export async function signIn(c: Ctx, a: Args, then?: string): Promise<SignIn> {
  const api = createApi(c);
  const wait = has(a, "wait");
  for (let round = 0; round < 2; round++) {
    let p = await loadPending(c);
    const fresh = !p;
    if (!p) {
      try {
        p = (await api.call<PendingSignin>("POST", "/cli/signin")).body;
      } catch (err) {
        throw explain(err);
      }
      if (then) p.then = then;
      await savePending(c, p);
      if (wait) c.progress(`${waitingOut(p).lines.join("\n")}\n`);
      if (!has(a, "no-open")) c.openUrl(p.url);
    }
    const interval = Math.max(1, p.interval || 2) * 1000;
    const deadline = Math.min(p.expiresAt, c.now() + SIGNIN_WAIT_MS);
    let expired = false;
    if (!wait && fresh) return { waiting: waitingOut(p) };
    while (!expired) {
      try {
        const r = (await api.call<SigninDone>("GET", `/cli/signin/${encodeURIComponent(p.request)}`)).body;
        if (r.state === "done" && r.token) {
          const stored: Stored = {
            token: r.token,
            email: r.email ?? "",
            name: r.name ?? "",
            expiresAt: r.expiresAt ?? c.now() + 90 * 86_400_000,
          };
          await saveLogin(c, stored);
          await clearPending(c);
          return { login: stored };
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 410) expired = true;
        else throw explain(err);
      }
      if (expired || !wait || c.now() >= deadline) break;
      await c.sleep(interval);
    }
    if (!expired && c.now() < p.expiresAt) return { waiting: waitingOut(p) };
    await clearPending(c); // ran out: the next round starts a fresh request
  }
  throw serviceUnavailable();
}

/** The account behind a login. The `ct.` token carries the email, so it fills in when none was stored. */
export function accountOf(login: Pick<Stored, "token" | "email" | "name">): { name: string; email: string } {
  let email = login.email;
  if (!email) {
    const b64 = login.token.split(".")[3];
    if (b64) email = Buffer.from(b64, "base64url").toString("utf8");
  }
  return { name: login.name, email };
}

/** "Signed in as Name (email)" on one line, the same everywhere it is printed. */
export function signedInLine(account: { name: string; email: string }): string {
  const { name, email } = account;
  if (name && email) return `Signed in as ${name} (${email}).`;
  return `Signed in as ${name || email}.`;
}

/**
 * Links the GitHub account `gh` is signed in as to the Squeak account, once: self-reported, no token leaves the machine.
 * Returns the line to print, or nothing when already linked, switched off, or `gh` isn't signed in.
 */
export async function linkGithub(c: Ctx, api: Api, stored: Stored): Promise<string[]> {
  if (stored.github || stored.githubOff) return [];
  const who = await gh(c, ["api", "user", "-q", ".login"]);
  const name = who.ok ? (who.out.split("\n")[0] ?? "").trim() : "";
  if (!name) return [];
  try {
    await api.call("PUT", "/cli/me/github", { body: { login: name } });
  } catch {
    return [];
  }
  stored.github = name;
  await saveLogin(c, stored);
  return [`Linked GitHub @${name}.`];
}

export async function ensureLogin(c: Ctx, a: Args, then?: string): Promise<SignIn> {
  const stored = await loadLogin(c);
  return stored ? { login: stored } : signIn(c, a, then);
}

export async function login(a: Args, c: Ctx): Promise<Out> {
  const existing = await loadLogin(c);
  // The command that needed this sign-in (start or join, with its flags), so the person is sent back to it.
  const then = (await loadPending(c))?.then ?? "squeak start";
  if (existing && !has(a, "force")) {
    const account = accountOf(existing);
    return {
      data: { signedIn: true, name: account.name, email: account.email, account },
      lines: [signedInLine(account), ...(await linkGithub(c, createApi(c, existing.token), existing))],
      next: nextLine("signed_in", { then }),
    };
  }
  const r = await signIn(c, a);
  if ("waiting" in r) return r.waiting;
  const account = accountOf(r.login);
  return {
    data: { signedIn: true, name: account.name, email: account.email, account },
    lines: [signedInLine(account), ...(await linkGithub(c, createApi(c, r.login.token), r.login))],
    next: nextLine("signed_in", { then }),
  };
}

/** `github`: show the linked GitHub login; `github <login>` sets it; `github --unlink` clears it and stops auto-linking. */
export async function github(a: Args, c: Ctx): Promise<Out> {
  if (a.pos[0] === "setup") return (await import("../preflight.js")).githubSetup(a, c);
  const stored = await requireLogin(c);
  const api = createApi(c, stored.token);
  const set = (a.pos[0] ?? "").replace(/^@/, "");
  try {
    if (has(a, "unlink")) {
      await api.call("DELETE", "/cli/me/github", {});
      await saveLogin(c, { ...stored, github: undefined, githubOff: true });
      return {
        data: { github: "" },
        lines: ["Unlinked GitHub from your Squeak account."],
        next: nextLine("github_unlinked", {}),
      };
    }
    if (set) {
      await api.call("PUT", "/cli/me/github", { body: { login: set } });
      await saveLogin(c, { ...stored, github: set, githubOff: undefined });
      return { data: { github: set }, lines: [`Linked GitHub @${set}.`], next: nextLine("github_linked", {}) };
    }
    const me = (await api.call<{ github?: string }>("GET", "/cli/me")).body;
    const linked = me.github ?? "";
    return {
      data: { github: linked },
      lines: [
        linked
          ? `GitHub @${linked} is linked to your Squeak account.`
          : "No GitHub account is linked to your Squeak account.",
      ],
      next: nextLine("github_shown", { linked: Boolean(linked) }),
    };
  } catch (err) {
    throw explain(err);
  }
}

export async function logout(_a: Args, c: Ctx): Promise<Out> {
  const had = await clearLogin(c);
  return {
    data: { signedIn: false, wasSignedIn: had },
    lines: [had ? "You signed out of Squeak on this machine." : "You weren't signed in."],
    next: nextLine("signed_out", {}),
  };
}

export async function whoami(_a: Args, c: Ctx): Promise<Out> {
  const stored = await requireLogin(c);
  const api = createApi(c, stored.token);
  let me: { userId?: string; email?: string; name?: string };
  try {
    me = (await api.call<typeof me>("GET", "/cli/me")).body;
  } catch (err) {
    throw explain(err);
  }
  const account = accountOf({ token: stored.token, email: me.email || stored.email, name: me.name || stored.name });
  const lines = [signedInLine(account)];
  const data: Record<string, unknown> = { userId: me.userId, email: account.email, name: account.name, account };
  const repo = await findRepo(c);
  if (repo) {
    const st = await readState(repo.gitDir);
    if (st.pond) {
      data["pond"] = st.pond;
      data["ducks"] = st.ducks;
      lines.push(
        `This folder is in Pond ${st.pond.name}${st.ducks.length ? ` as ${st.ducks.map((d) => d.name).join(", ")}` : ""}.`,
      );
    }
  }
  return { data, lines, next: nextLine("whoami", {}) };
}
