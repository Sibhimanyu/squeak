import { type TitleModelCall } from "./auto-title.js";
import { likelyPaths, pathOverlapOf } from "./board-paths.js";
import { tokenize } from "./words.js";

/**
 * The decider: when a Task is made, one choice: give it to a Duck, hatch a new Duck, or wait. Score-based, no hard
 * rule about any one input. Similarity and code-area overlap say how well a Duck fits; a full context window counts
 * against it (less for a small, closely related Task); being busy counts only a little; a Closed Duck is as eligible
 * as any other, so it can come back for related work. A model is asked only when the score is unsure, and when it is
 * still unsure the answer is a new Duck (a mistake then costs a fresh start, not a polluted context).
 *
 * It runs only when a Task is made. Its reasoning is shown as the Room's routing line and kept out of every Duck's
 * context: nothing here ever reaches a prompt.
 */

/** One Duck as the decider sees it (built by the host from its own records; the decider reads nothing itself). */
export interface DeciderDuck {
  id: string;
  name: string;
  open: boolean;
  /** Working a turn right now. */
  busy: boolean;
  /** How full its context window is, 0..100; null when unknown (never a fake 0). */
  contextPercent: number | null;
  /** Its Tasks and what it was asked, newest first: the text the new Task is compared with. */
  tasks: string[];
  /** The files it changed (paths or names), from its timeline's edit and write steps. */
  touched: string[];
  /** The Board (spec 30): the paths it works in (declared and recently edited, repo-relative). Absent: none. */
  paths?: string[];
  /** The Board: its one-line goal while it works a Task. Absent: none. */
  goal?: string;
}

export type Decision =
  | { kind: "duck"; duckId: string; reason: string }
  | { kind: "hatch"; reason: string }
  | { kind: "wait"; reason: string };

/** A Duck's fit for the Task, with the pieces the score was made of (the table tests read these). */
export interface ScoredDuck {
  duckId: string;
  name: string;
  score: number;
  similarity: number;
  overlap: number;
  /** The Board: how far its paths overlap the paths the Task names or likely touches, 0..1 (1: a path the Task names). */
  pathOverlap: number;
  contextPenalty: number;
  busyPenalty: number;
  /** "related to icon work", "knows Toolbar.swift". */
  reason: string;
}

export type DeciderResult = Decision & { ranked: ScoredDuck[] };

/** What routing adds beside the Task's own text (spec 30). */
export interface DeciderContext {
  /** The Room discussion the Task carries, read with its text (a bare "make it a task" is routed on this). */
  discussion?: string;
  /** The Pond's file list, to resolve the file names the words name and to match the words to files. */
  files?: string[];
}

/** How alike the Task is to each text, 0..1 apiece. The on-device embedding adapter replaces the local one. */
export interface SimilarityPort {
  similarities(task: string, texts: string[]): Promise<number[]>;
}

export type ModelChoice = { kind: "duck"; duckId: string } | { kind: "hatch" } | { kind: "wait" };

export interface DeciderModelInput {
  task: string;
  ducks: Array<{ duckId: string; name: string; summary: string }>;
}

/** The adapter seam for the model that settles an unsure score. null = it is not sure either. */
export interface DeciderModelPort {
  choose(input: DeciderModelInput): Promise<ModelChoice | null>;
  /** Optional: the name of the Pond role that fits a task, as the model wrote it (any text; `pickRole` checks it). */
  chooseRole?(input: RoleModelInput): Promise<string | null>;
}

/** A Pond role as the decider sees it: the name and the one line a person wrote for it. */
export interface DeciderRole {
  name: string;
  description: string;
}

export interface RoleModelInput {
  task: string;
  roles: DeciderRole[];
}

/** Weights and bands. A score at or above GIVE gives the Task to the Duck; below HATCH it hatches; between, a model asks. */
export const DECIDER_WEIGHTS = {
  /** What the code-area overlap adds to the room left over by text similarity. */
  overlapShare: 0.6,
  /** What the Board's path overlap adds to the room left over by the rest: the strongest signal, so the largest share. */
  pathShare: 0.85,
  /** The most a full context costs, at 100%. Below half it costs a little, past half it climbs steeply. */
  contextMax: 0.8,
  contextBelowHalf: 0.1,
  /** How much of that a small, closely related Task is spared. */
  smallRelatedRelief: 0.8,
  /** A big Task counts a full context this much worse. */
  largeTaskExtra: 0.5,
  busy: 0.05,
  give: 0.5,
  hatch: 0.2,
};

