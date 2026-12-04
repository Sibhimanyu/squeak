// Preloaded (node --import) into the host child of a load run: writes its event-loop delay histogram (ms) and a count of
// every child process it spawned (and how long the spawn call itself held the loop) to SQUEAK_LOOP_DELAY_FILE every
// 500 ms. Measurement only; nothing in production imports this.
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import fs from "node:fs";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import process from "node:process";
import { promisify } from "node:util";
import { setInterval } from "node:timers";

const file = process.env.SQUEAK_LOOP_DELAY_FILE;
if (file) {
  let spawns = {};
  let startup = null;
  const label = (cmd, args) => {
    const a = args.filter((x) => typeof x === "string" && !x.startsWith("-") && !x.startsWith("/"));
    return `${String(cmd).split("/").pop()} ${a.slice(0, 2).join(" ")}`.trim();
  };
  const note = (kind, key, ms) => {
    const e = (spawns[`${kind} ${key}`] ??= { count: 0, ms: 0 });
    e.count += 1;
    e.ms += ms;
  };
  const wrap = (name, kind) => {
    const real = cp[name];
    const wrapped = function (cmd, args, ...rest) {
      const t = performance.now();
      try {
        return real.call(this, cmd, args, ...rest);
      } finally {
        const env = rest.find((x) => x && typeof x === "object" && x.env)?.env;
        const who = env?.SQUEAK_GIT_CALLER;
        note(kind, label(cmd, Array.isArray(args) ? args : []) + (who ? ` @ ${who}` : ""), performance.now() - t);
      }
    };
    // `promisify(execFile)` resolves { stdout, stderr } through this symbol: a wrapper without it hands callers the bare
    // stdout string (the checkpoint reads broke in earlier runs), and the real one would skip the count.
    const custom = real[promisify.custom];
    if (custom) {
      wrapped[promisify.custom] = function (cmd, args, ...rest) {
        const t = performance.now();
        try {
          return custom.call(this, cmd, args, ...rest);
        } finally {
          const env = rest.find((x) => x && typeof x === "object" && x.env)?.env;
          const who = env?.SQUEAK_GIT_CALLER;
          note(kind, label(cmd, Array.isArray(args) ? args : []) + (who ? ` @ ${who}` : ""), performance.now() - t);
        }
      };
    }
    cp[name] = wrapped;
  };
  wrap("spawn", "async");
  wrap("execFile", "async");
  wrap("spawnSync", "SYNC");
  wrap("execFileSync", "SYNC");
  syncBuiltinESMExports();
  const h = monitorEventLoopDelay({ resolution: 10 });
  h.enable();
  // SIGUSR2: the run's start-up is over. What was measured so far is kept as `startup`; the histogram starts again.
  process.on("SIGUSR2", () => {
    startup = { max: h.max / 1e6, p99: h.percentile(99) / 1e6, spawns };
    h.reset();
    spawns = {};
  });
  setInterval(() => {
    const ms = (n) => n / 1e6;
    try {
      fs.writeFileSync(
        file,
        JSON.stringify({
          p50: ms(h.percentile(50)),
          p95: ms(h.percentile(95)),
          p99: ms(h.percentile(99)),
          max: ms(h.max),
          samples: h.count,
          spawns,
          startup,
        }),
      );
    } catch {
      /* the run is over */
    }
  }, 500).unref();
}
