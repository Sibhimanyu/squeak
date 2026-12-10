import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { LoadFixture } from "./host-load.test-fixture.js";

/**
 * Starts the real `squeakd host` against a fixture store in a temp dir (never the live host, ports 8477/8479, or the
 * real home) and drives it with the Mac's poll mix. Used by `host-load.test.ts` and `scripts/host-load.ts`.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");

export interface LoopDelay {
  p50: number;
  p95: number;
  p99: number;
  max: number;
  samples: number;
  spawns: Record<string, { count: number; ms: number }>;
  startup: { max: number; p99: number; spawns: Record<string, { count: number; ms: number }> } | null;
}

export interface RunningHost {
  port: number;
  token: string;
  child: ChildProcess;
  /** The event-loop delay histogram the preload wrote last, in ms. */
  loopDelay(): LoopDelay | null;
  /** Ends the start-up measurement: the histogram and spawn counts start again. */
  markSteady(): void;
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

export async function startHost(o: {
  /** The temp dir that holds the fixture's native.db; the host's support dir and HOME live beside it. */
  fixture: LoadFixture;
  /** `--cpu-prof` output dir; absent: no profile. */
  profileDir?: string;
}): Promise<RunningHost> {
  const home = path.join(o.fixture.dir, "home");
  const support = path.join(o.fixture.dir, "support");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(support, { recursive: true });
  fs.copyFileSync(o.fixture.dbPath, path.join(support, "native.db"));
  for (const ext of ["-wal", "-shm"]) {
    if (fs.existsSync(o.fixture.dbPath + ext))
      fs.copyFileSync(o.fixture.dbPath + ext, path.join(support, "native.db" + ext));
  }
  fs.writeFileSync(path.join(support, ".env"), "");
  fs.writeFileSync(
    path.join(home, ".gitconfig"),
    "[user]\n\tname = t\n\temail = t@t\n[init]\n\tdefaultBranch = main\n",
  );
  const port = await freePort();
  if (port === 8477 || port === 8479) throw new Error("refusing a live port");
  const loopFile = path.join(o.fixture.dir, "loop-delay.json");
  const execArgv = ["--import", "tsx", "--import", path.join(here, "host-load-preload.test-fixture.mjs")];
  if (o.profileDir) execArgv.push("--cpu-prof", `--cpu-prof-dir=${o.profileDir}`);
  const child = spawn(process.execPath, [...execArgv, path.join(repoRoot, "src", "squeak", "cli.ts"), "host"], {
    cwd: repoRoot,
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      SQUEAK_ENV_PATH: path.join(support, ".env"),
      SQUEAK_SUPPORT_DIR: support,
      SQUEAK_DB_PATH: path.join(support, "native.db"),
      SQUEAK_HOST_PORT: String(port),
      SQUEAK_AGENT_SDK_PREFETCH: "off",
      SQUEAK_LOOP_DELAY_FILE: loopFile,
      SQUEAK_SPAWN_TRACE: "1",
      CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
      CODEX_HOME: path.join(home, ".codex"),
      HTTPS_PROXY: "",
      HTTP_PROXY: "",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr?.on("data", (d: Buffer) => (stderr += d.toString()));
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  const tokenPath = path.join(support, "hook-token");
  let token = "";
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`host exited early: ${stderr.slice(-2000)}`);
    if (Date.now() > deadline) throw new Error(`host did not start: ${stderr.slice(-2000)}`);
    try {
      if (!token) token = fs.readFileSync(tokenPath, "utf8").trim();
      const r = await get({ port, token }, "/native/sessions");
      if (r.status === 200) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return {
    port,
    token,
    child,
    loopDelay() {
      try {
        return JSON.parse(fs.readFileSync(loopFile, "utf8"));
      } catch {
        return null;
      }
    },
    markSteady() {
      child.kill("SIGUSR2");
    },
    async stop() {
      child.kill("SIGTERM");
      const t = setTimeout(() => child.kill("SIGKILL"), 15_000);
      await exited;
      clearTimeout(t);
    },
  };
}

const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });

