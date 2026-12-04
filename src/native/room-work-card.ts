// The work card (Room v3): one plain-words summary of a Task and its Duck's work, built by the daemon so the Mac, the web
// and the phone only draw it. Pure: no store, no clock, no I/O. `RoomTasks.item()` gathers the facts and attaches the
// result as the optional `card` of a `RoomTaskItem` (additive: readers that do not know it ignore it).
//
// Ambient progress (a step added or updated) changes `currentStep`, `stepCount`, `files` and `version` only. It never
// writes a Room post; `RoomTasks` re-emits the `task` event (at most about once a second per Task).

import type { WorkArtifact } from "./room-shelf.js";
import type { RoomTask } from "./room-task-types.js";

export type { WorkArtifact };

export type WorkCardStatus = "working" | "waiting" | "asking" | "done" | "failed";

/** What a person decided on a card, stamped by the daemon ("Asha chose Wait for #214 · 9:33"; the Mac words it). */
export interface WorkDecision {
  kind: "answer" | "allow" | "deny" | "ship" | "changes" | "retry";
  choice: string;
  by: { id: string; name: string };
  at: number;
}

export type WorkMoment =
  | { kind: "question"; requestId: string; text: string; options: string[]; freeText: boolean; answered?: WorkDecision }
  | { kind: "approval"; requestId: string; text: string; command?: string; answered?: WorkDecision }
  | {
      kind: "result";
      pr?: { number: number; url: string; state: "open" | "merged" | "closed" };
      diffstat?: { files: number; added: number; removed: number };
      tests?: { passed: number; failed: number; label: string };
      release?: { version: string; url: string };
      summary?: string;
      shipped?: WorkDecision;
      /** Canvases, screenshots and design files the Task's Duck showed (newest first); absent with none. */
      artifacts?: WorkArtifact[];
    }
  | { kind: "failure"; title: string; detail: string; log?: string; retryFrom?: string };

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
  files: { path: string; edited: boolean }[];
  startedAt: number;
  endedAt?: number;
  moment?: WorkMoment;
  /** Stamps, oldest first. */
  decisions: WorkDecision[];
  /** The settled fold line: "PR #214 merged", "Released 0.2.55", "Failed: Publishing the appcast", "Done". */
  outcome?: string;
  /** Bumps on every card change (for "while you were away"). */
  version: number;
}

export const CARD_FILES_MAX = 8;
const STEP_MAX = 80;

/** What the Duck's timeline says about the Task's turns (`Room.cardSteps`). */
export interface StepFacts {
  stepCount: number;
  /** Raw label of the newest still-running tool step, if any. */
  running?: string;
  /** Files its Edit / Write / Read steps named, first-touched order (a file edited at all is `edited`). */
  files: { path: string; edited: boolean }[];
  /** The first `turn.started` at or after the Task's own turn (ms), when the log has one. */
  startedAt?: number;
  /** The label of the newest failed step, for "Retry from ...". */
  failedStep?: string;
}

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
  version: number;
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
  const settled = status === "done" || status === "failed";
  const decisions = [...(task.decisions ?? [])].sort((a, b) => a.at - b.at);
  const files = i.steps.files.slice(0, CARD_FILES_MAX).map((f) => ({ path: f.path, edited: f.edited }));
  let moment: WorkMoment | undefined;
  let outcome: string | undefined;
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
  return {
    id: task.id,
    postId: task.messageId,
    title: task.title,
    askedBy: i.askedBy,
    duck: i.duck,
    status,
    stepCount: i.steps.stepCount,
    ...(running ? { currentStep: running } : {}),
    files,
    startedAt: i.steps.startedAt ?? task.createdAt,
    ...(settled ? { endedAt: task.updatedAt } : {}),
    ...(moment ? { moment } : {}),
    decisions,
    ...(outcome ? { outcome } : {}),
    version: i.version,
  };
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
