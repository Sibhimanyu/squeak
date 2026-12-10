import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { ApiError, createApi, explain, type Api } from "../api.js";
import { flag, type Args } from "../args.js";
import { configDir, requireLogin, type Stored } from "../config.js";
import type { Ctx } from "../context.js";
import {
  launchedBefore,
  liveClones,
  loadDevice,
  markLaunched,
  rememberClone,
  saveDevice,
  type Device,
} from "../device.js";
import { CliError } from "../errors.js";
import { findRepo } from "../git.js";
import { LAUNCH_HARNESSES, launchJob, type LaunchReq } from "../launch.js";
import { normaliseHarness } from "../harness.js";
import { readState } from "../state.js";
import type { Out } from "../types.js";

const LABEL = "com.squeak.cli.watch";
const HOLD_SECONDS = 50;

const plistPath = (c: Ctx) =>
  join(c.env["HOME"] ?? c.env["USERPROFILE"] ?? "", "Library", "LaunchAgents", `${LABEL}.plist`);

const onPath = async (c: Ctx, program: string): Promise<boolean> => {
  for (const dir of (c.env["PATH"] ?? "").split(":").filter(Boolean)) {
    try {
      await access(join(dir, program), constants.X_OK);
      return true;
    } catch {
      // not in this directory
    }
  }
  return false;
};

/** The agent a launch starts when no Duck session is known: `--harness`, else the one saved, else claude or codex on PATH. */
async function preferredHarness(c: Ctx, a: Args, device: Device): Promise<string> {
  const given = flag(a, "harness");
  if (given) {
    const h = normaliseHarness(given);
    if (!LAUNCH_HARNESSES.includes(h)) {
      throw new CliError(
        `Squeak can start Claude Code or Codex, not ${given}.`,
        "Use --harness claude-code or --harness codex.",
        "bad_harness",
      );
    }
    return h;
  }
  if (device.harness && LAUNCH_HARNESSES.includes(device.harness)) return device.harness;
  if (await onPath(c, "claude")) return "claude-code";
  if (await onPath(c, "codex")) return "codex";
  throw new CliError(
    "Squeak found neither `claude` nor `codex` on this computer.",
    "Install one, or say which with `squeak watch --harness codex`.",
    "no_harness",
  );
}

const plist = (c: Ctx): string => {
  const { node, script } = (c.selfPaths ?? (() => ({ node: process.execPath, script: process.argv[1] ?? "squeak" })))();
  const dir = configDir(c);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const env = { PATH: c.env["PATH"] ?? "", HOME: c.env["HOME"] ?? "" };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>ProgramArguments</key><array><string>${esc(node)}</string><string>${esc(script)}</string><string>watch</string></array>
<key>EnvironmentVariables</key><dict>${Object.entries(env)
    .map(([k, v]) => `<key>${k}</key><string>${esc(v)}</string>`)
    .join("")}</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>StandardOutPath</key><string>${esc(join(dir, "watch.log"))}</string>
<key>StandardErrorPath</key><string>${esc(join(dir, "watch.log"))}</string>
</dict></plist>
`;
};

async function install(c: Ctx): Promise<Out> {
  if ((c.platform ?? process.platform) !== "darwin") {
    throw new CliError(
      "Keeping watch running at login works on a Mac only.",
      "Run `squeak watch` in a terminal instead.",
      "not_mac",
    );
  }
  const path = plistPath(c);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, plist(c));
  const domain = `gui/${c.launcher.uid()}`;
  await c.launcher.launchctl(["bootout", `${domain}/${LABEL}`]);
  const r = await c.launcher.launchctl(["bootstrap", domain, path]);
  if (!r.ok)
    throw new CliError(`launchd would not load it: ${r.out}`, "Run `squeak watch` in a terminal instead.", "launchctl");
  return {
    data: { installed: true, plist: path },
    lines: ["Squeak watch will now run whenever you log in. Stop it with `squeak watch --uninstall`."],
  };
}

async function uninstall(c: Ctx, api: Api, device: Device): Promise<Out> {
  await c.launcher.launchctl(["bootout", `gui/${c.launcher.uid()}/${LABEL}`]);
  await rm(plistPath(c), { force: true });
  await api.call("DELETE", `/cli/devices/${device.id}`).catch(() => {});
  return {
    data: { installed: false },
    lines: ["Squeak watch no longer runs at login, and this computer stopped watching."],
  };
}

interface Prefs {
  harness: string;
  headless: boolean;
  name: string;
}

async function register(api: Api, device: Device, prefs: Prefs, c: Ctx): Promise<void> {
  const remotes = Object.keys(await liveClones(c));
  try {
    await api.call("PUT", `/cli/devices/${device.id}`, { body: { name: prefs.name, harness: prefs.harness, remotes } });
  } catch (err) {
    throw explain(err);
  }
}

/** Starts the agent for one launch request and tells the backend how it went. Returns one plain line. */
async function handle(c: Ctx, api: Api, l: LaunchReq, prefs: Prefs): Promise<string> {
  const say = async (state: "started" | "failed") => {
    await api.call("POST", `/cli/launches/${l.id}`, { body: { state } }).catch(() => {});
  };
  if (await launchedBefore(c, l.id)) {
    await say("started");
    return `Already started for Task #${l.task}.`;
  }
  const cwd = (await liveClones(c))[l.pond.remote];
  if (!cwd) {
    await say("failed");
    return `No clone of ${l.pond.remote} here, so Task #${l.task} was not started. Run squeak join ${l.pond.remote} to clone it.`;
  }
  const harness = LAUNCH_HARNESSES.includes(l.harness) ? l.harness : prefs.harness;
  const headless = prefs.headless || (c.platform ?? process.platform) !== "darwin";
  const job = launchJob(l, harness, cwd, headless);
  const dir = join(configDir(c), "launches");
  try {
    if (headless) await c.launcher.startHeadless(job, join(dir, `${l.id}.log`));
    else await c.launcher.openVisible(job, join(dir, `${l.id}.command`));
  } catch (err) {
    await say("failed");
    return `Could not start ${job.cmd} for Task #${l.task}: ${err instanceof Error ? err.message : String(err)}`;
  }
  await markLaunched(c, l.id);
  await say("started");
  return `Started ${l.duck ? l.duck.name : "a Duck"} (${job.cmd}) in ${cwd} for Task #${l.task}.`;
}

