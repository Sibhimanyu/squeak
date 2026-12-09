// The Task controls card in a mirrored chat: the buttons a Task's work card offers a person (Ship it, Ask for changes,
// Retry), as one Squeak card in the Task's thread, and what a tap on each does.
//
// The facts come from the daemon (`ControlsPort`, answered by RoomTasks from the Task's WORK CARD), the same projection the
// Mac draws its card buttons from (`WorkCard.moment`: a result with its pull request, a failure). Which controls exist is
// read in `controlsOf` from that moment, in the Mac's own order and words, and nowhere else: the mirror decides nothing. A
// tap goes through the tap seam (`room-card-taps.ts`), acts only when the card's version is the live one, and reaches
// RoomTasks with the same action and key shape the Mac's route uses.
//
// Not offered here, because the daemon projects no work-card field for them (the Mac derives them from the Task itself):
// Pause / Resume, Continue, Drop, Approve plan. The question and Allow / Deny cards are the `q` family (`ask-card.ts`).

import type { WorkCard } from "../native/room-work-card.js";
import { CARD_CHANGED, encodeCardKey, type CardFamily, type Tapper } from "./room-card-taps.js";
import type { MirrorButton } from "./mirror-types.js";

/** The one letter that names this family in a button id (`s` is the Suggested card, `q` the ask cards). */
export const CONTROL_FAMILY = "t";
const SHIP = "s";
const RETRY = "y";
/** The typed words of an "Ask for changes" (the reply form's text), as the seam hands them over. Never a button. */
export const CONTROL_CHANGES_TYPED = "x";

export type ControlKind = "ship" | "changes" | "retry";

/** The Task's controls as its work card offers them now. */
export interface ControlFacts {
  /** The Task whose card this is. */
  taskId: string;
  /** The Task the actions go to: a split parent's card names the sub-Task its moment belongs to. */
  targetTaskId: string;
  pondId: string;
  /** The work card's version: the card is for this one version. */
  version: number;
  title: string;
  /** What the card says it is waiting on. */
  line: string;
  /** In the Mac's order. */
  controls: ControlKind[];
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

/**
 * The controls a work card offers, as the Mac's card offers them: a result whose pull request is still open and not shipped
 * offers Ship it (when there is a pull request) and Ask for changes; a failure offers Retry. Every other card offers none.
 */
export function controlsOf(card: Partial<Pick<WorkCard, "moment">>): {
  kinds: ControlKind[];
  target?: string;
  line: string;
} {
  const m = card.moment;
  if (m?.kind === "result") {
    const settled = m.shipped !== undefined || m.pr?.state === "merged" || m.pr?.state === "closed";
    if (settled) return { kinds: [], line: "" };
    return {
      kinds: m.pr ? ["ship", "changes"] : ["changes"],
      ...(m.taskId ? { target: m.taskId } : {}),
      line: m.pr ? `PR #${m.pr.number} is ready` : "The result is ready",
    };
  }
  if (m?.kind === "failure") {
    return { kinds: ["retry"], ...(m.taskId ? { target: m.taskId } : {}), line: `Failed: ${m.title}` };
  }
  return { kinds: [], line: "" };
}

/** The controls card's words. */
export const controlText = (f: ControlFacts): string => `**${f.title}**\n${f.line}`;

const LABELS: Record<ControlKind, string> = { ship: "Ship it", changes: "Ask for changes", retry: "Retry" };

export function controlButtons(f: ControlFacts): MirrorButton[] {
  const key = (family: string, action: string) =>
    encodeCardKey({ family, action, taskId: f.taskId, ref: String(f.version) });
  return f.controls.map((c) => ({
    label: LABELS[c],
    // "Ask for changes" opens the reply form the Cliq handler shows for a Reply button (`rc:q:r:`); the typed words come back
    // as `CONTROL_CHANGES_TYPED` on this family. The `q` key here only names the form to open and never acts.
    key: c === "changes" ? key("q", "r") : key(CONTROL_FAMILY, c === "ship" ? SHIP : RETRY),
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
  const verb = last.kind === "ship" ? "Shipped" : last.kind === "changes" ? "Asked for changes" : "Retried";
  return `${verb} by ${last.by.name}`;
}

/** The card as RoomTasks projects it, as controls facts. `pondId` is the Pond of the Task. */
export function controlFactsOf(card: WorkCard, pondId: string): ControlFacts | null {
  const { kinds, target, line } = controlsOf(card);
  if (kinds.length === 0) return null;
  return {
    taskId: card.id,
    targetTaskId: target ?? card.id,
    pondId,
    version: card.version,
    title: card.title,
    line,
    controls: kinds,
  };
}

const POLICY_NO = "The Pond's policy does not let you do that.";
const SHIP_OWNER = "Only the Pond's owner can ship.";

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
      const kind: ControlKind | null =
        action === SHIP ? "ship" : action === RETRY ? "retry" : action === CONTROL_CHANGES_TYPED ? "changes" : null;
      if (!kind || !live.controls.includes(kind)) return changed;
      let typed: string | undefined;
      if (kind === "changes") {
        typed = (text ?? "").trim();
        if (!typed) return { acted: false, reply: "Type what to change, then send." };
      }
      // The Mac offers Ship to the Owner only; everything else to anyone who may use the Room (the Pond's policy, read once).
      if (kind === "ship" && who.kind !== "owner") return { acted: false, reply: SHIP_OWNER };
      if (!who.canMakeTask) return { acted: false, reply: POLICY_NO };
      const key = actionKey(kind, live.version, who.memberId, typed);
      const done = await port.act(live.targetTaskId, { kind, ...(typed ? { text: typed } : {}) }, who, key);
      if (!done.ok) return { acted: false, reply: done.reply };
      if (done.again) return { acted: false, reply: "Already done." };
      const verb = kind === "ship" ? "Shipped" : kind === "changes" ? "Asked for changes" : "Retried";
      return { acted: true, reply: `${verb} by ${who.name}` };
    },
  };
}
