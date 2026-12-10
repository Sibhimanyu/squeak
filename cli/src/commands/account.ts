import { ApiError, createApi, explain } from "../api.js";
import type { Args } from "../args.js";
import { has } from "../args.js";
import { clearLogin, loadLogin, requireLogin, saveLogin, type Stored } from "../config.js";
import type { Ctx } from "../context.js";
import { CliError } from "../errors.js";
import { findRepo } from "../git.js";
import { readState } from "../state.js";
import type { Out } from "../types.js";

interface SigninStart {
  request: string;
  code: string;
  url: string;
  interval: number;
  expiresAt: number;
}
interface SigninDone {
  state: "pending" | "done";
  token?: string;
  email?: string;
  name?: string;
  expiresAt?: number;
}

/** Device sign-in: open the browser, always print the link and code, poll until the person approves. */
export async function deviceLogin(c: Ctx, a: Args): Promise<Stored> {
  const api = createApi(c);
  let start: SigninStart;
  try {
    start = (await api.call<SigninStart>("POST", "/cli/signin")).body;
  } catch (err) {
    throw explain(err);
  }
  c.progress(`Sign in to Squeak: open ${start.url}\nCode: ${start.code}\nWaiting for you to sign in...\n`);
  if (!has(a, "no-open")) c.openUrl(start.url);
  const interval = Math.max(1, start.interval || 2) * 1000;
  while (c.now() < start.expiresAt) {
    await c.sleep(interval);
    try {
      const r = (await api.call<SigninDone>("GET", `/cli/signin/${encodeURIComponent(start.request)}`)).body;
      if (r.state === "done" && r.token) {
        const stored: Stored = {
          token: r.token,
          email: r.email ?? "",
          name: r.name ?? "",
          expiresAt: r.expiresAt ?? c.now() + 90 * 86_400_000,
        };
        await saveLogin(c, stored);
        return stored;
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 410) break;
      throw explain(err);
    }
  }
  throw new CliError(
    `The sign-in at ${start.url} ran out of time (code ${start.code}).`,
    "Run `squeak login` again and finish within 10 minutes.",
    "signin_expired",
  );
}

export async function ensureLogin(c: Ctx, a: Args): Promise<Stored> {
  return (await loadLogin(c)) ?? (await deviceLogin(c, a));
}

export async function login(a: Args, c: Ctx): Promise<Out> {
  const existing = await loadLogin(c);
  if (existing && !has(a, "force")) {
    return {
      data: { signedIn: true, name: existing.name, email: existing.email },
      lines: [`You're already signed in as ${existing.name || existing.email}.`],
      next: "squeak start",
    };
  }
  const s = await deviceLogin(c, a);
  return {
    data: { signedIn: true, name: s.name, email: s.email },
    lines: [`${s.name || s.email} signed in to Squeak.`],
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
  let me: { userId: string; email: string; name: string };
  try {
    me = (await api.call<typeof me>("GET", "/cli/me")).body;
  } catch (err) {
    throw explain(err);
  }
  const lines = [`Signed in as ${me.name} (${me.email}).`];
  const data: Record<string, unknown> = { userId: me.userId, email: me.email, name: me.name };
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
