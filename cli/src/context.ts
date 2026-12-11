import { spawn } from "node:child_process";
import { realLauncher } from "./launcher.js";

/** A harness command to run in a folder. The launcher runs it; it never builds it. */
export interface LaunchJob {
  cmd: string;
  args: string[];
  cwd: string;
}

/** The only code that starts programs for `squeak watch`: tests pass a fake, so no test starts an agent or calls launchctl. */
export interface Launcher {
  /** A new visible terminal window running the job, opened in the background (no keyboard focus taken). */
  openVisible(job: LaunchJob, scriptPath: string): Promise<void>;
  /** The job as a background process, its output going to `logFile`. */
  startHeadless(job: LaunchJob, logFile: string): Promise<void>;
  launchctl(args: string[]): Promise<{ ok: boolean; out: string }>;
  uid(): number;
}

/** Everything the command runner touches outside itself. Tests pass fakes; `bin.ts` passes the real thing. */
export interface Ctx {
  env: Record<string, string | undefined>;
  cwd: string;
  fetch: typeof fetch;
  now: () => number;
  /** 0..1, for retry jitter. Tests pass a fixed one. */
  random?: () => number;
  sleep: (ms: number) => Promise<void>;
  /** What the harness piped to a hook (JSON with `session_id`), read within half a second. Absent: nothing piped. */
  stdin?: () => Promise<string>;
  /** Open a link in the browser. Never throws. */
  openUrl: (url: string) => void;
  /** Lines shown while a command is still working (the sign-in link). The bin sends them to stderr. */
  progress: (text: string) => void;
  /** Live output for `watch`. */
  write: (text: string) => void;
  columns: number;
  tty: boolean;
  signal?: AbortSignal;
  /** True only for the real bin: check for a newer version and keep Squeak current. Tests leave it off. */
  selfUpdate?: boolean;
  /** Installed with `npm i -g`? Default: looks at where this file runs from. */
  isGlobalInstall?: () => boolean;
  /** Start `npm i -g squeak-cli@latest` in the background. */
  spawnInstall?: (c: Ctx) => Promise<void>;
  /** Run the global install and wait (`squeak update`). */
  installNow?: () => Promise<{ ok: boolean; text: string }>;
  /** Puts text on the system clipboard; true when it worked. Only the real bin sets it, so a test never touches a clipboard. */
  copy?: (text: string) => Promise<boolean>;
  /** Starts agents and talks to launchd for `squeak watch`. */
  launcher: Launcher;
  /** The program the LaunchAgent runs: node and the squeak script. */
  selfPaths?: () => { node: string; script: string };
  platform?: string;
  /** What `squeak github setup` runs to install gh. Tests pass fakes; absent means the real brew and download. */
  ghInstall?: import("./gh-install.js").InstallDeps;
}

/** The CLI backend API (Catalyst AppSail); `cli/cloud/target.json` is the one place it is set (set-target.mjs). */
export const DEFAULT_RELAY = "https://squeak-cli-api-50048786182.development.catalystappsail.in";

export function defaultCtx(): Ctx {
  return {
    env: process.env,
    cwd: process.cwd(),
    fetch: globalThis.fetch.bind(globalThis),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    openUrl: openInBrowser,
    stdin: readStdin,
    progress: (text) => void process.stderr.write(text),
    write: (text) => void process.stdout.write(text),
    columns: process.stdout.columns || 80,
    tty: Boolean(process.stdout.isTTY),
    launcher: realLauncher(),
  };
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    let text = "";
    const timer = setTimeout(() => resolve(text), 500);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => void (text += chunk));
    process.stdin.on("end", () => (clearTimeout(timer), resolve(text)));
    process.stdin.on("error", () => (clearTimeout(timer), resolve("")));
  });
}

/** The system clipboard, by whatever tool the machine has (pbcopy, wl-copy, xclip, xsel, clip). False when there is none. */
export function copyToClipboard(text: string): Promise<boolean> {
  const tools: Array<[string, string[]]> =
    process.platform === "darwin"
      ? [["pbcopy", []]]
      : process.platform === "win32"
        ? [["clip", []]]
        : [
            ["wl-copy", []],
            ["xclip", ["-selection", "clipboard"]],
            ["xsel", ["--clipboard", "--input"]],
          ];
  const attempt = (i: number): Promise<boolean> => {
    const tool = tools[i];
    if (!tool) return Promise.resolve(false);
    return new Promise((resolve) => {
      const child = spawn(tool[0], tool[1], { stdio: ["pipe", "ignore", "ignore"] });
      child.on("error", () => resolve(attempt(i + 1)));
      child.on("close", (code) => resolve(code === 0 ? true : attempt(i + 1)));
      child.stdin.on("error", () => undefined);
      child.stdin.end(text);
    });
  };
  return attempt(0);
}

function openInBrowser(url: string): void {
  const [cmd, args]: [string, string[]] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // No browser here (SSH, a container): the link and code are printed anyway.
  }
}
