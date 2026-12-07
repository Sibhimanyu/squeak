// Room v3: what a person decides on a work card (answer, allow, deny, ship, changes, retry), by the Owner or by any
// Member of the Pond. Each decision is stamped on the Task (`decisions`), so the card says who chose what and when, and
// the stamp is written once. Resolving a request goes through the host's own `respond` (the one `POST /native/requests/:id`
// uses); a merge goes through the git actions; "changes" and "retry" are a new turn for the Duck, the person's own.
// Words sent to a Duck are neutral: no Squeak names or headers.

import { describeClaudeTool } from "../fleet/activity.js";
import { askOfRequest } from "./room-turns.js";
import type { TaskBook } from "./room-task-book.js";
import { cardRefusal } from "./work-state/moves.js";
import type { TaskWrites } from "./room-task-writes.js";
import { TaskError, type RoomTask, type RoomTasksOptions, type TaskMomentMemo } from "./room-task-types.js";
import type { WorkDecision } from "./room-work-card.js";
import type { MessageAuthor, RequestRow, Resolution, ResponseDecision } from "./types.js";

/** The person who decided: the Owner of this Mac, or a Member of the Pond (their device id and name). */
export interface TaskActor {
  id: string;
  name: string;
  /** `owner` for this Mac's Owner; a Member is a `person`. */
  kind: "owner" | "person";
}

export const OWNER_ID = "owner";

/** The ports the decisions need from the host and git (`RoomTasksOptions.decisionPorts` gives them lazily). */
export interface DecidePorts {
  /** The host's `respond`: resolves a chat's open request. */
  respond?: (requestId: string, input: Omit<Resolution, "decision"> & { decision: ResponseDecision }) => unknown;
  /** The git action's merge for the chat's workspace. */
  merge?: (sessionId: string) => Promise<{ pr: { number: number } }>;
}

/** What the card builder knows of a Task that the Task itself does not: its open pull request and its failed step. */
export interface DecideFacts {
  pr?: { number: number; url: string; state: "open" | "merged" | "closed" } | null;
  /** The chat's live pull request, whichever Task it belongs to (what a merge would merge). */
  live?: { number: number } | null;
  failedStep?: string;
}

export const DECISION_KINDS = ["answer", "allow", "deny", "ship", "changes", "retry"] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];

const TEXT_MAX = 4000;
/** A repeat of the same decision by the same person inside this many ms is one decision. */
const REPEAT_MS = 5000;
const short = (text: string, max = 60): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

const authorOf = (a: TaskActor): MessageAuthor => ({ id: a.id, name: a.name, kind: a.kind });

/** The question or approval a request is, as the card shows it (the request's text is not kept once it resolves). */
export function momentOf(
  r: RequestRow,
): Pick<TaskMomentMemo, "kind" | "text" | "options" | "command"> & { question?: string } {
  const payload = r.payload as { toolName?: unknown; input?: Record<string, unknown>; command?: unknown } | null;
  if (r.kind === "question") {
    const ask = askOfRequest(r.id, r.payload);
    return {
      kind: "question",
      text: ask?.question ?? "Has a question for you",
      options: ask?.options.map((o) => o.text) ?? [],
      ...(ask ? { question: ask.question } : {}),
    };
  }
  const command =
    typeof payload?.input?.command === "string"
      ? payload.input.command
      : typeof payload?.command === "string"
        ? payload.command
        : undefined;
  const tool = typeof payload?.toolName === "string" ? payload.toolName : "";
  return {
    kind: "approval",
    text:
      r.kind === "plan"
        ? "Approve the plan"
        : tool
          ? describeClaudeTool(tool, payload?.input ?? {})
          : command
            ? "Run a command"
            : "Needs your OK",
    ...(command ? { command: command.slice(0, 400) } : {}),
  };
}

export class TaskDecisions {
  constructor(
    private readonly o: RoomTasksOptions,
    private readonly book: TaskBook,
    private readonly writes: TaskWrites,
    /** The Task's card facts (its open pull request, its failed step), read the way the card reads them. */
    private readonly facts: (task: RoomTask) => DecideFacts,
  ) {}

