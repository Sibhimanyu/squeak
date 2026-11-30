// What core knows of an agent process: its shape and the parsers for `ps`/`lsof` text. Must not run ps/lsof or
// observe anything itself; the observer is the external add-ons' (addons/external-shared/process-liveness.ts).

export interface LiveAgentProcess {
  pid: number;
  agent: "claude" | "codex";
  cwd: string | null;
  command: string;
  /**
   * The Claude session this process runs, from Claude Code's own `~/.claude/sessions/<pid>.json`. The process keeps
   * the folder it started in while its transcript follows every `cd`, so a folder alone loses a session that moved.
   */
  sessionId?: string;
  /**
   * What Claude Code's own pid file says the process is doing (`idle` / `busy` / `waiting`), only when the file's
   * `procStart` matches the process's real start (pid-reuse check). First-hand, so it outranks transcript inference.
   */
  claudeStatus?: "idle" | "busy" | "waiting";
}

/**
 * Match the executable, not the whole command line — otherwise every `grep
 * claude` and every editor holding a file called codex.md counts as an agent.
 *
 * `ps` joins argv with spaces, so argv[0] is not simply the first token:
 * The host keeps its binaries under "Application Support", whose space would
 * truncate the path to "/Users/…/Library/Application". Rebuild argv[0] by
 * extending across tokens, but only while the extra tokens still look like
 * parts of one path — the moment one starts with `/` or `-` it is an argument,
 * and everything past it belongs to the command line rather than the binary.
 */
export function classifyCommand(command: string): "claude" | "codex" | null {
  const tokens = command.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return null;
  }

  for (let length = 1; length <= tokens.length; length += 1) {
    if (length > 1) {
      const continuation = tokens[length - 1] ?? "";
      if (continuation.startsWith("/") || continuation.startsWith("-")) {
        break;
      }
    }
    const agent = agentForBinary((tokens.slice(0, length).join(" ").split("/").pop() ?? "").trim());
    if (agent) {
      return agent;
    }
  }

  return null;
}

function agentForBinary(binary: string): "claude" | "codex" | null {
  if (binary === "claude") {
    return "claude";
  }
  if (binary === "codex" || binary === "codex-app-server") {
    return "codex";
  }
  return null;
}

/** lsof field output: `p<pid>` lines followed by `n<path>` lines. */
export function parseLsofOutput(stdout: string): Map<number, string> {
  const cwdByPid = new Map<number, string>();
  let currentPid: number | null = null;

  for (const line of stdout.split("\n")) {
    if (line.startsWith("p")) {
      const pid = Number.parseInt(line.slice(1), 10);
      currentPid = Number.isFinite(pid) ? pid : null;
    } else if (line.startsWith("n") && currentPid !== null) {
      cwdByPid.set(currentPid, line.slice(1));
    }
  }

  return cwdByPid;
}
