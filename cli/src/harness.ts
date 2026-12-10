export type HarnessId = "claude-code" | "codex" | "cursor" | "gemini-cli" | "unknown";

const LABELS: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  "gemini-cli": "Gemini CLI",
  unknown: "agent",
};

/** The agent program a command runs inside, read from its environment. Claude Code is checked first because it is
 * often started from an editor terminal that also sets Cursor's variables. `CODEX_HOME` alone is a config path many
 * people set globally, so it does not count. */
export function detectHarness(env: Record<string, string | undefined>): HarnessId {
  const set = (k: string) => env[k] !== undefined && env[k] !== "";
  const names = Object.keys(env).filter(set);
  if (set("CLAUDECODE") || names.some((k) => k.startsWith("CLAUDE_CODE_"))) return "claude-code";
  if (names.some((k) => k.startsWith("CODEX_") && k !== "CODEX_HOME")) return "codex";
  if (set("GEMINI_CLI")) return "gemini-cli";
  if (names.some((k) => k.startsWith("CURSOR_"))) return "cursor";
  return "unknown";
}

/** Normalise a `--harness` value the person typed. */
export function normaliseHarness(value: string): string {
  const v = value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  if (v === "claude" || v === "claudecode") return "claude-code";
  if (v === "gemini") return "gemini-cli";
  return v || "unknown";
}

export function harnessLabel(id: string): string {
  return LABELS[id] ?? id;
}