/** How much the discussion's similarity counts against the Task text's own. */
const DISCUSSION_DISCOUNT = 0.85;

const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));

/** Lowercase words of 3+ letters; camelCase, paths and file names split into their words; no stop words. */
export function words(text: string): string[] {
  return tokenize(text, { splitCamel: true });
}

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Short texts that are plainly about the same thing share a few words and score a cosine near 0.3; the bands below read
 * 0.5 as "clearly related", so the local cosine is stretched to that scale (no shared word still scores 0).
 */
const COSINE_STRETCH = 2;

/** The local similarity: TF-IDF cosine over the Task and the Duck's texts (the Task is one document of the corpus). */
export class LocalSimilarity implements SimilarityPort {
  async similarities(task: string, texts: string[]): Promise<number[]> {
    const docs = [task, ...texts].map((t) => words(t));
    const df = new Map<string, number>();
    for (const d of docs) for (const w of new Set(d)) df.set(w, (df.get(w) ?? 0) + 1);
    const idf = (w: string): number => Math.log(1 + docs.length / (df.get(w) ?? 1));
    const vec = (d: string[]): Map<string, number> => {
      const tf = new Map<string, number>();
      for (const w of d) tf.set(w, (tf.get(w) ?? 0) + 1);
      const v = new Map<string, number>();
      for (const [w, n] of tf) v.set(w, n * idf(w));
      return v;
    };
    const norm = (v: Map<string, number>): number => Math.sqrt([...v.values()].reduce((a, x) => a + x * x, 0));
    const t = vec(docs[0]!);
    const tn = norm(t);
    return docs.slice(1).map((d) => {
      const v = vec(d);
      const vn = norm(v);
      if (!tn || !vn) return 0;
      let dot = 0;
      for (const [w, x] of t) dot += x * (v.get(w) ?? 0);
      return clamp01((dot / (tn * vn)) * COSINE_STRETCH);
    });
  }
}

/** How many of the Task's words name something in the files the Duck changed, 0..1 (two shared words is full overlap). */
export function fileOverlap(task: string, touched: string[]): { overlap: number; file?: string } {
  const want = new Set(words(task));
  if (want.size === 0 || touched.length === 0) return { overlap: 0 };
  const shared = new Set<string>();
  let best: { file: string; n: number } | undefined;
  for (const file of touched) {
    const hit = words(file).filter((w) => want.has(w));
    for (const w of hit) shared.add(w);
    if (hit.length && (!best || hit.length > best.n)) best = { file, n: hit.length };
  }
  return { overlap: clamp01(shared.size / 2), ...(best ? { file: best.file } : {}) };
}

/** 0 (large) .. 1 (tiny): from the Task's words. */
export function smallness(text: string): number {
  return clamp01((60 - wordCount(text)) / 60);
}

