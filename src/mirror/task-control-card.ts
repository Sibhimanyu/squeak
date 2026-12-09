// Draw the WorkCard's projected Task actions in its mirrored thread, and accept taps for that card version.

import type { TaskAction, TaskActionId } from "../native/task-actions.js";
import type { WorkCard } from "../native/room-work-card.js";
import { CARD_CHANGED, encodeCardKey, type CardFamily, type Tapper } from "./room-card-taps.js";
import type { MirrorButton } from "./mirror-types.js";

/** The one letter that names this family in a button id (`s` is the Suggested card, `q` the ask cards). */
export const CONTROL_FAMILY = "t";
/** The typed words of an "Ask for changes" (the reply form's text), as the seam hands them over. Never a button. */
export const CONTROL_CHANGES_TYPED = "x";
export const CONTROL_REROUTE_TYPED = "u";

export type ControlKind = Exclude<TaskActionId, "go" | "new-duck">;
export type ControlAction = TaskAction & { id: ControlKind };

const LETTERS: Record<ControlKind, string> = {
  ship: "s",
  changes: CONTROL_CHANGES_TYPED,
  retry: "y",
  pause: "p",
  resume: "r",
  continue: "c",
  "approve-plan": "a",
  approve: "m",
  reroute: CONTROL_REROUTE_TYPED,
  drop: "d",
};

const VERBS: Record<ControlKind, string> = {
  ship: "Shipped",
  changes: "Asked for changes",
  retry: "Retried",
  pause: "Paused",
  resume: "Resumed",
  continue: "Continued",
  "approve-plan": "Plan approved",
  approve: "Approved",
  reroute: "Re-routed",
  drop: "Dropped",
};

/** The Task's controls as its work card offers them now. */
export interface ControlFacts {
  /** The Task whose card this is. */
  taskId: string;
  /** The sub-Task a split parent's result or failure belongs to. */
  momentTaskId?: string;
  /** Before a Duck has the Task, there is no thread under an On it line yet. */
  pending?: boolean;
  pondId: string;
  /** The work card's version: the card is for this one version. */
  version: number;
  title: string;
  /** What the card says it is waiting on. */
  line: string;
  /** In the Mac's order. */
  actions: ControlAction[];
}

/** The live controls, and the words for a card whose controls are gone. */
export interface ControlsView {
  live: ControlFacts | null;
  ended: string;
}

export interface ControlsPort {
  view(taskId: string): ControlsView;
  pondOf(taskId: string): string | null;
  titleOf(taskId: string): string | null;
  /**
   * Does `how` as `who`, the way the Mac's card does, through RoomTasks, once per `key` (the same action key ledger the
   * Mac's route keeps). `ok: false` carries the words RoomTasks refused with.
   */
  act(
    target: string,
    how: { kind: ControlKind; text?: string },
    who: Tapper,
    key: string,
  ): Promise<{ ok: true; again: boolean } | { ok: false; reply: string }>;
}

/** The controls card's words. */
export const controlText = (f: ControlFacts): string => [`**${f.title}**`, f.line].filter(Boolean).join("\n");

export function controlButtons(f: ControlFacts): MirrorButton[] {
  const key = (family: string, action: string) =>
    encodeCardKey({ family, action, taskId: f.taskId, ref: String(f.version) });
  return f.actions.map(({ id, label }) => ({
    label,
    // "Ask for changes" and "Re-route" open the reply form the Cliq handler shows for a Reply button (`rc:q:r:`); the typed words come back
    // as `CONTROL_CHANGES_TYPED` on this family. The `q` key here only names the form to open and never acts.
    key: id === "changes" || id === "reroute" ? key("q", "r") : key(CONTROL_FAMILY, LETTERS[id]),
  }));
}

/** The post id of a Task's controls card for one version (not a Room post). */
export const controlPostId = (taskId: string, version: number): string => `ctl:${taskId}:v${version}`;

/** The Task and version a controls card's post id names, or null. */
export function parseControlPostId(postId: string): { taskId: string; version: string } | null {
  const m = /^ctl:(.+):v(\d+)$/.exec(postId);
  return m ? { taskId: m[1]!, version: m[2]! } : null;
}

