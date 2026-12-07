import { SPLIT_WORKERS } from "../fleet/work-split.js";
import type { NativeStore } from "./store.js";

/**
 * The model setup a Pond last started a Duck with, remembered in the Pond's settings row. New Ducks in the Pond
 * default to it. The Mac sends it when a Duck is started from the one model control and only draws what comes back.
 * `preset` is the control's choice: a preset by id, `custom`, or `codex`.
 */
export const SETUP_CHOICES = ["best", "balanced", "save", "custom", "codex"] as const;
export type SetupChoice = (typeof SETUP_CHOICES)[number];

export interface PondSetup {
  preset: SetupChoice;
  agent: "claude" | "codex";
  modelId: string;
  level: string | null;
  code: string | null;
  run: string | null;
  planFirst: boolean;
}

export class PondSetupError extends Error {}

const LEVEL = /^[a-z][a-z0-9_-]{0,19}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:\-[\]]{0,79}$/;

const worker = (v: unknown, what: string): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string" || !SPLIT_WORKERS.some((w) => w.id === v)) {
    throw new PondSetupError(`${what} is not a model this Mac offers.`);
  }
  return v;
};

/** Checks a setup a surface sent. Codex never splits the work or holds changes; throws a plain sentence. */
export function parsePondSetup(body: unknown): PondSetup {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new PondSetupError("A setup is an object.");
  }
  const o = body as Record<string, unknown>;
  const extra = Object.keys(o).filter(
    (k) => !["preset", "agent", "modelId", "level", "code", "run", "planFirst"].includes(k),
  );
  if (extra.length) throw new PondSetupError(`Unknown field: ${extra[0]}.`);
  if (!SETUP_CHOICES.includes(o.preset as SetupChoice)) throw new PondSetupError("Unknown setup.");
  if (o.agent !== "claude" && o.agent !== "codex") throw new PondSetupError("Unknown agent.");
  if (typeof o.modelId !== "string" || !MODEL.test(o.modelId)) throw new PondSetupError("Name the lead model.");
  const level = o.level ?? null;
  if (level !== null && (typeof level !== "string" || !LEVEL.test(level))) throw new PondSetupError("Unknown effort.");
  const planFirst = o.planFirst ?? false;
  if (typeof planFirst !== "boolean") throw new PondSetupError("planFirst is true or false.");
  const code = worker(o.code, "The coder");
  const run = worker(o.run, "The test runner");
  if (o.agent === "codex" && (code || run || planFirst || o.preset !== "codex")) {
    throw new PondSetupError("Only a Claude duck splits the work or asks before changes.");
  }
  if (o.agent === "claude" && o.preset === "codex") throw new PondSetupError("Codex is not a Claude setup.");
  return { preset: o.preset as SetupChoice, agent: o.agent, modelId: o.modelId, level, code, run, planFirst };
}

/** What the Pond remembers; null when nothing was chosen yet or what is stored cannot be read. */
export function pondSetupOf(store: NativeStore, projectId: string): PondSetup | null {
  const raw = store.getPondSetupJson(projectId);
  if (!raw) return null;
  try {
    return parsePondSetup(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function rememberPondSetup(store: NativeStore, projectId: string, setup: PondSetup | null): void {
  store.savePondSetupJson(projectId, setup ? JSON.stringify(setup) : null);
}