  /**
   * Stamps a decision on the Task once: the very same stamp (kind, choice, who) on the same request, or within a few
   * seconds for one with no request, is a repeat and returns the first.
   */
  private stamp(
    task: RoomTask,
    kind: DecisionKind,
    choice: string,
    actor: TaskActor,
    requestId?: string,
  ): WorkDecision {
    const text = choice.trim().slice(0, 300);
    const now = this.book.now();
    const same = (d: WorkDecision): boolean => d.kind === kind && d.choice === text && d.by.id === actor.id;
    const prior = requestId
      ? task.asked?.requestId === requestId && task.asked.answered && same(task.asked.answered)
        ? task.asked.answered
        : undefined
      : (task.decisions ?? []).find((d) => same(d) && Math.abs(now - d.at) < REPEAT_MS);
    if (prior) return prior;
    const d: WorkDecision = { kind, choice: text, by: { id: actor.id, name: actor.name }, at: now };
    task.decisions = [...(task.decisions ?? []), d].slice(-50);
    return d;
  }

  /** answer, allow and deny on one of the Duck's open requests. */
  async decideRequest(
    projectId: string,
    task: RoomTask,
    kind: "answer" | "allow" | "deny",
    body: { requestId?: unknown; choice?: unknown; text?: unknown },
    actor: TaskActor,
  ): Promise<RoomTask> {
    const refused = cardRefusal(task, kind);
    if (refused) throw refused;
    if (typeof body.requestId !== "string" || !body.requestId) throw new TaskError("requestId is required", 400);
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const choice = typeof body.choice === "string" ? body.choice.trim() : "";
    if (kind === "answer" && !(text || choice)) throw new TaskError("answer needs choice or text", 400);
    if ((text || choice).length > TEXT_MAX) throw new TaskError("That answer is too long.", 400);
    const req = this.o.store.getRequest(body.requestId);
    if (!req || req.sessionId !== task.handedTo!.sessionId) throw new TaskError("No such question for this task.", 404);
    if (req.resolvedAt) throw new TaskError("That was already answered.", 409);
    const m = momentOf(req);
    if (kind === "answer" && req.kind !== "question")
      throw new TaskError("That is an approval: allow or deny it.", 409);
    if (kind !== "answer" && req.kind === "question") throw new TaskError("That is a question: answer it.", 409);
    const respond = this.o.decisionPorts?.().respond;
    if (!respond) throw new TaskError("Answering is not available right now.", 409);
    const said = text || choice;
    const approver = authorOf(actor);
    try {
      if (kind === "answer") {
        respond(req.id, {
          decision: "allow",
          answers: { [m.question ?? m.text]: said },
          approver,
        });
      } else if (kind === "allow") {
        respond(req.id, { decision: "allow", approver });
      } else {
        const what = m.command ? `running ${short(m.command, 120)}` : "that";
        respond(req.id, {
          decision: "deny",
          message: `${actor.name} denied ${what}. Don't run it; stop and say what you need instead.`,
          approver,
        });
      }
    } catch (error) {
      throw new TaskError(error instanceof Error ? error.message : "Could not answer it.", 409);
    }
    return this.record(projectId, task, req, kind, kind === "allow" ? "Allow" : kind === "deny" ? "Deny" : said, actor);
  }

  /**
   * Stamps a decision already taken on a request (the chat-side `POST /native/requests/:id` calls this after it resolved),
   * so answering from the chat marks the card too. Null when the request is not one of a Task's Duck's, or was stamped.
   */
  noteRequest(
    requestId: string,
    decision: "allow" | "deny" | "allowEditsForChat",
    answers: unknown,
    actor: TaskActor,
  ): RoomTask | null {
    const req = this.o.store.getRequest(requestId);
    if (!req) return null;
    for (const p of this.o.store.listProjects()) {
      // Only an unsettled (working or blocked) Task of the chat takes the stamp, the newest first; a finished one never does.
      const open = this.o.store
        .roomTaskRows(p.id)
        .filter((row) => row.data.includes(req.sessionId))
        .map((row) => JSON.parse(row.data) as RoomTask)
        .filter((t) => t.handedTo?.sessionId === req.sessionId && (t.state === "working" || t.state === "blocked"))
        .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
      const task = open[0];
      if (!task) continue;
      if (task.asked?.requestId === requestId) return null;
      let kind: "answer" | "allow" | "deny" = decision === "deny" ? "deny" : "allow";
      let choice = decision === "deny" ? "Deny" : "Allow";
      if (req.kind === "question" && decision !== "deny") {
        kind = "answer";
        const first = answers && typeof answers === "object" ? Object.values(answers as object)[0] : undefined;
        choice = typeof first === "string" && first.trim() ? first : "Answered";
      }
      return this.record(p.id, task, req, kind, choice, actor);
    }
    return null;
  }

