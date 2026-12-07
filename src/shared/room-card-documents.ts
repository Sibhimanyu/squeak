// What a Member reads of a work card, the Shelf and the refusals of their decisions (Room v3, "Member Room parity").
// The Owner's Mac writes all three into the Owner-only `rtasks` kind (the card and the refusals on a Task document, the
// Shelf as the one document `_shelf`), so no new relay kind exists. Node-free; must not import node:*, src/native or
// src/flotilla. The types are the daemon's `WorkCard`/`ShelfItem` written structurally (a `WorkCard` is assignable to
// `WorkCardDoc`), because src/shared never imports src/native.
//
// Every reader is lenient: a wrong card, Shelf or refusal drops itself, never the document that carries it. Every reader's
// output is its own fixed point (reading what it wrote gives the same bytes), which the publish compare depends on.

export type WorkDecisionKind = "answer" | "allow" | "deny" | "ship" | "changes" | "retry";
export interface WorkDecisionDoc {
  kind: WorkDecisionKind;
  choice: string;
  by: { id: string; name: string };
  at: number;
}

/** A file a Task's Duck showed. `openPath` is a path on the Owner's Mac: never on a Member's page. */
export interface WorkArtifactDoc {
  id: string;
  kind: "canvas" | "screenshot" | "design";
  title: string;
  thumb?: string;
  openPath?: string;
}

export type WorkCardStatusDoc = "working" | "waiting" | "asking" | "done" | "failed";

export type WorkMomentDoc =
  | {
      kind: "question";
      taskId?: string;
      requestId: string;
      text: string;
      options: string[];
      freeText: boolean;
      answered?: WorkDecisionDoc;
    }
  | { kind: "approval"; taskId?: string; requestId: string; text: string; command?: string; answered?: WorkDecisionDoc }
  | {
      kind: "result";
      taskId?: string;
      pr?: { number: number; url: string; state: "open" | "merged" | "closed" };
      diffstat?: { files: number; added: number; removed: number };
      tests?: { passed: number; failed: number; label: string };
      release?: { version: string; url: string };
      summary?: string;
      shipped?: WorkDecisionDoc;
      artifacts?: WorkArtifactDoc[];
    }
  | { kind: "failure"; taskId?: string; title: string; detail: string; log?: string; retryFrom?: string };

/** The step the Duck is on, split for the card: a verb and the file path or command it names ("reading" + `lib/fees.ts`). */
export interface WorkCardNowDoc {
  verb: string;
  code?: string;
}
export interface WorkCardDucklingDoc {
  name: string;
  state: "running" | "done" | "failed";
}
/** What a Task waits for a person on: an AskUserQuestion, a tool approval, or the three-failures rule. */
export type WorkCardNeedDoc =
  | { kind: "question"; requestId: string; text: string; options: string[]; recommended?: number }
  | { kind: "approval"; requestId: string; command: string; why: string }
  | { kind: "failures"; reason: string; count: number };
/** The routing line: "New Duck" or "picked up, last worked 3d ago"; `chose` is the option a person picked on a question. */
export interface WorkCardRoutingDoc {
  duck: "new" | "existing";
  lastWorkedAt?: number;
  reason: string;
  chose?: string;
}
export interface WorkCardChipDoc {
  kind: "report" | "file" | "pr" | "steps";
  label: string;
  target: string;
}
/** What a finished Task says: one sentence, at most four bullets, chips. */
export interface WorkCardOutcomeDoc {
  sentence: string;
  bullets: string[];
  chips: WorkCardChipDoc[];
}

export interface WorkCardChildDoc {
  taskId: string;
  title: string;
  duck?: { duckId: string; name: string; sessionId: string };
  status: WorkCardStatusDoc;
  currentStep?: string;
  outcome?: string;
  stepCount: number;
}

