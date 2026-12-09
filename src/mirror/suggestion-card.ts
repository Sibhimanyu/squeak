// The Suggested Task card in a mirrored chat: what it says, its three buttons, and what a tap on each does.
//
// The facts come from the daemon (`SuggestionsPort`, answered by RoomTasks from the proposed Task), the same Suggestion the
// Mac draws with Go / New duck / Drop. Nothing here decides eligibility or invents a label: a Member who may not start is
// gated by RoomTasks as always, and the tap only reports what it said.

import { CARD_CHANGED, encodeCardKey, type CardFamily, type Tapper } from "./room-card-taps.js";
import type { SuggestionButton, SuggestionCardView } from "../native/task-suggestion-card.js";
import type { MirrorButton } from "./mirror-types.js";

/** The one letter that names this family in a button id. */
export const SUGGESTION_FAMILY = "s";
const GO = "g";
const NEW_DUCK = "n";
const DROP = "d";

/** What an outdated Suggested card says once the next one is posted; its buttons are taken off where the platform lets. */
export const REPLACED_TEXT = "Replaced ↓";

/**
 * The live Suggestion of a Pond conversation: the daemon's one projection of it (`suggestionCardOf`, the same facts the Mac
 * draws: version, title, what it carries, who it goes to, which buttons) with the Task and Pond it belongs to. Nothing here
 * derives any of it.
 */
export interface SuggestionFacts extends SuggestionCardView {
  taskId: string;
  pondId: string;
}

export interface SuggestionsPort {
  /** The Task's Suggestion while it stands (proposed, waiting, not dropped or taken up), else null. */
  live(taskId: string): SuggestionFacts | null;
  pondOf(taskId: string): string | null;
  titleOf(taskId: string): string | null;
  /**
   * How the Task's Suggestion left, once it did (taken up, dropped, covered), else null. Read from the same Task the live
   * Suggestion is, so a card whose Suggestion left on the Mac does not stay live.
   */
  outcome(taskId: string): SuggestionOutcome | null;
  /**
   * Go / New duck / Drop as `who`, the way the Mac's buttons do it through RoomTasks. `gated`: it is waiting for the
   * Owner's approval (a Member without the start permission) and nothing started.
   */
  act(taskId: string, how: "go" | "new" | "drop", who: Tapper): Promise<{ gated: boolean }>;
}

/** How a Suggestion left: taken up (by whom), waiting for the Owner's approval, dropped, or covered by a real Task. */
export type SuggestionOutcome = { title: string } & (
  | { kind: "started"; by: string }
  | { kind: "approval" }
  | { kind: "dropped" }
  | { kind: "covered"; by: string }
);

/** What the card says once its Suggestion has left, whoever acted (a tap in Cliq, the Mac, another Task). */
export function suggestionOutcomeText(o: SuggestionOutcome): string {
  const line =
    o.kind === "started"
      ? `Started by ${o.by}`
      : o.kind === "approval"
        ? "Asked the Pond's owner to approve"
        : o.kind === "dropped"
          ? "Dropped"
          : `Covered by ${o.by}`;
  return `**${o.title}**\n${line}`;
}

const names = (from: string[]): string =>
  from.length <= 1 ? (from[0] ?? "") : `${from.slice(0, -1).join(", ")} and ${from[from.length - 1]}`;

/** The card's words: the title, "Carries N messages from A and B", "Goes to: Pixel" or "Goes to: a new Duck". */
export function suggestionText(s: SuggestionFacts): string {
  const n = s.carries.count;
  // Always names, the owner's real one: many people read the channel, so "You" would be wrong for most. (The Mac says "You".)
  const who = names(s.carries.from.map((a) => a.name));
  const carries = `Carries ${n} ${n === 1 ? "message" : "messages"}${who ? ` from ${who}` : ""}`;
  return [`**${s.title}**`, carries, `Goes to: ${s.goesTo ?? "a new Duck"}`].join("\n");
}

/** How each button the projection offers is worded and told apart in a tap's key. The set and its order are the projection's. */
const BUTTONS: Record<SuggestionButton, { label: string; action: string }> = {
  go: { label: "Go", action: GO },
  newDuck: { label: "New Duck", action: NEW_DUCK },
  drop: { label: "Drop", action: DROP },
};

/** The buttons the projection offers (`buttons`), in its order: Go always, New Duck only when Go names a Duck. */
export function suggestionButtons(s: SuggestionFacts): MirrorButton[] {
  return s.buttons.map((id) => ({
    label: BUTTONS[id].label,
    key: encodeCardKey({
      family: SUGGESTION_FAMILY,
      action: BUTTONS[id].action,
      taskId: s.taskId,
      ref: String(s.version),
    }),
  }));
}

/** The post id of a Suggestion's card for one version (not a Room post; `task:` ids are for a Task's own lines). */
export const suggestionPostId = (taskId: string, version: number): string => `suggest:${taskId}:v${version}`;

/**
 * What a tap on the Suggested card does. A tap acts only when its version is the live one; any other (a card replaced
 * by a newer version, a Suggestion already taken up or dropped) changes nothing and says so.
 */
export function suggestionFamily(port: SuggestionsPort): CardFamily {
  return {
    pondOf: (taskId) => port.pondOf(taskId),
    titleOf: (taskId) => port.titleOf(taskId),
    async handle({ taskId, action, ref, who }) {
      const live = port.live(taskId);
      const changed = { acted: false, reply: CARD_CHANGED };
      if (!live || String(live.version) !== ref) return changed;
      const offered = (Object.keys(BUTTONS) as SuggestionButton[]).find((id) => BUTTONS[id].action === action);
      // A button the projection does not offer on this card (New Duck when Go names no Duck) does nothing.
      if (!offered || !live.buttons.includes(offered)) return changed;
      const how = offered === "go" ? "go" : offered === "newDuck" ? "new" : "drop";
      // A Member may make a Task or not: the Pond's policy, read once for the tapper by the seam.
      if (!who.canMakeTask) return { acted: false, reply: "The Pond's policy does not let you do that." };
      // A Member without the start permission only asks: RoomTasks gates the Task (`approval`) and nothing starts.
      const { gated } = await port.act(taskId, how, who);
      if (how === "drop") return { acted: true, reply: `Dropped by ${who.name}` };
      return { acted: true, reply: gated ? "Asked the Pond's owner to approve" : `Started by ${who.name}` };
    },
  };
}