export function get(
  h: { port: number; token: string },
  p: string,
  method = "GET",
): Promise<{ status: number; ms: number; bytes: number }> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const req = http.request(
      { host: "127.0.0.1", port: h.port, path: p, method, headers: { "x-squeak-token": h.token }, agent },
      (res) => {
        let bytes = 0;
        res.on("data", (c: Buffer) => (bytes += c.length));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, ms: performance.now() - t0, bytes }));
      },
    );
    req.setTimeout(30_000, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

/**
 * A keep-alive socket the server closed (Node's 5 s idle timeout) just as we reused it resets: the one race every HTTP
 * client retries, URLSession included. A stalled shared CI runner hits it; the route itself never failed. One retry on
 * a connection reset only: a 5xx, a timeout or a refused connection still count as errors.
 */
export async function getRetryingStaleSocket(
  h: { port: number; token: string },
  p: string,
): Promise<{ status: number; ms: number; bytes: number }> {
  try {
    return await get(h, p);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ECONNRESET" && code !== "EPIPE") throw err;
    return get(h, p);
  }
}

/** Opens a long-lived stream and holds it (the Mac keeps five of these open); returns a closer. */
function hold(h: { port: number; token: string }, p: string): () => void {
  const req = http.request(
    { host: "127.0.0.1", port: h.port, path: p, headers: { "x-squeak-token": h.token } },
    (res) => res.resume(),
  );
  req.on("error", () => undefined);
  req.end();
  return () => req.destroy();
}

export interface RouteStat {
  route: string;
  count: number;
  p50: number;
  p95: number;
  max: number;
  errors: number;
}

export interface LoadReport {
  routes: RouteStat[];
  /** Requests the emulated Macs sent, per minute per Mac (scaled back to real time). */
  requestsPerMinutePerMac: number;
  loop: ReturnType<RunningHost["loopDelay"]>;
  /** Spawns by command and caller in the second half only (the idle part), count per key. */
  idleSpawns: Record<string, number>;
  /**
   * Git processes the host started during the run (`total`), and how many per minute of the Mac's time in the second half of
   * the run (`steadyPerMinute`: by then every cache is warm and nothing changes, so this is the idle rate). `gh` is counted apart.
   */
  spawns: { gitTotal: number; ghTotal: number; gitSteadyPerMinute: number; ghSteadyPerMinute: number };
}

const countSpawns = (loop: LoopDelay | null): { git: number; gh: number } => {
  let git = 0;
  let gh = 0;
  for (const [key, v] of Object.entries(loop?.spawns ?? {})) {
    // `diff-tree` is the one-time fill of old turns' files (the fixture's turns predate `turn_files`): not an idle cost.
    if (/^(async|SYNC) git diff-tree(\s|$)/.test(key)) continue;
    if (/^(async|SYNC) git(\s|$)/.test(key)) git += v.count;
    else if (/^(async|SYNC) gh(\s|$)/.test(key)) gh += v.count;
  }
  return { git, gh };
};

const pct = (xs: number[], q: number): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
};

/**
 * One Mac's idle poll mix (macos/Sources: Broker 2 s `GET /native/sessions`; PondsModel every 120 s: directory, list, the
 * open Pond; RailWarmer every 10 s: Pond changes; GitRefresher every 10 s per mounted chat; chat turns and tail; the
 * Broker's name walk every 60 s; the five streams the Mac keeps open). `speed` shrinks every interval by that factor, so a
 * short test replays minutes of polling.
 */
