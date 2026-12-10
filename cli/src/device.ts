import { randomBytes } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { configDir } from "./config.js";
import type { Ctx } from "./context.js";

/** This computer as Squeak knows it: a stable id, and what `squeak watch` was last told to prefer. */
export interface Device {
  id: string;
  name?: string;
  /** "claude-code" or "codex": the agent a launch starts when no Duck session is known. */
  harness?: string;
  headless?: boolean;
}

const deviceFile = (c: Ctx) => join(configDir(c), "device.json");
const clonesFile = (c: Ctx) => join(configDir(c), "clones.json");
const launchedFile = (c: Ctx) => join(configDir(c), "launched.json");

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function writeJson(c: Ctx, path: string, value: unknown): Promise<void> {
  await mkdir(configDir(c), { recursive: true });
  await writeFile(path, JSON.stringify(value) + "\n");
}

export async function loadDevice(c: Ctx): Promise<Device> {
  const had = await readJson<Partial<Device>>(deviceFile(c), {});
  if (typeof had.id === "string" && had.id) return { ...had, id: had.id };
  const device: Device = { ...had, id: `d${randomBytes(12).toString("base64url")}` };
  await writeJson(c, deviceFile(c), device);
  return device;
}

export async function saveDevice(c: Ctx, device: Device): Promise<void> {
  await writeJson(c, deviceFile(c), device);
}

/** Remote (normalised) to the folder of a clone on this computer. Written whenever a command runs in a Pond's clone. */
export async function loadClones(c: Ctx): Promise<Record<string, string>> {
  return readJson<Record<string, string>>(clonesFile(c), {});
}

export async function rememberClone(c: Ctx, remote: string, root: string): Promise<void> {
  const clones = await loadClones(c);
  if (clones[remote] === root) return;
  await writeJson(c, clonesFile(c), { ...clones, [remote]: root });
}

/** Clones whose folder still exists. */
export async function liveClones(c: Ctx): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [remote, dir] of Object.entries(await loadClones(c))) {
    try {
      await access(dir);
      out[remote] = dir;
    } catch {
      // The folder was moved or deleted.
    }
  }
  return out;
}

/** Launch ids this computer already acted on, so a launch the backend re-sent after a lost reply starts nothing twice. */
export async function launchedBefore(c: Ctx, id: string): Promise<boolean> {
  return (await readJson<string[]>(launchedFile(c), [])).includes(id);
}

export async function markLaunched(c: Ctx, id: string): Promise<void> {
  const ids = await readJson<string[]>(launchedFile(c), []);
  await writeJson(c, launchedFile(c), [...ids, id].slice(-50));
}

/** The running agent's own session id, when its harness shows it: Claude Code sets CLAUDE_CODE_SESSION_ID, Codex CODEX_THREAD_ID. */
export function sessionIdOf(env: Record<string, string | undefined>): string | undefined {
  for (const k of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID"]) {
    const v = env[k];
    if (v && /^[A-Za-z0-9_-]{1,100}$/.test(v)) return v;
  }
  return undefined;
}
