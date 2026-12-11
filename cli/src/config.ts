import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Ctx } from "./context.js";
import { CliError } from "./errors.js";

export interface Stored {
  token: string;
  email: string;
  name: string;
  expiresAt: number;
  /** The GitHub login linked to this account on this machine (self-reported from `gh`). */
  github?: string | undefined;
  /** `squeak github --unlink` was run: don't link again by itself. */
  githubOff?: boolean | undefined;
}

export function configDir(c: Ctx): string {
  const xdg = c.env["XDG_CONFIG_HOME"];
  const home = c.env["HOME"] ?? c.env["USERPROFILE"] ?? "";
  return join(xdg || join(home, ".config"), "squeak");
}

const file = (c: Ctx) => join(configDir(c), "cli.json");

export async function loadLogin(c: Ctx): Promise<Stored | undefined> {
  try {
    const s = JSON.parse(await readFile(file(c), "utf8")) as Stored;
    return s.token && s.expiresAt > c.now() ? s : undefined;
  } catch {
    return undefined;
  }
}

export async function requireLogin(c: Ctx): Promise<Stored> {
  const s = await loadLogin(c);
  if (!s) throw new CliError("You're not signed in.", "Run `squeak start` to sign in.", "not_signed_in", true);
  return s;
}

export async function saveLogin(c: Ctx, s: Stored): Promise<void> {
  await mkdir(configDir(c), { recursive: true });
  await writeFile(file(c), JSON.stringify(s) + "\n", { mode: 0o600 });
  await chmod(file(c), 0o600);
}

export async function clearLogin(c: Ctx): Promise<boolean> {
  const had = (await loadLogin(c)) !== undefined;
  await rm(file(c), { force: true });
  return had;
}

export interface PendingSignin {
  request: string;
  code: string;
  url: string;
  interval: number;
  expiresAt: number;
  /** The command that needed this sign-in: `login` ends by pointing back at it. */
  then?: string;
}

const pendingFile = (c: Ctx) => join(configDir(c), "cli-pending.json");

/** The sign-in request waiting for a person, if it is still valid. */
export async function loadPending(c: Ctx): Promise<PendingSignin | undefined> {
  try {
    const p = JSON.parse(await readFile(pendingFile(c), "utf8")) as PendingSignin;
    return p.request && p.expiresAt > c.now() ? p : undefined;
  } catch {
    return undefined;
  }
}

export async function savePending(c: Ctx, p: PendingSignin): Promise<void> {
  await mkdir(configDir(c), { recursive: true });
  await writeFile(pendingFile(c), JSON.stringify(p) + "\n", { mode: 0o600 });
}

export async function clearPending(c: Ctx): Promise<void> {
  await rm(pendingFile(c), { force: true });
}

/** A Member who joined but can't open the repository yet: `squeak wait` holds for the access notice, `join` clears it. */
export interface PendingAccess {
  pondId: string;
  remote: string;
  repo: string;
  inviter?: string;
}

const accessFile = (c: Ctx) => join(configDir(c), "cli-access.json");

export async function loadPendingAccess(c: Ctx): Promise<PendingAccess | undefined> {
  try {
    const p = JSON.parse(await readFile(accessFile(c), "utf8")) as PendingAccess;
    return p.pondId && p.remote ? p : undefined;
  } catch {
    return undefined;
  }
}

export async function savePendingAccess(c: Ctx, p: PendingAccess): Promise<void> {
  await mkdir(configDir(c), { recursive: true });
  await writeFile(accessFile(c), JSON.stringify(p) + "\n", { mode: 0o600 });
}

export async function clearPendingAccess(c: Ctx): Promise<void> {
  await rm(accessFile(c), { force: true });
}