export interface WorkCardDoc {
  id: string;
  postId: string;
  title: string;
  askedBy: { kind: "person" | "duck"; id: string; name: string };
  /** `sessionId` is the Owner's chat id: always "" on a Member's page. `id` repeats `duckId`; `colourSeed` draws the Duck's colour. */
  duck: { duckId: string; name: string; sessionId: string; id?: string; colourSeed?: string };
  status: WorkCardStatusDoc;
  stepCount: number;
  currentStep?: string;
  files: { path: string; edited: boolean; added?: number; removed?: number }[];
  startedAt: number;
  endedAt?: number;
  moment?: WorkMomentDoc;
  decisions: WorkDecisionDoc[];
  outcome?: string;
  outcomeText?: string;
  durationMs?: number;
  version: number;
  settled: boolean;
  children?: WorkCardChildDoc[];
  /** Additive (work-state L4c), all from WorkState's TaskView and absent when it has nothing to say. */
  routing?: WorkCardRoutingDoc;
  now?: WorkCardNowDoc;
  ducklings?: WorkCardDucklingDoc[];
  ducklingsDone?: number;
  ducklingsTotal?: number;
  need?: WorkCardNeedDoc;
  outcomeView?: WorkCardOutcomeDoc;
}

/** One Shelf item (what a Pond's Ducks made), as `native/room-shelf.ts` `ShelfItem`. */
export interface ShelfItemDoc {
  id: string;
  kind: "canvas" | "screenshot" | "pr" | "release";
  title: string;
  url?: string;
  thumb?: string;
  cardId: string;
  at: number;
}

/** The Shelf's one document id under `rtasks` (not a Task: a Member's task listing skips it). */
export const SHELF_DOC_ID = "_shelf";
export const SHELF_DOC_MAX = 40;

/** A Task's refusal of a Member's decision, kept on the Task (last `REFUSALS_MAX`, one per `key`). */
export interface RoomRefusal {
  key: string;
  by: { id: string; name: string };
  action: string;
  /** Plain words for the Member ("Already answered by Sibhi"). */
  reason: string;
  at: number;
}
export const REFUSALS_MAX = 20;

