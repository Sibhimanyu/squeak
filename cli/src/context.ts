import { spawn } from "node:child_process";

/** Everything the command runner touches outside itself. Tests pass fakes; `bin.ts` passes the real thing. */
export interface Ctx {
  env: Record<string, string | undefined>;
  cwd: string;
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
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
}

/** The relay's AppSail origin: `APPSAIL_RELAY_URL` in `src/cloud/location.ts`, where the daemon and Macs send device traffic. */
export const DEFAULT_RELAY = "https://squeak-cli-60083782173.development.catalystserverless.in/server/squeak_cli";

export function defaultCtx(): Ctx {
  return {
    env: process.env,
    cwd: process.cwd(),
    fetch: globalThis.fetch.bind(globalThis),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    openUrl: openInBrowser,
    progress: (text) => void process.stderr.write(text),
    write: (text) => void process.stdout.write(text),
    columns: process.stdout.columns || 80,
    tty: Boolean(process.stdout.isTTY),
  };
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