/**
 * `watch`: opt-in. Registers this computer for the signed-in person, then holds one request at a time (ADR 0003) for
 * launch requests: a Task given to one of their Ducks that has no live session. Each one starts the harness with one fixed
 * prompt (ADR 0004). `--once` registers, asks once without waiting and exits.
 */
export async function watch(a: Args, c: Ctx): Promise<Out> {
  const login: Stored = await requireLogin(c);
  const api = createApi(c, login.token);
  const device = await loadDevice(c);
  if (a.flags["uninstall"] === true) return uninstall(c, api, device);
  const harness = await preferredHarness(c, a, device);
  const asked = a.flags["headless"];
  const headless = asked === undefined ? device.headless === true : asked !== "false";
  const given = flag(a, "name");
  const fallback = `${login.name.split(/\s+/)[0] ?? "My"}'s ${(c.platform ?? process.platform) === "darwin" ? "Mac" : "computer"}`;
  const name = given ?? device.name ?? c.env["SQUEAK_DEVICE_NAME"] ?? fallback;
  await saveDevice(c, { ...device, name, harness, headless });
  const prefs: Prefs = { harness, headless, name };
  if (a.flags["install"] === true) return install(c);

  // The clone this command runs in counts even if no command has saved it yet.
  const repo = await findRepo(c);
  if (repo?.remote && (await readState(repo.gitDir)).pond) await rememberClone(c, repo.remote, repo.root);
  await register(api, device, prefs, c);
  const once = a.flags["once"] === true;
  const started: string[] = [];
  const report = (line: string) => (once ? void started.push(line) : c.progress(line + "\n"));
  if (!once) {
    c.progress(
      `Watching for Tasks on ${name} (${harness}${prefs.headless ? ", headless" : ""}). Leave this running, or use squeak watch --install.\n`,
    );
  }

  let failures = 0;
  while (!c.signal?.aborted) {
    let launches: LaunchReq[];
    try {
      const r = await api.call<{ launches: LaunchReq[] }>(
        "GET",
        `/cli/devices/${device.id}/launches?wait=${once ? 0 : HOLD_SECONDS}`,
      );
      launches = r.body.launches;
      failures = 0;
    } catch (err) {
      if (err instanceof ApiError && err.code === "not_found") {
        await register(api, device, prefs, c);
        continue;
      }
      const e = explain(err);
      if (once || !(e instanceof CliError) || e.code === "not_signed_in") throw e;
      failures++;
      await c.sleep(Math.min(60_000, 2_000 * 2 ** Math.min(failures, 5)));
      continue;
    }
    for (const l of launches) report(await handle(c, api, l, prefs));
    if (once) break;
  }
  return { data: { started }, lines: started };
}
