import { ApiError, createApi, explain } from "../api.js";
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
import { findRepo } from "../git.js";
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
      "Sign-in needs your person. First show them this link and code in chat, then run `squeak login --wait`:",
      p.url,
      `Code: ${p.code}`,
    ],
    next: "squeak login --wait",
  };
}

/**
 * Device sign-in in two phases. A host shows a command's output only when it finishes, so the first phase must not
 * block: create (or resume) the request, open the browser and return the link and code at once. Only
 * `squeak login --wait` polls, for about 90 seconds, and keeps the request on disk if the person hasn't approved.
 */
export async function signIn(c: Ctx, a: Args): Promise<SignIn> {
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

export async function ensureLogin(c: Ctx, a: Args): Promise<SignIn> {
  const stored = await loadLogin(c);
  return stored ? { login: stored } : signIn(c, a);
}

export async function login(a: Args, c: Ctx): Promise<Out> {
  const existing = await loadLogin(c);
  if (existing && !has(a, "force")) {
    const account = accountOf(existing);
    return {
      data: { signedIn: true, name: account.name, email: account.email, account },
      lines: [signedInLine(account)],
      next: "squeak start",
    };
  }
  const r = await signIn(c, a);
  if ("waiting" in r) return r.waiting;
  const account = accountOf(r.login);
  return {
    data: { signedIn: true, name: account.name, email: account.email, account },
    lines: [signedInLine(account)],
    next: "squeak start",
  };
}

export async function logout(_a: Args, c: Ctx): Promise<Out> {
  const had = await clearLogin(c);
  return {
    data: { signedIn: false, wasSignedIn: had },
    lines: [had ? "You signed out of Squeak on this machine." : "You weren't signed in."],
    next: "squeak login",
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
  return { data, lines, next: "squeak start" };
}
