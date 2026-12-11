import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CliRelay } from "../cloud/test/cli-fixture.js";
import type { Ctx, LaunchJob, Launcher } from "./context.js";
import { run, type Result } from "./run.js";
import { makeRepo, tmp } from "./world.test-support.js";

export const REMOTE_URL = "https://github.com/Acme/Payments.git";

/** A launcher that starts nothing: it records what the real one would have been asked to do. */
export class FakeLauncher implements Launcher {
  visible: LaunchJob[] = [];
  headless: LaunchJob[] = [];
  launchctlCalls: string[][] = [];
  failVisible = false;
  /** Called after a visible launch was recorded. */
  onVisible: (() => void) | undefined;
  async openVisible(job: LaunchJob): Promise<void> {
    if (this.failVisible) throw new Error("no Terminal");
    this.visible.push(job);
    this.onVisible?.();
  }
  async startHeadless(job: LaunchJob): Promise<void> {
    this.headless.push(job);
  }
  async launchctl(args: string[]) {
    this.launchctlCalls.push(args);
    return { ok: true, out: "" };
  }
  uid = () => 501;
}

/** One person on one machine: their own HOME, harness and checkout, talking to the shared in-memory relay. */
export class Person {
  readonly home = tmp("home");
  readonly env: Record<string, string>;
  /** Called the first time the CLI waits, e.g. to let a teammate act while this person's agent is waiting. */
  onSleep: (() => Promise<void>) | undefined;
  readonly progress: string[] = [];
  readonly launcher = new FakeLauncher();
  /** What the last `copy` put on this person's (fake) clipboard. */
  clipboard = "";
  /** Ends a long-running command (`watch`). */
  signal: AbortSignal | undefined;
  private pendingUrl: string | undefined;

  constructor(
    readonly relay: CliRelay,
    readonly name: string,
    readonly email: string,
    harnessEnv: Record<string, string>,
  ) {
    mkdirSync(join(this.home, ".config"), { recursive: true });
    this.env = {
      HOME: this.home,
      PATH: process.env["PATH"] ?? "",
      SQUEAK_RELAY_URL: relay.url,
      SQUEAK_GH: "/nonexistent/gh",
      SQUEAK_GH_DIRS: "",
      SQUEAK_PREFLIGHT: "0",
      SQUEAK_CLIQ_WAIT_SECONDS: "1",
      ...harnessEnv,
    };
  }

  /** A fresh checkout of the repository in its own folder. */
  checkout(): string {
    return makeRepo(REMOTE_URL);
  }

  tokenFile(): string {
    return join(this.home, ".config", "squeak", "cli.json");
  }

  tokenMode(): number {
    return statSync(this.tokenFile()).mode & 0o777;
  }

  ctx(cwd: string): Partial<Ctx> {
    return {
      env: this.env,
      cwd,
      now: () => this.relay.now(),
      sleep: async (ms) => {
        if (this.pendingUrl) {
          const url = new URL(this.pendingUrl);
          this.pendingUrl = undefined;
          this.relay.browserSession({ email: this.email, name: this.name });
          await this.relay.approveInBrowser(url.toString());
          this.relay.browserSession(null);
        }
        const hook = this.onSleep;
        this.onSleep = undefined;
        if (hook) await hook();
        this.relay.advance(ms);
      },
      openUrl: (u) => {
        this.pendingUrl = u.replace(/^https?:\/\/[^/]+/, this.relay.signInUrl);
      },
      progress: (t) => void this.progress.push(t),
      launcher: this.launcher,
      copy: async (text: string) => {
        this.clipboard = text;
        return true;
      },
      ...(this.signal ? { signal: this.signal } : {}),
      platform: "darwin",
      selfPaths: () => ({ node: "/usr/bin/node", script: "/opt/squeak/bin.js" }),
      tty: false,
      columns: 80,
    };
  }

  /** Runs a command the way an agent would: when sign-in is needed, `login --wait` while this person approves, then redo it. */
  async run(cwd: string, ...argv: string[]): Promise<Result> {
    const r = await run(argv, this.ctx(cwd));
    if (
      r.exitCode !== 0 ||
      (!r.stdout.includes('"state":"waiting_for_signin"') && !r.stdout.includes("Sign-in needs your person"))
    )
      return r;
    this.progress.push(r.stdout);
    await run(["login", "--wait"], this.ctx(cwd));
    return run(argv, this.ctx(cwd));
  }

  /** Run with --json and read the answer; throws with the output when the command failed. */
  // Scenario tests read answers freely, so the default shape is loose on purpose.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async json<T = Record<string, any>>(cwd: string, ...argv: string[]): Promise<T> {
    const r = await this.run(cwd, ...argv, "--json");
    if (r.exitCode !== 0) throw new Error(`squeak ${argv.join(" ")} failed: ${r.stdout}`);
    return JSON.parse(r.stdout) as T;
  }
}

export const sibhiHarness = { CLAUDECODE: "1" };
export const priyaHarness = { CODEX_SANDBOX: "seatbelt" };

export function writeFile(path: string, text: string): void {
  writeFileSync(path, text);
}
