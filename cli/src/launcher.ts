import { spawn } from "node:child_process";
import { chmod, mkdir, open, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { LaunchJob, Launcher } from "./context.js";

export const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The script a visible Terminal window runs: the folder, then the agent, in the person's login shell. */
export function visibleScript(job: LaunchJob): string {
  return `#!/bin/bash\ncd ${shQuote(job.cwd)} || exit 1\nexec ${[job.cmd, ...job.args].map(shQuote).join(" ")}\n`;
}

const run = (cmd: string, args: string[]) =>
  new Promise<{ ok: boolean; out: string }>((resolve) => {
    let out = "";
    try {
      const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
      child.stdout.on("data", (d) => (out += String(d)));
      child.stderr.on("data", (d) => (out += String(d)));
      child.on("error", (e) => resolve({ ok: false, out: e.message }));
      child.on("close", (code) => resolve({ ok: code === 0, out: out.trim() }));
    } catch (e) {
      resolve({ ok: false, out: e instanceof Error ? e.message : String(e) });
    }
  });

/** The real one. Refuses under a test runner, so no test can start an agent or reach launchctl by mistake. */
export function realLauncher(): Launcher {
  const guard = () => {
    if (process.env["VITEST"]) throw new Error("the real launcher must not run under tests");
  };
  return {
    async openVisible(job, scriptPath) {
      guard();
      await mkdir(dirname(scriptPath), { recursive: true });
      await writeFile(scriptPath, visibleScript(job), { mode: 0o755 });
      await chmod(scriptPath, 0o755);
      // -g: open in the background, so the window appears without taking the keyboard from what the person is doing.
      const r = await run("open", ["-g", "-a", "Terminal", scriptPath]);
      if (!r.ok) throw new Error(r.out || "could not open Terminal");
    },
    async startHeadless(job, logFile) {
      guard();
      await mkdir(dirname(logFile), { recursive: true });
      const fd = await open(logFile, "a");
      try {
        const child = spawn(job.cmd, job.args, { cwd: job.cwd, detached: true, stdio: ["ignore", fd.fd, fd.fd] });
        child.on("error", () => {});
        child.unref();
      } finally {
        await fd.close();
      }
    },
    launchctl(args) {
      guard();
      return run("launchctl", args);
    },
    uid: () => process.getuid?.() ?? 0,
  };
}
