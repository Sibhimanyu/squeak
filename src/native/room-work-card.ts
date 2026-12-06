// The work card (Room v3): one plain-words summary of a Task and its Duck's work, built by the daemon so the Mac, the web
// and the phone only draw it. Pure: no store, no clock, no I/O. `RoomTasks.item()` gathers the facts and attaches the
// result as the optional `card` of a `RoomTaskItem` (additive: readers that do not know it ignore it).
//
// Ambient progress (a step added or updated) changes `currentStep`, `stepCount`, `files` and `version` only. It never
// writes a Room post; `RoomTasks` re-emits the `task` event (at most about once a second per Task).

import { looksWeak } from "./auto-title.js";
import type { WorkArtifact } from "./room-shelf.js";
import type { RoomTask } from "./room-task-types.js";
import type { StepFacts } from "./room-turns.js";

export type { StepFacts };

export type { WorkArtifact };

export type WorkCardStatus = "working" | "waiting" | "asking" | "done" | "failed";

/** What a person decided on a card, stamped by the daemon ("Asha chose Wait for #214 · 9:33"; the Mac words it). */
export interface WorkDecision {
  kind: "answer" | "allow" | "deny" | "ship" | "changes" | "retry";
  choice: string;
  by: { id: string; name: string };
  at: number;
}

/**
 * The card's moment. On a split parent's card `taskId` names the sub-Task the moment belongs to: the card's actions
 * (answer, allow, deny, ship, changes, retry) go to that Task. Absent on any other card (the action goes to the card's own Task).
 */
export type WorkMoment =
  | {
      kind: "question";
      taskId?: string;
      requestId: string;
      text: string;
      options: string[];
      freeText: boolean;
      answered?: WorkDecision;
    }
  | { kind: "approval"; taskId?: string; requestId: string; text: string; command?: string; answered?: WorkDecision }
  | {
      kind: "result";
      taskId?: string;
      pr?: { number: number; url: string; state: "open" | "merged" | "closed" };
      diffstat?: { files: number; added: number; removed: number };
      tests?: { passed: number; failed: number; label: string };
      release?: { version: string; url: string };
      summary?: string;
      shipped?: WorkDecision;
      /** Canvases, screenshots and design files the Task's Duck showed (newest first); absent with none. */
      artifacts?: WorkArtifact[];
    }
  | { kind: "failure"; taskId?: string; title: string; detail: string; log?: string; retryFrom?: string };

export interface WorkCard {
  /** The Task's id, stable forever. */
  id: string;
  /** The Room post it grew from: the card replaces that post's row. */
  postId: string;
  title: string;
  askedBy: { kind: "person" | "duck"; id: string; name: string };
  duck: { duckId: string; name: string; sessionId: string };
  status: WorkCardStatus;
  /** Tool steps across the Task's turns (steps, not text blocks). */
  stepCount: number;
  /** One plain label of the newest running step ("Running swift test"); absent when settled or asking. */
  currentStep?: string;
  /** The file name the step named (the timeline keeps names, not paths), first-touched order, at most `CARD_FILES_MAX`. */
  files: { path: string; edited: boolean; added?: number; removed?: number }[];
  startedAt: number;
  endedAt?: number;
  moment?: WorkMoment;
  /** Stamps, oldest first. */
  decisions: WorkDecision[];
  /** The settled fold line: "PR #214 merged", "Released 0.2.55", "Failed: Publishing the appcast", "Done". */
  outcome?: string;
  /**
   * Phase B1: what a settled card says as a chat message: the first sentence of the result or summary, plain text, at most
   * `OUTCOME_TEXT_MAX` characters. Absent while the card is open and when the Task left no words (the Mac then draws the
   * title). Additive: older clients ignore it.
   */
  outcomeText?: string;
  /** Phase B1: how long the Task took (ms), only when it ended and the time is known and above zero. Additive. */
  durationMs?: number;
  /** Bumps on every card change (for "while you were away"). */
  version: number;
  /**
   * THE definition of settled, decided here and only drawn by the surfaces (`isSettledCard`): an outcome and nothing
   * left to decide. A settled card folds into one line; a card with an open question, a failure to retry or an unmerged
   * pull request never does. Additive: an older daemon omits it and a client falls back to the same rule.
   */
  settled: boolean;
  /** Spec 30: a split Task's card lists its sub-Tasks (creation order), one compact line each. Additive; absent on any other card. */
  children?: WorkCardChild[];
}

