// Owns the Claude alias to CLI catalog id mapping (`toClaudeCliModel`). Must not spawn processes or hold state.
import { logger } from "../utils/logger.js";

const CLAUDE_MODEL_FAMILIES = new Set(["opus", "sonnet", "haiku", "fable"]);

/**
 * Conductor stores its own model-picker aliases in `sessions.model` ("opus-5-1m",
 * "fable-5-1", ...). The claude CLI only knows catalog ids ("claude-opus-5[1m]")
 * and rejects anything else with exit 1 before emitting any stream output, which
 * fails every turn the bridge starts. Conductor itself resolves the alias the same
 * way before spawning. Unknown aliases drop `--model` rather than kill the turn.
 */
export function toClaudeCliModel(model: string | null | undefined): string | null {
  if (!model) {
    return null;
  }
  const trimmed = model.trim();
  if (!trimmed || trimmed.startsWith("claude-")) {
    return trimmed || null;
  }
  const oneMillion = trimmed.endsWith("-1m");
  const base = oneMillion ? trimmed.slice(0, -3) : trimmed;
  if (!CLAUDE_MODEL_FAMILIES.has(base.split("-", 1)[0]!)) {
    logger.warn("unrecognized Claude model alias, using the CLI default", { model });
    return null;
  }
  return oneMillion ? `claude-${base}[1m]` : `claude-${base}`;
}