const RISKY_WORDS = ["migrate", "migration", "refactor", "delete", "remove all", "rewrite", "overhaul", "drop table"];
const FILE_PATH =
  /(?:^|[\s(,])[\w./-]+\.(?:ts|tsx|js|jsx|mjs|swift|py|go|rs|java|kt|css|html|json|md|sql|yml|yaml)\b/gi;

/**
 * 21.14: should this Task start plan-first? A small, deterministic score, no model: three or more files named (2), a risky
 * word such as migrate, refactor, delete or rewrite (2), the word "all" (1), the Main branch named in the words (1), the
 * Task landing on Main (1). Two points make it plan-first; one weak sign alone does not.
 */
export function planFirstFor(text: string, ctx: { onMain?: boolean }): { first: boolean; reason: string } {
  const lower = text.toLowerCase();
  const reasons: string[] = [];
  let score = 0;
  const files = new Set((text.match(FILE_PATH) ?? []).map((f) => f.trim().replace(/^[(,]/, "").toLowerCase()));
  if (files.size >= 3) {
    score += 2;
    reasons.push(`it names ${files.size} files`);
  }
  const risky = RISKY_WORDS.find((w) => new RegExp(`\\b${w}`).test(lower));
  if (risky) {
    score += 2;
    reasons.push(`it says "${risky}"`);
  }
  if (/\ball\b/.test(lower)) {
    score += 1;
    reasons.push('it says "all"');
  }
  if (/\b(main|master|production)\b/.test(lower)) {
    score += 1;
    reasons.push("it names Main");
  }
  if (ctx.onMain) {
    score += 1;
    reasons.push("it works on Main");
  }
  return score >= 2 ? { first: true, reason: reasons.join(", ") } : { first: false, reason: "" };
}

function basename(p: string): string {
  return p.split("/").pop() || p;
}

export interface DeciderOptions {
  similarity?: SimilarityPort;
  /** Asked only when the score is unsure; absent = never asked (unsure hatches). */
  model?: DeciderModelPort | null;
  /** Called when the model fails, with why (the decision is then a new Duck). */
  onModelError?: (error: unknown) => void;
}

export class Decider {
  private readonly similarity: SimilarityPort;
  private readonly model: DeciderModelPort | null;

  constructor(private readonly o: DeciderOptions = {}) {
    this.similarity = o.similarity ?? new LocalSimilarity();
    this.model = o.model ?? null;
  }

  /** Every Duck's fit for the task, best first (ties by id so the order is stable). */
  async rank(taskText: string, ducks: DeciderDuck[], ctx: DeciderContext = {}): Promise<ScoredDuck[]> {
    const W = DECIDER_WEIGHTS;
    // The Task text and the discussion it carries are scored apart and the better one counts (the discussion a little
    // less), so unrelated chatter cannot dilute a clear Task and a vague one ("do what we said") still routes on it.
    // Named paths are read from both; its size is judged from its own words.
    const discussion = (ctx.discussion ?? "").trim();
    const task = discussion ? `${taskText}\n${discussion}` : taskText;
    const taskPaths = likelyPaths(task, ctx.files ?? []);
    // One call for all of the Ducks' texts: an embedding adapter pays its start-up once.
    const flat = ducks.flatMap((d) =>
      [...(d.goal?.trim() ? [d.goal.trim()] : []), ...d.tasks].map((t) => ({ duck: d.id, text: t })),
    );
    const texts = flat.map((f) => f.text);
    const simsTask = flat.length ? await this.similarity.similarities(taskText, texts) : [];
    const simsDiscussion = flat.length && discussion ? await this.similarity.similarities(discussion, texts) : [];
    const sims = flat.map((_, i) =>
      Math.max(clamp01(simsTask[i] ?? 0), DISCUSSION_DISCOUNT * clamp01(simsDiscussion[i] ?? 0)),
    );
    const best = new Map<string, { sim: number; text: string }>();
    flat.forEach((f, i) => {
      const sim = clamp01(sims[i] ?? 0);
      const cur = best.get(f.duck);
      if (!cur || sim > cur.sim) best.set(f.duck, { sim, text: f.text });
    });
    const small = smallness(taskText);
    const out: ScoredDuck[] = ducks.map((d) => {
      const similarity = best.get(d.id)?.sim ?? 0;
      const fromTask = fileOverlap(taskText, d.touched);
      const { overlap, file } = fromTask.overlap > 0 || !discussion ? fromTask : fileOverlap(discussion, d.touched);
      const path = pathOverlapOf(taskPaths, d.paths ?? []);
      let fit = clamp01(similarity + (1 - similarity) * W.overlapShare * overlap);
      fit = clamp01(fit + (1 - fit) * W.pathShare * path.overlap);
      let contextPenalty = 0;
      if (d.contextPercent !== null) {
        const f = clamp01(d.contextPercent / 100);
        const over = Math.max(0, f - 0.5) / 0.5;
        contextPenalty = W.contextBelowHalf * (Math.min(f, 0.5) / 0.5) + W.contextMax * over * over;
        // A small Task that is closely related is spared most of it; a large one pays more.
        contextPenalty *= 1 - W.smallRelatedRelief * small * fit;
        contextPenalty *= 1 + W.largeTaskExtra * (1 - small) * over;
      }
      const busyPenalty = d.busy ? W.busy : 0;
      const score = fit - contextPenalty - busyPenalty;
      return {
        duckId: d.id,
        name: d.name,
        score,
        similarity,
        overlap,
        pathOverlap: path.overlap,
        contextPenalty,
        busyPenalty,
        reason:
          path.overlap > 0 && path.path
            ? `works in ${path.path}`
            : reasonFor(task, best.get(d.id)?.text, similarity, overlap, file),
      };
    });
    return out.sort((a, b) => b.score - a.score || a.duckId.localeCompare(b.duckId));
  }

  /**
   * The role a new Duck starts with, when its answer names one of the Pond's roles (case-insensitive); anything else, a
   * missing model or a failed call is no role. Never throws: a start never fails over a role.
   */
  async pickRole(task: string, roles: DeciderRole[]): Promise<string | null> {
    if (!roles.length || !this.model?.chooseRole || !task.trim()) return null;
    try {
      return matchRole(await this.model.chooseRole({ task, roles }), roles);
    } catch (error) {
      this.o.onModelError?.(error);
      return null;
    }
  }

  async decide(
    task: string,
    ducks: DeciderDuck[],
    opts: { useModel?: boolean } & DeciderContext = {},
  ): Promise<DeciderResult> {
    const W = DECIDER_WEIGHTS;
    if (words(task).length === 0 && !task.trim()) {
      return { kind: "wait", reason: "the task has no words yet", ranked: [] };
    }
    const ranked = await this.rank(task, ducks, { discussion: opts.discussion ?? "", files: opts.files ?? [] });
    const top = ranked[0];
    if (!top) return { kind: "hatch", reason: "no Duck here yet", ranked };
    if (top.score >= W.give) return { kind: "duck", duckId: top.duckId, reason: top.reason, ranked };
    if (top.score < W.hatch) return { kind: "hatch", reason: "nothing here is related", ranked };
    // Unsure: the nearest few go to the model, which may still say it is not sure.
    if (!this.model || opts.useModel === false)
      return { kind: "hatch", reason: "not sure who fits, so a fresh Duck", ranked };
    const near = ranked.filter((r) => r.score >= W.hatch).slice(0, 3);
    const byId = new Map(ducks.map((d) => [d.id, d]));
    let choice: ModelChoice | null = null;
    try {
      choice = await this.model.choose({
        task,
        ducks: near.map((r) => ({
          duckId: r.duckId,
          name: r.name,
          summary: summaryOf(byId.get(r.duckId)),
        })),
      });
    } catch (error) {
      this.o.onModelError?.(error);
    }
    if (choice?.kind === "duck") {
      const hit = near.find((r) => r.duckId === choice.duckId);
      if (hit) return { kind: "duck", duckId: hit.duckId, reason: hit.reason, ranked };
    }
    if (choice?.kind === "wait") return { kind: "wait", reason: "better to wait a moment", ranked };
    return { kind: "hatch", reason: "not sure who fits, so a fresh Duck", ranked };
  }
}

function reasonFor(task: string, text: string | undefined, similarity: number, overlap: number, file?: string): string {
  if (file && overlap > 0 && overlap * 0.6 >= similarity) return `knows ${basename(file)}`;
  if (text && similarity > 0) {
    const want = new Set(words(task));
    const shared = [...new Set(words(text).filter((w) => want.has(w)))].slice(0, 3);
    if (shared.length) return `related to ${shared.join(" ")} work`;
  }
  return file ? `knows ${basename(file)}` : "related work";
}

function summaryOf(d: DeciderDuck | undefined): string {
  if (!d) return "";
  const tasks = d.tasks
    .slice(0, 3)
    .map((t) => t.replace(/\s+/g, " ").trim().slice(0, 120))
    .join("; ");
  const files = [...new Set(d.touched.map(basename))].slice(0, 6).join(", ");
  const doing = d.goal?.trim() ? `Doing: ${d.goal.trim().slice(0, 160)}` : "";
  const paths = (d.paths ?? []).slice(0, 6).join(", ");
  return [doing, paths && `Works in: ${paths}`, tasks && `Did: ${tasks}`, files && `Files: ${files}`]
    .filter(Boolean)
    .join(". ");
}

// ---- the Haiku adapter ----

export const DECIDER_SYSTEM =
  'You route one new task to one of a few AI agents ("ducks") or to a fresh one. Prefer the duck whose past work and files clearly relate to the task. If none clearly fits, or you are unsure, answer hatch. Reply with only JSON: {"choice":"1"} (a duck\'s number), {"choice":"hatch"}, or {"choice":"wait"}.';

const MODEL_TIMEOUT_MS = 8000;

/** The one prompt every model adapter sends (Haiku and the on-device model read the same words). */
export function deciderPrompt(input: DeciderModelInput): string {
  const ducks = input.ducks.map((d, i) => `${i + 1}. ${d.name}${d.summary ? ` - ${d.summary}` : ""}`).join("\n");
  return `Task:\n${input.task.slice(0, 600)}\n\nDucks:\n${ducks}\n\nJSON:`;
}

export const ROLE_SYSTEM =
  'You pick the role for one new task, from a short list, or none. Choose a role only when its description clearly fits the task; if unsure, answer none. Reply with only JSON: {"role":"<exact role name>"} or {"role":"none"}.';

/** The one prompt every adapter sends to pick a role. */
export function rolePrompt(input: RoleModelInput): string {
  const roles = input.roles.map((r) => `- ${r.name}${r.description ? `: ${r.description}` : ""}`).join("\n");
  return `Task:\n${input.task.slice(0, 600)}\n\nRoles:\n${roles}\n\nJSON:`;
}

/** The existing role a model's answer names (the JSON `role`, or the bare name); null for none, an unknown name or junk. */
export function matchRole(raw: string | null, roles: DeciderRole[]): string | null {
  if (!raw) return null;
  let name = raw.trim();
  const m = name.match(/\{[^{}]*\}/);
  if (m) {
    try {
      const v = (JSON.parse(m[0]) as { role?: unknown } | null)?.role;
      name = typeof v === "string" ? v.trim() : "";
    } catch {
      return null;
    }
  }
  const want = name.toLowerCase();
  return roles.find((r) => r.name.toLowerCase() === want)?.name ?? null;
}

/** The model port over a small-model call (Haiku, the same transport the task check and titles use). */
export function haikuDecider(call: () => TitleModelCall, timeoutMs = MODEL_TIMEOUT_MS): DeciderModelPort {
  return {
    async chooseRole(input) {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), timeoutMs);
      try {
        const timedOut = new Promise<never>((_, reject) =>
          abort.signal.addEventListener("abort", () => reject(new Error("decider timed out")), { once: true }),
        );
        return await Promise.race([
          call()({ prompt: rolePrompt(input), system: ROLE_SYSTEM, signal: abort.signal }),
          timedOut,
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    async choose(input) {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), timeoutMs);
      try {
        const timedOut = new Promise<never>((_, reject) =>
          abort.signal.addEventListener("abort", () => reject(new Error("decider timed out")), { once: true }),
        );
        const raw = await Promise.race([
          call()({
            prompt: deciderPrompt(input),
            system: DECIDER_SYSTEM,
            signal: abort.signal,
          }),
          timedOut,
        ]);
        return parseModelChoice(raw, input);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** The model's answer as a choice; null for anything that is not strictly one of the offered answers. */
export function parseModelChoice(raw: string, input: DeciderModelInput): ModelChoice | null {
  const m = raw.match(/\{[^{}]*\}/);
  if (!m) return null;
  let o: unknown;
  try {
    o = JSON.parse(m[0]);
  } catch {
    return null;
  }
  const c = (o as { choice?: unknown } | null)?.choice;
  if (c === "hatch") return { kind: "hatch" };
  if (c === "wait") return { kind: "wait" };
  const n = typeof c === "number" ? c : typeof c === "string" && /^\d+$/.test(c) ? Number(c) : NaN;
  const duck = Number.isInteger(n) ? input.ducks[n - 1] : undefined;
  return duck ? { kind: "duck", duckId: duck.duckId } : null;
}