/** One sub-Task line on a split parent's card. `duck` is absent until a Duck holds the sub-Task. */
export interface WorkCardChild {
  taskId: string;
  title: string;
  duck?: { duckId: string; name: string; sessionId: string };
  status: WorkCardStatus;
  currentStep?: string;
  outcome?: string;
  stepCount: number;
}

export const CARD_FILES_MAX = 8;
export const OUTCOME_TEXT_MAX = 240;

/** Markdown and decoration out, so the outcome reads as plain words. */
function plainWords(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|[-*+>]|\d+[.)])\s+/gm, "")
    .replace(/(\*\*|__|\*|`|~~)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The first sentence of a result or summary, plain, capped; undefined when there is none. */
export function outcomeSentence(text: string | null | undefined): string | undefined {
  const flat = plainWords(text ?? "");
  if (!flat) return undefined;
  const first = flat.match(/^(.+?[.!?])(?:\s|$)/)?.[1] ?? flat;
  return first.length > OUTCOME_TEXT_MAX ? `${first.slice(0, OUTCOME_TEXT_MAX - 1).trimEnd()}…` : first;
}

/** The asker as the card says it: a Duck that asked itself (a migrated card) names no one, so no surface words "X asked X". */
function normalizeAsker(askedBy: WorkCard["askedBy"], duck: WorkCard["duck"]): WorkCard["askedBy"] {
  const same =
    (!!askedBy.id && askedBy.id === duck.duckId) ||
    (!!askedBy.name.trim() && askedBy.name.trim().toLowerCase() === duck.name.trim().toLowerCase());
  return same ? { kind: "duck", id: askedBy.id, name: "" } : askedBy;
}
const STEP_MAX = 80;

export interface OpenRequestFact {
  kind: "question" | "approval";
  requestId: string;
  text: string;
  options?: string[];
  command?: string;
}

export interface WorkCardInput {
  task: RoomTask;
  askedBy: WorkCard["askedBy"];
  duck: WorkCard["duck"];
  steps: StepFacts;
  /** The Duck's open question or approval, if it waits on one. */
  request?: OpenRequestFact | null;
  pr?: { number: number; url: string; state: "open" | "merged" | "closed" } | null;
  diffstat?: { files: number; added: number; removed: number };
  tests?: { passed: number; failed: number; label: string };
  release?: { version: string; url: string } | null;
  /** The files the Task's Duck showed, for a result moment (`RoomTasks` reads them; pure here). */
  artifacts?: WorkArtifact[];
  /** The latest error text of the Duck's chat, for a failure moment. */
  errorText?: string | null;
  /** The Duck's chat title now (it can be named after the card was made). */
  sessionTitle?: string | null;
  /** The card is for work started outside the Room: its Task title came from a prompt, not a request. */
  outside?: boolean;
  version: number;
}

/** A prompt or title that only answers a question ("A", "yes", "the second one"): one or two short words. Never a name for work. */
export function looksLikeAnswer(text: string | null | undefined): boolean {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return true;
  const words = t.split(" ").length;
  return words === 1 ? t.length <= 20 : words === 2 && t.length <= 12;
}

/**
 * The title a card shows. Outside work prefers the chat's title (when it is neither a placeholder, nor a copy of the
 * prompt, nor an answer), then the Task's own title; a Room request keeps its title when meaningful. A title that is
 * only an answer yields to the chat's title; with nothing better the stored title stands.
 */
export function cardTitle(i: {
  title: string;
  text: string;
  sessionTitle?: string | null | undefined;
  outside?: boolean | undefined;
}): string {
  const session = (i.sessionTitle ?? "").trim();
  const good = (t: string): boolean => !!t && !looksWeak(t, i.text) && !looksLikeAnswer(t);
  if (i.outside) {
    if (good(session)) return session;
    if (good(i.title)) return i.title;
    return session && !looksLikeAnswer(session) && !looksWeak(session, null) ? session : i.title;
  }
  if (!looksLikeAnswer(i.title)) return i.title;
  return good(session) ? session : i.title;
}

/** "Run swift test" becomes "Running swift test"; a label this does not know is kept (a plain description already). */
export function plainStep(label: string): string {
  const flat = label.replace(/\s+/g, " ").trim();
  const rules: Array<[RegExp, string]> = [
    [/^Run a command$/, "Running a command"],
    [/^Run (.+)$/, "Running $1"],
    [/^Edit (.+)$/, "Editing $1"],
    [/^Write (.+)$/, "Writing $1"],
    [/^Read (.+)$/, "Reading $1"],
    [/^Search the web for (.+)$/, "Searching the web for $1"],
    [/^Search for (.+)$/, "Searching for $1"],
    [/^Find (.+)$/, "Finding $1"],
    [/^Fetch (.+)$/, "Fetching $1"],
    [/^Start (.+)$/, "Starting $1"],
    [/^Update the plan$/, "Updating the plan"],
    [/^Use (.+)$/, "Using $1"],
  ];
  let out = flat;
  for (const [re, to] of rules) {
    if (re.test(flat)) {
      out = flat.replace(re, to);
      break;
    }
  }
  return out.length > STEP_MAX ? `${out.slice(0, STEP_MAX - 1).trimEnd()}…` : out;
}

/** The Task's state as the card says it. */
export function cardStatus(task: RoomTask, hasRequest: boolean): WorkCardStatus {
  if (task.state === "dropped") return "failed";
  // A person said no to what the Duck asked to run: the card is failed (with Retry) until a retry or changes clears it.
  if (task.denied) return "failed";
  if (task.state === "done") return "done";
  if (hasRequest) return "asking";
  if (task.needsYou || task.state === "blocked") return "failed";
  if (task.state === "waiting" || task.stopped || task.paused) return "waiting";
  return "working";
}

/** Does an open moment still need a person (or can it still be acted on)? Such a card never folds. */
function hasOpenMoment(c: Pick<WorkCard, "moment" | "status">): boolean {
  const m = c.moment;
  if (!m) return c.status === "asking";
  switch (m.kind) {
    case "question":
    case "approval":
      return !m.answered;
    case "failure":
      return true;
    case "result":
      return m.pr?.state === "open" && !m.shipped;
  }
}

/** The one rule of "settled": an outcome and nothing left to decide. Every surface reads `card.settled`, none re-derives it. */
export function isSettledCard(c: Pick<WorkCard, "moment" | "status" | "outcome">): boolean {
  return !!c.outcome && !hasOpenMoment(c);
}

const withSettled = (c: Omit<WorkCard, "settled">): WorkCard => ({ ...c, settled: isSettledCard(c) });

const failureTitle = (task: RoomTask, errorText: string | null | undefined): string => {
  if (task.state === "dropped") return "Dropped";
  if (task.denied) return task.denied.title;
  const why = task.needsYou?.reason.trim();
  if (why) return why;
  if (errorText?.trim()) return errorText.trim().split("\n")[0]!.slice(0, 120);
  return "Stopped before it finished";
};

export function buildWorkCard(i: WorkCardInput): WorkCard {
  const { task } = i;
  const status = cardStatus(task, !!i.request);
  const ended = status === "done" || status === "failed";
  const decisions = [...(task.decisions ?? [])].sort((a, b) => a.at - b.at);
  const files = i.steps.files.slice(0, CARD_FILES_MAX).map((f) => ({
    path: f.path,
    edited: f.edited,
    // Counts git gave; absent when it gave none (never a guessed 0).
    ...(f.added !== undefined && f.removed !== undefined ? { added: f.added, removed: f.removed } : {}),
  }));
  let moment: WorkMoment | undefined;
  let outcome: string | undefined;
  let outcomeText: string | undefined;
  if (status === "asking" && i.request) {
    const r = i.request;
    moment =
      r.kind === "question"
        ? { kind: "question", requestId: r.requestId, text: r.text, options: r.options ?? [], freeText: true }
        : {
            kind: "approval",
            requestId: r.requestId,
            text: r.text,
            ...(r.command ? { command: r.command } : {}),
          };
  } else if (status === "done") {
    const shipped = [...decisions].reverse().find((d) => d.kind === "ship");
    // The merge just happened and the git cache has not caught up: the decision names the PR it merged.
    const mergedNumber = Number(shipped?.choice.match(/#(\d+)/)?.[1]);
    const pr =
      i.pr && shipped && i.pr.state === "open" && i.pr.number === mergedNumber
        ? { ...i.pr, state: "merged" as const }
        : i.pr;
    const summary = (task.summary ?? task.result)?.trim();
    moment = {
      kind: "result",
      ...(pr ? { pr } : {}),
      ...(i.diffstat ? { diffstat: i.diffstat } : {}),
      ...(i.tests ? { tests: i.tests } : {}),
      ...(i.release ? { release: i.release } : {}),
      ...(summary ? { summary } : {}),
      ...(shipped ? { shipped } : {}),
      ...(i.artifacts?.length ? { artifacts: i.artifacts } : {}),
    };
    outcomeText = outcomeSentence(summary);
    outcome = i.release ? `Released ${i.release.version}` : pr?.state === "merged" ? `PR #${pr.number} merged` : "Done";
  } else if (status === "failed") {
    const title = failureTitle(task, i.errorText);
    const retryFrom = task.denied?.retryFrom ?? i.steps.failedStep;
    moment = {
      kind: "failure",
      title,
      detail: task.denied ? `${task.denied.by} said no.` : (i.errorText ?? "").trim().slice(0, 600),
      ...(retryFrom ? { retryFrom } : {}),
    };
    outcome = task.state === "dropped" ? "Dropped" : `Failed: ${title}`;
  } else if (task.asked) {
    // Decided and the Duck is on again: the last moment stays, answered ("Asha chose Wait for #214").
    const a = task.asked;
    moment =
      a.kind === "question"
        ? {
            kind: "question",
            requestId: a.requestId,
            text: a.text,
            options: a.options ?? [],
            freeText: true,
            answered: a.answered,
          }
        : {
            kind: "approval",
            requestId: a.requestId,
            text: a.text,
            ...(a.command ? { command: a.command } : {}),
            answered: a.answered,
          };
  }
  const running = status === "working" && i.steps.running ? plainStep(i.steps.running) : undefined;
  const startedAt = i.steps.startedAt ?? task.createdAt;
  const durationMs = ended && task.updatedAt - startedAt > 0 ? task.updatedAt - startedAt : undefined;
  return withSettled({
    id: task.id,
    postId: task.messageId,
    title: cardTitle({ title: task.title, text: task.text, sessionTitle: i.sessionTitle, outside: i.outside }),
    askedBy: normalizeAsker(i.askedBy, i.duck),
    duck: i.duck,
    status,
    stepCount: i.steps.stepCount,
    ...(running ? { currentStep: running } : {}),
    files,
    startedAt,
    ...(ended ? { endedAt: task.updatedAt } : {}),
    ...(durationMs ? { durationMs } : {}),
    ...(moment ? { moment } : {}),
    decisions,
    ...(outcome ? { outcome } : {}),
    ...(outcomeText ? { outcomeText } : {}),
    version: i.version,
  });
}

