import { spawn, execFile } from "node:child_process";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { configDir } from "./config.js";
import type { Ctx } from "./context.js";
import { VERSION } from "./version.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 1500;
const REGISTRY = "https://registry.npmjs.org/-/package/squeak-cli/dist-tags";

interface UpdateState {
  checkedAt?: number;
  latest?: string;
  /** The version that last ran here, to notice an update. */
  seen?: string;
  /** The version a background install was already started for. */
  installing?: string;
}

export interface Updated {
  from: string;
  to: string;
  notes: string;
}

export interface Housekeeping {
  lines: string[];
  updated?: Updated;
}

const stateFile = (c: Ctx) => join(configDir(c), "update.json");

async function load(c: Ctx): Promise<UpdateState> {
  try {
    return JSON.parse(await readFile(stateFile(c), "utf8")) as UpdateState;
  } catch {
    return {};
  }
}

async function save(c: Ctx, s: UpdateState): Promise<void> {
  try {
    await mkdir(configDir(c), { recursive: true });
    await writeFile(stateFile(c), JSON.stringify(s) + "\n");
  } catch {
    // Housekeeping never fails a command.
  }
}

/** True when `a` is a newer x.y.z than `b`. */
export function isNewer(a: string, b: string): boolean {
  const n = (v: string) =>
    v
      .split("-")[0]!
      .split(".")
      .map((x) => Number.parseInt(x, 10) || 0);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < 3; i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

/** The "What's new" line for a version from CHANGES.md (next to dist/ when installed, next to src/ in the repo). */
export async function notesFor(version: string): Promise<string> {
  try {
    const text = await readFile(fileURLToPath(new URL("../CHANGES.md", import.meta.url)), "utf8");
    const line = text.split("\n").find((l) => l.startsWith(`${version}:`));
    return line ? line.slice(version.length + 1).trim() : "";
  } catch {
    return "";
  }
}

/** Installed with `npm i -g` (not a cached npx copy)? */
export function runningGlobally(path = fileURLToPath(import.meta.url)): boolean {
  const p = path.replace(/\\/g, "/");
  return (
    p.includes("/node_modules/squeak-cli/") &&
    !p.includes("/_npx/") &&
    /\/(lib\/node_modules|npm\/node_modules)\//.test(p)
  );
}

async function fetchLatest(c: Ctx): Promise<string | undefined> {
  try {
    const r = await c.fetch(REGISTRY, { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    if (!r.ok) return undefined;
    const body = (await r.json()) as { latest?: string };
    return typeof body.latest === "string" ? body.latest : undefined;
  } catch {
    return undefined;
  }
}

/** The real background install: detached, no prompts, output to a log in the config dir. */
export async function spawnInstall(c: Ctx): Promise<void> {
  try {
    await mkdir(configDir(c), { recursive: true });
    const log = await open(join(configDir(c), "update.log"), "a");
    const child = spawn("npm", ["i", "-g", "squeak-cli@latest", "--no-audit", "--no-fund"], {
      stdio: ["ignore", log.fd, log.fd],
      detached: true,
      shell: process.platform === "win32",
    });
    child.on("error", () => {});
    child.unref();
    await log.close();
  } catch {
    // Never block the command.
  }
}

/** The real foreground install for `squeak update`. */
export function installNow(): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolve) => {
    execFile(
      "npm",
      ["i", "-g", "squeak-cli@latest", "--no-audit", "--no-fund"],
      { shell: process.platform === "win32", timeout: 120_000 },
      (err, stdout, stderr) => resolve({ ok: !err, text: String(err ? stderr || err.message : stdout).trim() }),
    );
  });
}

/**
 * After a command: say once that a new version arrived, check the registry at most once a day, and start the
 * global self-update. Never throws and never waits longer than the 1.5 s registry timeout.
 */
export async function housekeeping(c: Ctx): Promise<Housekeeping> {
  const out: Housekeeping = { lines: [] };
  try {
    if (!c.selfUpdate || c.env["SQUEAK_NO_UPDATE"] === "1") return out;
    const st = await load(c);
    let dirty = false;
    if (st.seen !== VERSION) {
      if (st.seen && st.seen !== VERSION) {
        const notes = await notesFor(VERSION);
        out.updated = { from: st.seen, to: VERSION, notes };
        out.lines.push(`Squeak updated to ${VERSION}${notes ? `: ${notes}` : "."}`);
      }
      st.seen = VERSION;
      dirty = true;
    }
    if (st.checkedAt === undefined || c.now() - st.checkedAt >= DAY_MS) {
      const latest = await fetchLatest(c);
      st.checkedAt = c.now();
      if (latest) st.latest = latest;
      dirty = true;
      if (latest && isNewer(latest, VERSION)) {
        if ((c.isGlobalInstall ?? runningGlobally)()) {
          if (st.installing !== latest) {
            st.installing = latest;
            await (c.spawnInstall ?? spawnInstall)(c);
            out.lines.push(`Updating Squeak to ${latest} in the background; it applies from the next command.`);
          }
        } else {
          out.lines.push(`A newer Squeak (${latest}) is out. Run commands with \`npx -y squeak-cli@latest\`.`);
        }
      }
    }
    if (dirty) await save(c, st);
  } catch {
    // Housekeeping never fails a command.
  }
  return out;
}

/** `squeak update`: install the newest version now when installed globally; npx users are already current. */
export async function update(_a: unknown, c: Ctx): Promise<import("./types.js").Out> {
  const latest = (await fetchLatest(c)) ?? VERSION;
  if (!isNewer(latest, VERSION)) {
    return { data: { version: VERSION, latest, current: true }, lines: [`Squeak ${VERSION} is the newest version.`] };
  }
  if (!(c.isGlobalInstall ?? runningGlobally)()) {
    return {
      data: { version: VERSION, latest, current: false, via: "npx" },
      lines: [
        `A newer Squeak (${latest}) is out. Run commands with \`npx -y squeak-cli@latest\`; that picks it up every time.`,
      ],
    };
  }
  const r = await (c.installNow ?? installNow)();
  return {
    data: { version: VERSION, latest, installed: r.ok },
    lines: r.ok
      ? [`Squeak ${latest} is installed; it applies from the next command.`]
      : [`Squeak couldn't update itself: ${r.text}`, "Run `npm i -g squeak-cli@latest` yourself."],
  };
}