const rec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** A string cut to `max` (a card is the Owner's own, so a long one is shortened, never refused). */
const text = (v: unknown, max: number): string | null => (typeof v === "string" ? v.slice(0, max) : null);
const int = (v: unknown): v is number => num(v) && Number.isInteger(v) && v >= 0;

const STATUSES: readonly string[] = ["working", "waiting", "asking", "done", "failed"];
const DECISION_KINDS: readonly string[] = ["answer", "allow", "deny", "ship", "changes", "retry"];
const ARTIFACT_KINDS: readonly string[] = ["canvas", "screenshot", "design"];
const CARD_DECISIONS_MAX = 50;
const CARD_FILES_DOC_MAX = 20;
const CARD_CHILDREN_MAX = 30;
const CARD_ARTIFACTS_MAX = 20;
const CARD_OPTIONS_MAX = 12;
/** A thumbnail rides the document only when it is the picture itself or an https page; a path on the Owner's Mac never does. */
const THUMB_MAX = 60_000;
const safeThumb = (v: unknown): string | null =>
  typeof v === "string" && v.length <= THUMB_MAX && (v.startsWith("data:") || v.startsWith("https:")) ? v : null;
/** All the thumbnails of one document together stay under this (the relay box is 900 KB a document): later ones are dropped. */
export const THUMBS_DOC_MAX = 200_000;
function capThumbs<T extends { thumb?: string }>(items: T[]): T[] {
  let used = 0;
  return items.map((i) => {
    if (!i.thumb) return i;
    if (used + i.thumb.length > THUMBS_DOC_MAX) {
      const rest = { ...i };
      delete rest.thumb;
      return rest;
    }
    used += i.thumb.length;
    return i;
  });
}
const httpsOnly = (v: unknown): string | null =>
  typeof v === "string" && v.startsWith("https:") ? v.slice(0, 2000) : null;

function readWorkDecision(v: unknown): WorkDecisionDoc | null {
  if (!rec(v) || typeof v.kind !== "string" || !DECISION_KINDS.includes(v.kind) || !num(v.at)) return null;
  const choice = text(v.choice, 300);
  const by = v.by;
  if (choice === null || !rec(by)) return null;
  const id = text(by.id, 80);
  const name = text(by.name, 100);
  if (id === null || name === null) return null;
  return { kind: v.kind as WorkDecisionKind, choice, by: { id, name }, at: v.at };
}

function readArtifacts(v: unknown): WorkArtifactDoc[] {
  if (!Array.isArray(v)) return [];
  const out: WorkArtifactDoc[] = [];
  for (const a of v) {
    if (!rec(a) || typeof a.kind !== "string" || !ARTIFACT_KINDS.includes(a.kind)) continue;
    const id = text(a.id, 200);
    const title = text(a.title, 300);
    if (!id || title === null) continue;
    const thumb = safeThumb(a.thumb);
    out.push({ id, kind: a.kind as WorkArtifactDoc["kind"], title, ...(thumb ? { thumb } : {}) });
    if (out.length >= CARD_ARTIFACTS_MAX) break;
  }
  return out;
}

function readMoment(v: unknown): WorkMomentDoc | null {
  if (!rec(v)) return null;
  const taskId = text(v.taskId, 120);
  const t = taskId ? { taskId } : {};
  if (v.kind === "question" || v.kind === "approval") {
    const requestId = text(v.requestId, 120);
    const body = text(v.text, 4000);
    if (!requestId || body === null) return null;
    const answered = readWorkDecision(v.answered);
    if (v.kind === "approval") {
      const command = text(v.command, 4000);
      return {
        kind: "approval",
        ...t,
        requestId,
        text: body,
        ...(command ? { command } : {}),
        ...(answered ? { answered } : {}),
      };
    }
    const options = (Array.isArray(v.options) ? v.options : [])
      .filter((o): o is string => typeof o === "string")
      .slice(0, CARD_OPTIONS_MAX)
      .map((o) => o.slice(0, 300));
    return {
      kind: "question",
      ...t,
      requestId,
      text: body,
      options,
      freeText: v.freeText === true,
      ...(answered ? { answered } : {}),
    };
  }
  if (v.kind === "failure") {
    const title = text(v.title, 300);
    const detail = text(v.detail, 4000);
    if (title === null || detail === null) return null;
    const log = text(v.log, 4000);
    const retryFrom = text(v.retryFrom, 300);
    return {
      kind: "failure",
      ...t,
      title,
      detail,
      ...(log ? { log } : {}),
      ...(retryFrom ? { retryFrom } : {}),
    };
  }
  if (v.kind !== "result") return null;
  const pr = rec(v.pr) ? v.pr : null;
  const prUrl = pr ? text(pr.url, 2000) : null;
  const diff = rec(v.diffstat) ? v.diffstat : null;
  const tests = rec(v.tests) ? v.tests : null;
  const release = rec(v.release) ? v.release : null;
  const summary = text(v.summary, 4000);
  const shipped = readWorkDecision(v.shipped);
  const artifacts = capThumbs(readArtifacts(v.artifacts));
  return {
    kind: "result",
    ...t,
    ...(pr &&
    int(pr.number) &&
    prUrl !== null &&
    (pr.state === "open" || pr.state === "merged" || pr.state === "closed")
      ? { pr: { number: pr.number, url: prUrl, state: pr.state } }
      : {}),
    ...(diff && int(diff.files) && int(diff.added) && int(diff.removed)
      ? { diffstat: { files: diff.files, added: diff.added, removed: diff.removed } }
      : {}),
    ...(tests && int(tests.passed) && int(tests.failed) && typeof tests.label === "string"
      ? { tests: { passed: tests.passed, failed: tests.failed, label: tests.label.slice(0, 200) } }
      : {}),
    ...(release && typeof release.version === "string" && typeof release.url === "string"
      ? { release: { version: release.version.slice(0, 100), url: release.url.slice(0, 2000) } }
      : {}),
    ...(summary ? { summary } : {}),
    ...(shipped ? { shipped } : {}),
    ...(artifacts.length > 0 ? { artifacts } : {}),
  };
}

function readChildren(v: unknown): WorkCardChildDoc[] {
  if (!Array.isArray(v)) return [];
  const out: WorkCardChildDoc[] = [];
  for (const c of v) {
    if (!rec(c) || typeof c.status !== "string" || !STATUSES.includes(c.status) || !int(c.stepCount)) continue;
    const taskId = text(c.taskId, 120);
    const title = text(c.title, 300);
    if (!taskId || title === null) continue;
    const d = rec(c.duck) ? c.duck : null;
    const duckId = d ? text(d.duckId, 120) : null;
    const dname = d ? text(d.name, 100) : null;
    const step = text(c.currentStep, 200);
    const outcome = text(c.outcome, 300);
    out.push({
      taskId,
      title,
      ...(duckId !== null && dname !== null ? { duck: { duckId, name: dname, sessionId: "" } } : {}),
      status: c.status as WorkCardStatusDoc,
      ...(step ? { currentStep: step } : {}),
      ...(outcome ? { outcome } : {}),
      stepCount: c.stepCount,
    });
    if (out.length >= CARD_CHILDREN_MAX) break;
  }
  return out;
}

const BULLETS_MAX = 4;
const CHIP_KINDS: readonly string[] = ["report", "file", "pr", "steps"];

function readCardExtras(v: Record<string, unknown>): Partial<WorkCardDoc> {
  const out: Partial<WorkCardDoc> = {};
  const r = v.routing;
  if (rec(r) && (r.duck === "new" || r.duck === "existing")) {
    const reason = text(r.reason, 300);
    const chose = text(r.chose, 200);
    if (reason !== null)
      out.routing = {
        duck: r.duck,
        ...(num(r.lastWorkedAt) ? { lastWorkedAt: r.lastWorkedAt } : {}),
        reason,
        ...(chose ? { chose } : {}),
      };
  }
  const n = v.now;
  if (rec(n)) {
    const verb = text(n.verb, 200);
    const code = text(n.code, 300);
    if (verb) out.now = { verb, ...(code ? { code } : {}) };
  }
  if (Array.isArray(v.ducklings)) {
    const ducklings: WorkCardDucklingDoc[] = [];
    for (const d of v.ducklings.slice(0, 30)) {
      const name = rec(d) ? text(d.name, 100) : null;
      if (rec(d) && name !== null && (d.state === "running" || d.state === "done" || d.state === "failed"))
        ducklings.push({ name, state: d.state });
    }
    if (ducklings.length > 0) {
      out.ducklings = ducklings;
      out.ducklingsDone = ducklings.filter((d) => d.state === "done").length;
      out.ducklingsTotal = ducklings.length;
    }
  }
  const need = v.need;
  if (rec(need)) {
    if (need.kind === "question") {
      const requestId = text(need.requestId, 200);
      const q = text(need.text, 2000);
      const options = Array.isArray(need.options)
        ? need.options.filter((o): o is string => typeof o === "string").map((o) => o.slice(0, 300))
        : [];
      if (requestId !== null && q !== null)
        out.need = {
          kind: "question",
          requestId,
          text: q,
          options: options.slice(0, CARD_OPTIONS_MAX),
          ...(int(need.recommended) && need.recommended < Math.min(options.length, CARD_OPTIONS_MAX)
            ? { recommended: need.recommended }
            : {}),
        };
    } else if (need.kind === "approval") {
      const requestId = text(need.requestId, 200);
      const command = text(need.command, 2000);
      const why = text(need.why, 2000);
      if (requestId !== null && command !== null && why !== null)
        out.need = { kind: "approval", requestId, command, why };
    } else if (need.kind === "failures") {
      const reason = text(need.reason, 300);
      if (reason !== null && int(need.count)) out.need = { kind: "failures", reason, count: need.count };
    }
  }
  const o = v.outcomeView;
  if (rec(o)) {
    const sentence = text(o.sentence, 600);
    if (sentence !== null) {
      const bullets = (Array.isArray(o.bullets) ? o.bullets : [])
        .filter((b): b is string => typeof b === "string")
        .slice(0, BULLETS_MAX)
        .map((b) => b.slice(0, 300));
      const chips: WorkCardChipDoc[] = [];
      for (const c of Array.isArray(o.chips) ? o.chips.slice(0, 12) : []) {
        const label = rec(c) ? text(c.label, 200) : null;
        const target = rec(c) ? text(c.target, 500) : null;
        if (rec(c) && typeof c.kind === "string" && CHIP_KINDS.includes(c.kind) && label !== null && target !== null)
          chips.push({ kind: c.kind as WorkCardChipDoc["kind"], label, target });
      }
      out.outcomeView = { sentence, bullets, chips };
    }
  }
  return out;
}

/**
 * Reads a work card off a document. Null when it is not one (the Task document still reads). The Owner-local bits never come
 * back out of a read: a duck's `sessionId` is "" and an artifact has no `openPath`.
 */
export function readWorkCardDoc(v: unknown): WorkCardDoc | null {
  if (!rec(v) || typeof v.status !== "string" || !STATUSES.includes(v.status)) return null;
  const id = text(v.id, 120);
  const postId = text(v.postId, 120);
  const title = text(v.title, 300);
  const ab = v.askedBy;
  const duck = v.duck;
  if (!id || postId === null || title === null || !rec(ab) || !rec(duck)) return null;
  if (!int(v.stepCount) || !num(v.startedAt) || !int(v.version) || !Array.isArray(v.decisions)) return null;
  if (ab.kind !== "person" && ab.kind !== "duck") return null;
  const abId = text(ab.id, 80);
  const abName = text(ab.name, 100);
  const duckId = text(duck.duckId, 120);
  const duckName = text(duck.name, 100);
  if (abId === null || abName === null || duckId === null || duckName === null) return null;
  const files: WorkCardDoc["files"] = [];
  for (const f of Array.isArray(v.files) ? v.files : []) {
    if (!rec(f) || typeof f.path !== "string" || typeof f.edited !== "boolean") continue;
    files.push({
      path: f.path.slice(0, 300),
      edited: f.edited,
      ...(int(f.added) && int(f.removed) ? { added: f.added, removed: f.removed } : {}),
    });
    if (files.length >= CARD_FILES_DOC_MAX) break;
  }
  const decisions = v.decisions
    .map(readWorkDecision)
    .filter((d): d is WorkDecisionDoc => d !== null)
    .slice(-CARD_DECISIONS_MAX);
  const moment = readMoment(v.moment);
  const children = readChildren(v.children);
  const step = text(v.currentStep, 200);
  const outcome = text(v.outcome, 300);
  const outcomeText = text(v.outcomeText, 300);
  return {
    id,
    postId,
    title,
    askedBy: { kind: ab.kind, id: abId, name: abName },
    duck: {
      duckId,
      name: duckName,
      sessionId: "",
      ...(text(duck.id, 120) ? { id: text(duck.id, 120)! } : {}),
      ...(text(duck.colourSeed, 120) ? { colourSeed: text(duck.colourSeed, 120)! } : {}),
    },
    status: v.status as WorkCardStatusDoc,
    stepCount: v.stepCount,
    ...(step ? { currentStep: step } : {}),
    files,
    startedAt: v.startedAt,
    ...(num(v.endedAt) ? { endedAt: v.endedAt } : {}),
    ...(moment ? { moment } : {}),
    decisions,
    ...(outcome ? { outcome } : {}),
    ...(outcomeText ? { outcomeText } : {}),
    ...(num(v.durationMs) && v.durationMs > 0 ? { durationMs: v.durationMs } : {}),
    version: v.version,
    settled: v.settled === true,
    ...(children.length > 0 ? { children } : {}),
    ...readCardExtras(v),
  };
}

/**
 * The card as a Member may see it: everything, minus what only means something on the Owner's Mac (the chat ids, the paths of
 * shown files, a thumbnail that is not the picture itself or an https page). Pure; the reader repeats the same rule.
 */
export function memberCardOf(card: WorkCardDoc): WorkCardDoc {
  const clean = (m: WorkMomentDoc | undefined): WorkMomentDoc | undefined => {
    if (!m || m.kind !== "result" || !m.artifacts) return m;
    return {
      ...m,
      artifacts: m.artifacts.map((a) => {
        const keep = safeThumb(a.thumb);
        return { id: a.id, kind: a.kind, title: a.title, ...(keep ? { thumb: keep } : {}) };
      }),
    };
  };
  const moment = clean(card.moment);
  return {
    ...card,
    duck: { ...card.duck, sessionId: "" },
    ...(moment ? { moment } : {}),
    ...(card.children
      ? { children: card.children.map((c) => (c.duck ? { ...c, duck: { ...c.duck, sessionId: "" } } : c)) }
      : {}),
  };
}

/** What a Task document carries of a work card: projected for a Member and read back through the strict reader. */
export function cardDocOf(card: WorkCardDoc | undefined): WorkCardDoc | null {
  return card ? readWorkCardDoc(memberCardOf(card)) : null;
}

/** Refusals of a Task, newest last, one per key, at most `REFUSALS_MAX`; each wrong entry drops itself. */
export function readRefusals(v: unknown): RoomRefusal[] {
  if (!Array.isArray(v)) return [];
  const out: RoomRefusal[] = [];
  const seen = new Set<string>();
  for (const r of v) {
    if (!rec(r) || !num(r.at) || !rec(r.by)) continue;
    const key = text(r.key, 200);
    const action = text(r.action, 20);
    const reason = text(r.reason, 300);
    const id = text(r.by.id, 80);
    const name = text(r.by.name, 100);
    if (!key || !action || !reason || id === null || name === null || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, by: { id, name }, action, reason, at: r.at });
  }
  return out.slice(-REFUSALS_MAX);
}

