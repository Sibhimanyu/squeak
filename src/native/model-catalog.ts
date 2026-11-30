import type { NewChatAgent } from "../fleet/chat-starter.js";

/**
 * Squeak's own model catalog: what a new chat may use when Conductor's picker data is not there
 * (Conductor uninstalled, or its database unreadable). Ids are Conductor-style aliases because that is
 * what a chat stores; `toClaudeCliModel` turns a Claude alias into the CLI's catalog id
 * (`opus-5-5-1m` -> `claude-opus-5-5[1m]`). Update with `claude-pricing.ts` when a model ships.
 */
export interface BuiltinModel {
  agent: NewChatAgent;
  id: string;
  label: string;
  levels: string[];
  defaultLevel?: string;
  favorite: boolean;
  /** The named second model (same agent, in this catalog) a chat retries with when the runner refuses this one. */
  fallback: string;
}

const CLAUDE = ["low", "medium", "high", "xhigh", "max"];
const CODEX = ["low", "medium", "high", "xhigh"];

export function builtinChatModels(): BuiltinModel[] {
  const claude = (id: string, label: string, favorite: boolean, fallback: string, levels = CLAUDE): BuiltinModel => ({
    agent: "claude",
    id,
    label,
    levels,
    ...(levels.includes("medium") ? { defaultLevel: "medium" } : {}),
    favorite,
    fallback,
  });
  const codex = (
    id: string,
    label: string,
    favorite: boolean,
    defaultLevel: string,
    fallback: string,
  ): BuiltinModel => ({
    agent: "codex",
    id,
    label,
    levels: CODEX,
    defaultLevel,
    favorite,
    fallback,
  });
  return [
    claude("opus-5-5-1m", "Opus 5.5 · 1M", true, "sonnet-5-5-1m"),
    claude("sonnet-5-5-1m", "Sonnet 5.5 · 1M", true, "haiku-4-5"),
    codex("gpt-6.1-sol", "GPT 6.1 Sol", true, "high", "gpt-5.6-terra"),
    claude("fable-5-1", "Fable 5.1", false, "opus-5-5-1m"),
    claude("haiku-4-5", "Haiku 4.5", false, "sonnet-5-5-1m", []),
    codex("gpt-5.6-terra", "GPT 5.6 Terra", false, "medium", "gpt-5.4"),
    codex("gpt-5.4", "GPT 5.4", false, "medium", "gpt-5.6-terra"),
  ];
}

/**
 * The small model every light step uses (titles, summaries, the Room handoff and finish lines, the decider's second
 * opinion, the assistant): never the chat's own model. `model` is the CLI's own newest-Haiku alias; `fallback` is the
 * named second one when the CLI refuses the alias.
 */
export const LIGHT_MODEL = { model: "haiku", fallback: "claude-haiku-4-5" } as const;

/** A catalog model by id (case-insensitive) or Claude family alias (`opus` is the first `opus-*`). */
export function findCatalogModel(requested: string | null | undefined): BuiltinModel | undefined {
  const want = requested?.trim().toLowerCase();
  if (!want) return undefined;
  const catalog = builtinChatModels();
  return (
    catalog.find((m) => m.id.toLowerCase() === want) ??
    (/^[a-z]+$/.test(want) ? catalog.find((m) => m.agent === "claude" && m.id.startsWith(`${want}-`)) : undefined)
  );
}

/** Models a runner has refused since the daemon started (it is one process, so this resets with it). */
const refused = new Set<string>();

export function markModelUnavailable(id: string): void {
  refused.add(id);
}

export function isModelUnavailable(id: string): boolean {
  return refused.has(id);
}

/** Forgets what was refused (tests; an account change). */
export function clearUnavailableModels(): void {
  refused.clear();
}

/** The named second model for `id`, or null when the catalog does not know `id`. */
export function modelFallback(id: string): string | null {
  return findCatalogModel(id)?.fallback ?? null;
}

/**
 * The one place a requested model becomes `{ model, fallback }`: `model` is what to run (the request itself, or, when
 * it was refused earlier this run, the first model of its fallback chain that was not); `fallback` is the named second
 * model to retry with once if the runner refuses it. null: the catalog does not know the request.
 */
export function resolveRequestedModel(
  requested: string | null | undefined,
): { model: string; fallback: string } | null {
  const hit = findCatalogModel(requested);
  if (!hit) return null;
  let m = hit;
  for (let i = 0; i < 8 && refused.has(m.id); i++) {
    const next = findCatalogModel(m.fallback);
    if (!next) break;
    m = next;
  }
  return { model: m.id, fallback: m.fallback };
}

/** Does a runner's failure text say it refused the model (unknown to the CLI or the account, or no access)? */
export function isModelRefusal(detail: string | null | undefined): boolean {
  if (!detail) return false;
  return /issue with the selected model|may not exist or you may not have access|model[^.\n]{0,80}(not[_ ]found|does not exist|is not available|isn'?t available)|not_found_error[^\n]{0,60}model/i.test(
    detail,
  );
}

/** "opus-5-5-1m" is "Opus 5.5"; an id the catalog does not know comes back as it is. */
export function modelDisplayName(id: string): string {
  const hit = findCatalogModel(id);
  return hit ? hit.label.split(" · ")[0]! : id;
}