  /** Stamps the decision and the request it was on, and (a deny) turns the card into a failure with Retry. */
  private record(
    projectId: string,
    task: RoomTask,
    req: RequestRow,
    kind: "answer" | "allow" | "deny",
    choice: string,
    actor: TaskActor,
  ): RoomTask {
    const answered = this.stamp(task, kind, choice, actor, req.id);
    const m = momentOf(req);
    task.asked = {
      kind: m.kind,
      requestId: req.id,
      text: m.text,
      ...(m.options?.length ? { options: m.options } : {}),
      ...(m.command ? { command: m.command } : {}),
      answered,
    };
    if (kind === "deny") {
      const retryFrom = this.facts(task).failedStep;
      task.denied = {
        requestId: req.id,
        title: `Denied: ${short(m.command ?? m.text, 60)}`,
        ...(retryFrom ? { retryFrom } : {}),
        by: actor.name,
      };
    }
    return this.writes.spec(task);
  }

  /** Ship: merge the Task's open pull request. Refused, in words, when there is none. */
  async ship(projectId: string, task: RoomTask, actor: TaskActor): Promise<RoomTask> {
    const refused = cardRefusal(task, "ship");
    if (refused) throw refused;
    const facts = this.facts(task);
    const pr = facts.pr;
    if (!pr || pr.state !== "open") {
      throw new TaskError(
        pr?.state === "merged" ? "That pull request is already merged." : "There is no open pull request to ship.",
        409,
      );
    }
    const live = facts.live;
    if (live && live.number !== pr.number) {
      throw new TaskError("That pull request is not the one open now: ship from the newest card.", 409);
    }
    const merge = this.o.decisionPorts?.().merge;
    if (!merge) throw new TaskError("Merging is not available right now.", 409);
    let merged: number;
    try {
      merged = (await merge(task.handedTo!.sessionId)).pr.number;
    } catch (error) {
      const status = (error as { status?: unknown }).status;
      throw new TaskError(
        error instanceof Error ? error.message : "Could not merge it.",
        typeof status === "number" && status >= 400 && status < 600 ? status : 409,
      );
    }
    this.stamp(task, "ship", `Merged PR #${merged}`, actor);
    return this.writes.spec(task);
  }

  /** Changes: the person's words go to the Duck as a new turn, and the card is working again. */
  async changes(projectId: string, task: RoomTask, textIn: unknown, actor: TaskActor): Promise<RoomTask> {
    const refused = cardRefusal(task, "changes");
    if (refused) throw refused;
    const text = typeof textIn === "string" ? textIn.trim() : "";
    if (!text) throw new TaskError("changes needs text", 400);
    if (text.length > TEXT_MAX) throw new TaskError("That message is too long.", 400);
    await this.tell(task, text, actor);
    this.stamp(task, "changes", text, actor);
    this.writes.spec(task);
    this.writes.move(task, { type: "reopen", now: this.book.now() });
    return task;
  }

  /** Retry: the Duck is asked to carry on from the step that failed, and the failure is cleared. */
  async retry(projectId: string, task: RoomTask, actor: TaskActor): Promise<RoomTask> {
    const refused = cardRefusal(task, "retry");
    if (refused) throw refused;
    const from = task.denied?.retryFrom ?? this.facts(task).failedStep;
    await this.tell(task, from ? `Retry from ${from}` : "Retry from where you stopped", actor);
    this.stamp(task, "retry", from ? `Retry from ${from}` : "Retry", actor);
    this.writes.spec(task);
    this.writes.move(task, { type: "reopen", now: this.book.now() });
    return task;
  }

  private async tell(task: RoomTask, text: string, actor: TaskActor): Promise<void> {
    try {
      await this.o.send(task.handedTo!.sessionId, text, {
        origin: { kind: "task", taskId: task.id },
        ...(actor.kind === "owner" ? {} : { author: authorOf(actor) }),
      });
    } catch (error) {
      throw new TaskError(error instanceof Error ? error.message : "Could not send it.", 409);
    }
  }
}