/** The PR or release a Task's milestones name, for a Task whose PR is no longer in the git cache (`url` is "" then). */
export function factsFromMilestones(milestones: readonly string[]): {
  pr?: { number: number; url: string; state: "merged" };
  release?: { version: string; url: string };
} {
  let pr: { number: number; url: string; state: "merged" } | undefined;
  let release: { version: string; url: string } | undefined;
  for (const m of milestones) {
    const p = m.match(/^Pull request #(\d+) is merged$/);
    if (p) pr = { number: Number(p[1]), url: "", state: "merged" };
    const r = m.match(/^Version (\S+) is released$/);
    if (r) release = { version: r[1]!, url: "" };
  }
  return { ...(pr ? { pr } : {}), ...(release ? { release } : {}) };
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

type ResultMoment = Extract<WorkMoment, { kind: "result" }>;

/**
 * Spec 30: the one work card of a split Task, from its sub-Tasks' own cards (each built with `buildWorkCard`; the parent has
 * no Duck of its own). Status: asking if any sub-Task asks, else working if any works, else waiting if any has not started,
 * else failed if any failed, else done. The moment is the first asking sub-Task's, else (settled) the first failure's, else
 * the one PR's result; each carries its sub-Task's `taskId` so the card's actions reach that Task.
 */
export function buildSplitCard(i: {
  task: RoomTask;
  askedBy: WorkCard["askedBy"];
  children: Array<{ task: RoomTask; card: WorkCard | undefined }>;
  version: number;
}): WorkCard {
  const kids = i.children.map(({ task, card }) => ({
    task,
    card,
    status: card?.status ?? (task.state === "dropped" ? ("failed" as const) : ("waiting" as const)),
  }));
  const has = (s: WorkCardStatus): boolean => kids.some((k) => k.status === s);
  const status: WorkCardStatus = has("asking")
    ? "asking"
    : has("working")
      ? "working"
      : has("waiting")
        ? "waiting"
        : has("failed")
          ? "failed"
          : "done";
  const ended = status === "done" || status === "failed";
  const lines: WorkCardChild[] = kids.map(({ task, card, status: st }) => ({
    taskId: task.id,
    title: task.title,
    ...(card?.duck.sessionId ? { duck: card.duck } : {}),
    status: st,
    ...(card?.currentStep ? { currentStep: card.currentStep } : {}),
    ...(card?.outcome ? { outcome: card.outcome } : {}),
    stepCount: card?.stepCount ?? 0,
  }));
  const files = new Map<string, { edited: boolean; added?: number; removed?: number }>();
  for (const k of kids)
    for (const f of k.card?.files ?? []) {
      const was = files.get(f.path);
      files.set(f.path, {
        edited: (was?.edited ?? false) || f.edited,
        ...(f.added !== undefined && f.removed !== undefined ? { added: f.added, removed: f.removed } : {}),
      });
    }
  const cards = kids.flatMap((k) => (k.card ? [k.card] : []));
  const first = (s: WorkCardStatus) => kids.find((k) => k.status === s);
  let moment: WorkMoment | undefined;
  let outcome: string | undefined;
  const asking = first("asking");
  if (asking?.card?.moment) moment = { ...asking.card.moment, taskId: asking.task.id };
  else if (ended) {
    const withPr = cards.filter((c) => c.moment?.kind === "result" && c.moment.pr);
    const prs = new Set(withPr.map((c) => (c.moment as ResultMoment).pr!.number));
    const releases = cards.flatMap((c) => (c.moment?.kind === "result" && c.moment.release ? [c.moment.release] : []));
    const done = kids.filter((k) => k.status === "done").length;
    const failed = kids.length - done;
    if (failed === 0) {
      const only = prs.size === 1 ? withPr[0] : undefined;
      const pr = only ? (only.moment as ResultMoment).pr : undefined;
      const release = releases.length === 1 ? releases[0] : undefined;
      moment = {
        kind: "result",
        ...(only ? { taskId: only.id } : {}),
        ...(pr ? { pr } : {}),
        ...(release ? { release } : {}),
      };
      outcome = [
        `${plural(done, "part")} done`,
        ...(pr?.state === "merged" ? [`PR #${pr.number} merged`] : []),
        ...(release ? [`Released ${release.version}`] : []),
      ].join(" · ");
    } else {
      const bad = first("failed");
      if (bad?.card?.moment?.kind === "failure") moment = { ...bad.card.moment, taskId: bad.task.id };
      outcome = done > 0 ? `${done} done, ${failed} failed` : `${failed} failed`;
    }
  }
  const running =
    status === "working" ? cards.find((c) => c.status === "working" && c.currentStep)?.currentStep : undefined;
  const lead = cards.find((c) => c.status === status) ?? cards[0];
  const endedAt = ended ? Math.max(i.task.updatedAt, ...cards.map((c) => c.endedAt ?? 0)) : undefined;
  return withSettled({
    id: i.task.id,
    postId: i.task.messageId,
    title: i.task.title,
    askedBy: lead ? normalizeAsker(i.askedBy, lead.duck) : i.askedBy,
    duck: lead?.duck ?? { duckId: "", name: "", sessionId: "" },
    status,
    stepCount: lines.reduce((n, l) => n + l.stepCount, 0),
    ...(running ? { currentStep: running } : {}),
    files: [...files].slice(0, CARD_FILES_MAX).map(([path, f]) => ({ path, ...f })),
    startedAt: Math.min(i.task.createdAt, ...cards.map((c) => c.startedAt)),
    ...(endedAt ? { endedAt } : {}),
    ...(moment ? { moment } : {}),
    decisions: cards.flatMap((c) => c.decisions).sort((a, b) => a.at - b.at),
    ...(outcome ? { outcome } : {}),
    version: i.version,
    children: lines,
  });
}