export async function driveMacs(
  h: RunningHost,
  f: LoadFixture,
  o: {
    macs: number;
    seconds: number;
    speed: number;
    extraBurstAtStart?: boolean;
    /**
     * `poll`: the Mac before the repository stream (git, changes and Pond changes every 10 s). `push` (default): the Mac
     * now: it holds `/native/repo-events/stream` and asks again on a push, with a 60 s fallback poll.
     */
    mix?: "poll" | "push";
  },
): Promise<LoadReport> {
  const gitEvery = o.mix === "poll" ? 10 : 60;
  h.markSteady();
  await new Promise((r) => setTimeout(r, 600));
  const stats = new Map<string, { ms: number[]; errors: number }>();
  let requests = 0;
  const norm = (p: string): string =>
    p.replace(/\?.*$/, "").replace(/\/native\/(projects|ponds|sessions|workspaces)\/[^/]+/, "/native/$1/:id");
  const call = async (p: string): Promise<void> => {
    requests += 1;
    const key = `GET ${norm(p)}`;
    const e = stats.get(key) ?? { ms: [], errors: 0 };
    stats.set(key, e);
    try {
      const r = await getRetryingStaleSocket(h, p);
      e.ms.push(r.ms);
      if (r.status >= 500) e.errors += 1;
    } catch (err) {
      e.errors += 1;
      console.log(`host-load: ${key} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const open = f.ponds[0]!;
  const openChats = open.streams.map((s) => s.sessionId);
  const longChat = f.longSessions[0]!;
  const stopAll: Array<() => void> = [];
  const timers: NodeJS.Timeout[] = [];
  const every = (seconds: number, fn: () => Promise<void>, offset = 0): void => {
    const ms = (seconds * 1000) / o.speed;
    let busy = false;
    const tick = (): void => {
      // One in flight per loop, like the Mac's own gates: a slow host is not asked again on top of itself.
      if (busy) return;
      busy = true;
      void fn().finally(() => (busy = false));
    };
    timers.push(setTimeout(() => timers.push(setInterval(tick, ms)), (offset * 1000) / o.speed));
  };
  for (let m = 0; m < o.macs; m++) {
    const jitter = (m * 0.37) % 1;
    stopAll.push(hold(h, `/native/ponds/stream`));
    stopAll.push(hold(h, `/native/sessions/${longChat}/stream`));
    stopAll.push(hold(h, `/native/projects/${open.projectId}/room/stream`));
    stopAll.push(hold(h, `/native/projects/${open.projectId}/artifacts/stream`));
    stopAll.push(hold(h, `/native/show-requests/stream`));
    if (o.mix !== "poll") stopAll.push(hold(h, `/native/repo-events/stream`));
    // The cold open: the directory, the Pond list, every Pond's detail, names, then settling.
    if (o.extraBurstAtStart) {
      void (async () => {
        await Promise.all([call("/native/directory"), call("/native/ponds"), call("/native/projects")]);
        await Promise.all(f.ponds.map((p) => call(`/native/projects/${p.projectId}/workspaces`)));
        await Promise.all(f.ponds.map((p) => call(`/native/projects/${p.projectId}/ducks`)));
      })();
    }
    every(2, () => call("/native/sessions"), jitter);
    every(
      120,
      async () => {
        await call("/native/directory");
        await call("/native/ponds");
        await call(`/native/ponds/${open.projectId}`);
        await call("/native/ponds/invitations");
      },
      jitter,
    );
    every(
      60,
      async () => {
        await call("/native/projects");
        for (const p of f.ponds) await call(`/native/projects/${p.projectId}/workspaces`);
      },
      jitter,
    );
    every(gitEvery, () => call(`/native/projects/${open.projectId}/changes`), jitter);
    every(10, () => call(`/native/projects/${open.projectId}/ducks`), jitter);
    for (const id of openChats) every(gitEvery, () => call(`/native/sessions/${id}/git`), jitter);
    every(10, () => call(`/native/sessions/${longChat}/turns`), jitter);
    every(10, () => call(`/native/sessions/${longChat}/messages?before=latest&limit=40&skip=system/progress`), jitter);
    every(15, () => call("/native/pond-streams"), jitter);
  }
  await new Promise((r) => setTimeout(r, (o.seconds * 1000) / 2));
  await new Promise((r) => setTimeout(r, 700)); // the preload writes its counts every 500 ms
  const midLoop = h.loopDelay();
  const midway = countSpawns(midLoop);
  await new Promise((r) => setTimeout(r, (o.seconds * 1000) / 2));
  await new Promise((r) => setTimeout(r, 700));
  const finish = countSpawns(h.loopDelay());
  const halfMinutes = ((o.seconds / 2 + 0.7) * o.speed) / 60;
  for (const t of timers) {
    clearTimeout(t);
    clearInterval(t);
  }
  for (const c of stopAll) c();
  const routes: RouteStat[] = [...stats.entries()].map(([route, e]) => ({
    route,
    count: e.ms.length,
    p50: pct(e.ms, 0.5),
    p95: pct(e.ms, 0.95),
    max: Math.max(0, ...e.ms),
    errors: e.errors,
  }));
  routes.sort((a, b) => b.p95 - a.p95);
  return {
    routes,
    requestsPerMinutePerMac: requests / o.macs / ((o.seconds * o.speed) / 60),
    loop: h.loopDelay(),
    idleSpawns: (() => {
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(h.loopDelay()?.spawns ?? {})) {
        const n = v.count - (midLoop?.spawns[k]?.count ?? 0);
        if (n > 0) out[k] = n;
      }
      return out;
    })(),
    spawns: {
      gitTotal: finish.git,
      ghTotal: finish.gh,
      gitSteadyPerMinute: (finish.git - midway.git) / halfMinutes,
      ghSteadyPerMinute: (finish.gh - midway.gh) / halfMinutes,
    },
  };
}

export function formatReport(r: LoadReport): string {
  const lines = ["route                                  n     p50     p95     max  err"];
  for (const s of r.routes) {
    lines.push(
      `${s.route.padEnd(36)} ${String(s.count).padStart(5)} ${s.p50.toFixed(0).padStart(7)} ${s.p95.toFixed(0).padStart(7)} ${s.max.toFixed(0).padStart(7)} ${String(s.errors).padStart(4)}`,
    );
  }
  lines.push(`requests/min/Mac (real time): ${r.requestsPerMinutePerMac.toFixed(1)}`);
  lines.push(
    `git spawns: ${r.spawns.gitTotal} in the run, ${r.spawns.gitSteadyPerMinute.toFixed(1)}/min in the second half (idle, one-time turn-file backfill excluded); gh: ${r.spawns.ghTotal}, ${r.spawns.ghSteadyPerMinute.toFixed(1)}/min`,
  );
  if (r.loop) {
    lines.push(
      `event loop delay ms: p50 ${r.loop.p50.toFixed(1)} p95 ${r.loop.p95.toFixed(1)} p99 ${r.loop.p99.toFixed(1)} max ${r.loop.max.toFixed(1)}`,
    );
    if (r.loop.startup)
      lines.push(`start-up loop delay ms: p99 ${r.loop.startup.p99.toFixed(1)} max ${r.loop.startup.max.toFixed(1)}`);
    lines.push("idle (second half) spawns by command @ caller:");
    for (const [k, n] of Object.entries(r.idleSpawns)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20))
      lines.push(`  ${String(n).padStart(5)}  ${k}`);
    const spawned = Object.entries(r.loop.spawns)
      .sort((a, b) => b[1].ms - a[1].ms)
      .slice(0, 24);
    lines.push("child processes spawned in the run (count, ms the spawn call held the loop):");
    for (const [k, v] of spawned)
      lines.push(`  ${String(v.count).padStart(5)} ${v.ms.toFixed(0).padStart(6)} ms  ${k}`);
  }
  return lines.join("\n");
}