/** The Shelf as its one document: at most `SHELF_DOC_MAX` items, `url` only when https, `thumb` only when `data:`/`https:`. */
export function shelfDocOf(items: readonly ShelfItemDoc[]): { v: 1; items: ShelfItemDoc[] } {
  return { v: 1, items: readShelfDoc({ v: 1, items }) ?? [] };
}

/** The Shelf's items off its document; null when it is not one. Each wrong item drops itself. */
export function readShelfDoc(v: unknown): ShelfItemDoc[] | null {
  if (!rec(v) || v.v !== 1 || !Array.isArray(v.items)) return null;
  const out: ShelfItemDoc[] = [];
  for (const i of v.items) {
    if (!rec(i) || typeof i.kind !== "string" || !["canvas", "screenshot", "pr", "release"].includes(i.kind)) continue;
    const id = text(i.id, 200);
    const title = text(i.title, 300);
    const cardId = text(i.cardId, 120);
    if (!id || title === null || !cardId || !num(i.at)) continue;
    const url = httpsOnly(i.url);
    const thumb = safeThumb(i.thumb);
    out.push({
      id,
      kind: i.kind as ShelfItemDoc["kind"],
      title,
      ...(url ? { url } : {}),
      ...(thumb ? { thumb } : {}),
      cardId,
      at: i.at,
    });
    if (out.length >= SHELF_DOC_MAX) break;
  }
  return capThumbs(out);
}
