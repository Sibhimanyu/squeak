import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Ctx } from "./context.js";
import { CliError } from "./errors.js";

export interface Stored {
  token: string;
  email: string;
  name: string;
  expiresAt: number;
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