/** What a controls card says once its controls are gone, from the Task's last decision on the card. */
export function controlEndedText(card: Pick<WorkCard, "decisions">): string {
  const last = [...card.decisions]
    .reverse()
    .find((d) => d.kind === "ship" || d.kind === "changes" || d.kind === "retry");
  if (!last) return "Done here";
  const verb = last.kind === "ship" ? VERBS.ship : last.kind === "changes" ? VERBS.changes : VERBS.retry;
  return `${verb} by ${last.by.name}`;
}

/** The card as RoomTasks projects it, as controls facts. `pondId` is the Pond of the Task. */
export function controlFactsOf(card: WorkCard, pondId: string): ControlFacts | null {
  const actions = (card.actions ?? []).filter(
    (action): action is ControlAction => action.id !== "go" && action.id !== "new-duck",
  );
  if (actions.length === 0) return null;
  const m = card.moment;
  let line = "";
  if (m?.kind === "result" && actions.some(({ id }) => id === "ship" || id === "changes"))
    line = m.pr ? `PR #${m.pr.number} is ready` : "The result is ready";
  if (m?.kind === "failure") line = `Failed: ${m.title}`;
  return {
    taskId: card.id,
    ...((m?.kind === "result" || m?.kind === "failure") && m.taskId ? { momentTaskId: m.taskId } : {}),
    pondId,
    version: card.version,
    title: card.title,
    line,
    actions,
  };
}

const POLICY_NO = "The Pond's policy does not let you do that.";

/** The action key (8 to 64 letters, digits, `_` `-`, like the Mac's): the same person, control, version and words are one act. */
export function actionKey(kind: ControlKind, version: number, memberId: string, text?: string): string {
  const flat = `${memberId}\u0000${text ?? ""}`;
  let h = 5381;
  for (let i = 0; i < flat.length; i++) h = ((h * 33) ^ flat.charCodeAt(i)) >>> 0;
  return `cliq-${kind}-v${version}-${h.toString(36)}`;
}

/**
 * What a tap on the controls card does. A tap acts only on the version the card was drawn for, while the card still offers
 * that control; any other (an old card, controls already used) changes nothing and says so.
 */
export function controlFamily(port: ControlsPort): CardFamily {
  return {
    pondOf: (taskId) => port.pondOf(taskId),
    titleOf: (taskId) => port.titleOf(taskId),
    async handle({ taskId, action, ref, who, text }) {
      const live = port.view(taskId).live;
      const changed = { acted: false, reply: CARD_CHANGED };
      if (!live || String(live.version) !== ref) return changed;
      const offered = live.actions.find(({ id }) => LETTERS[id] === action);
      if (!offered) return changed;
      const { id: kind, who: allowed } = offered;
      if (allowed === "owner" && who.kind !== "owner") {
        return {
          acted: false,
          reply: kind === "ship" ? "Only the Pond's owner can ship." : "Only the Pond's owner can do that.",
        };
      }
      if (allowed === "member" && who.kind !== "member") {
        return { acted: false, reply: "Only a Pond Member can do that." };
      }
      if (!who.canMakeTask) return { acted: false, reply: POLICY_NO };
      let typed: string | undefined;
      if (kind === "changes") {
        typed = (text ?? "").trim();
        if (!typed) return { acted: false, reply: "Type what to change, then send." };
      }
      if (kind === "reroute") typed = (text ?? "").trim();
      const key = actionKey(kind, live.version, who.memberId, typed);
      // Result and failure controls use the sub-Task their moment names. Lifecycle controls act on the card's own Task.
      const target = kind === "ship" || kind === "changes" || kind === "retry" ? (live.momentTaskId ?? taskId) : taskId;
      const done = await port.act(target, { kind, ...(typed ? { text: typed } : {}) }, who, key);
      if (!done.ok) return { acted: false, reply: done.reply };
      if (done.again) return { acted: false, reply: "Already done." };
      return { acted: true, reply: `${VERBS[kind]} by ${who.name}` };
    },
  };
}
