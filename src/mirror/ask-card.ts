// The question card and the Allow / Deny card in a mirrored chat: what a Task's Duck needs from a person, as one Squeak
// card under the Duck's own line (the Duck's words stay a plain line, never edited; the buttons live on this card).
//
// The facts come from the daemon (`AsksPort`, answered by RoomTasks from the Task's work card), the same open request the
// Mac draws with its choices. Nothing here decides who may answer or whether a request is still open: RoomTasks does, and
// the tap only reports what it said. One family, one letter in the button id; `ref` is the request id, so a tap on a card
// whose request was answered (or replaced by another) changes nothing and says so.

import {
  CARD_CHANGED,
  encodeCardKey,
  escapePart,
  unescapePart,
  type CardFamily,
  type Tapper,
} from "./room-card-taps.js";
import type { MirrorButton } from "./mirror-types.js";

/** The one letter that names this family in a button id. */
export const ASK_FAMILY = "q";
const OPTION = "o"; // `o0`, `o1`...: the request's option at that place
const ALLOW = "a";
const DENY = "d";
/** The Reply button. Cliq opens the reply form on it; the typed text then comes back as `ASK_TYPED`. */
export const ASK_REPLY = "r";
/** A typed answer (the reply form's text), as the seam hands it over. Never a button. */
export const ASK_TYPED = "t";

/** Cliq shows five buttons at most; the Reply button is one of them, so four options at most. The Duck's line lists them all. */
export const ASK_OPTIONS_MAX = 4;
/** Cliq cuts a button's label near 30 characters. */
const LABEL_MAX = 28;

/** What a Task's Duck is waiting on, as the daemon holds it (the open request of a Task's chat). */
export interface AskFacts {
  taskId: string;
  pondId: string;
  /** The request's id: the card is for this one request. */
  requestId: string;
  kind: "question" | "approval";
  /** The question, or why the Duck asks to run something. */
  text: string;
  options: string[];
  /** The option the Duck recommends (an index into `options`), as the Mac marks it. */
  recommended?: number;
  /** The routing line the Mac's card shows ("picked up, last worked 3d ago"). */
  routedBecause?: string;
  command?: string;
}

/** How a person's decision on the request ended. `by` is who decided, as the Task stamped them. */
export interface AskResolution {
  kind: "answer" | "allow" | "deny";
  by: string;
}

export type AskDecision = { kind: "answer"; choice?: string; text?: string } | { kind: "allow" } | { kind: "deny" };

export interface AsksPort {
  /** The Task's open question or approval while it waits (the Task is asking), else null. */
  live(taskId: string): AskFacts | null;
  /** How the request ended and by whom, once the Task stamped it; null before that (or when it was never stamped). */
  resolved(taskId: string, requestId: string): AskResolution | null;
  pondOf(taskId: string): string | null;
  titleOf(taskId: string): string | null;
  /**
   * Answers, allows or denies the request as `who`, the way the Mac's card does, through RoomTasks. `ok: false` carries the
   * words RoomTasks refused with (already answered by someone, the Task is not waiting, ...).
   */
  decide(
    taskId: string,
    requestId: string,
    how: AskDecision,
    who: Tapper,
  ): Promise<{ ok: true } | { ok: false; reply: string }>;
}

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/** The card's words, under the Duck's own line. */
export function askText(a: AskFacts): string {
  const why = a.routedBecause ? [`Routed: ${clip(a.routedBecause, 120)}`] : [];
  if (a.kind === "question") {
    const pick = a.recommended !== undefined ? a.options[a.recommended] : undefined;
    return [`**${clip(a.text, 300)}**`, ...(pick ? [`Recommended: ${clip(pick, 120)}`] : []), ...why].join("\n");
  }
  return [`**Allow this?**`, clip(a.text, 300), ...(a.command ? [`\`${clip(a.command, 200)}\``] : []), ...why].join(
    "\n",
  );
}

/** The mark on the recommended option's button. */
export const RECOMMENDED_MARK = "★ ";

export function askButtons(a: AskFacts): MirrorButton[] {
  const key = (action: string) => encodeCardKey({ family: ASK_FAMILY, action, taskId: a.taskId, ref: a.requestId });
  if (a.kind === "approval")
    return [
      { label: "Allow", key: key(ALLOW) },
      { label: "Deny", key: key(DENY) },
    ];
  return [
    ...a.options.slice(0, ASK_OPTIONS_MAX).map((o, i) => ({
      label: i === a.recommended ? RECOMMENDED_MARK + clip(o, LABEL_MAX - RECOMMENDED_MARK.length) : clip(o, LABEL_MAX),
      key: key(`${OPTION}${i}`),
    })),
    { label: "Reply", key: key(ASK_REPLY) },
  ];
}

/** True for a key that opens the reply form instead of acting (the Cliq button function reads it). */
export const isAskReplyKey = (key: string): boolean => key.startsWith(`rc:${ASK_FAMILY}:${ASK_REPLY}:`);

/** The post id of a Task's ask card for one request (not a Room post). */
export const askPostId = (taskId: string, requestId: string): string =>
  `ask:${escapePart(taskId)}:${escapePart(requestId)}`;

/** The Task and request an ask card's post id names, or null. */
export function parseAskPostId(postId: string): { taskId: string; requestId: string } | null {
  const m = /^ask:([^:]+):([^:]+)$/.exec(postId);
  if (m) return { taskId: unescapePart(m[1]!), requestId: unescapePart(m[2]!) };
  // Older mappings kept real Task ids verbatim; their request ids were colon-free.
  const legacy = /^ask:(task:.+):([^:]+)$/.exec(postId);
  return legacy ? { taskId: legacy[1]!, requestId: legacy[2]! } : null;
}

/** What an ask card says once it is over: who decided, in the words the Mac's card uses. Without who, only that it is over. */
export function askEndedText(kind: "question" | "approval", done: AskResolution | null): string {
  if (!done) return kind === "question" ? "Answered" : "Resolved";
  const verb = done.kind === "allow" ? "Allowed" : done.kind === "deny" ? "Denied" : "Answered";
  return `${verb} by ${done.by}`;
}

const POLICY_NO = "The Pond's policy does not let you do that.";

/** What a tap on the ask card does. A tap acts only on the request the card was drawn for, while it is still open. */
export function askFamily(port: AsksPort): CardFamily {
  return {
    pondOf: (taskId) => port.pondOf(taskId),
    titleOf: (taskId) => port.titleOf(taskId),
    async handle({ taskId, action, ref, who, text }) {
      const live = port.live(taskId);
      const changed = { acted: false, reply: CARD_CHANGED };
      if (!live || live.requestId !== ref) return changed;
      let how: AskDecision | null = null;
      if (live.kind === "question") {
        if (action === ASK_TYPED) {
          const typed = (text ?? "").trim();
          if (!typed) return { acted: false, reply: "Type your answer, then send." };
          how = { kind: "answer", text: typed };
        } else if (action.startsWith(OPTION)) {
          const choice = live.options[Number(action.slice(OPTION.length))];
          if (choice === undefined) return changed;
          how = { kind: "answer", choice };
        }
      } else if (action === ALLOW) how = { kind: "allow" };
      else if (action === DENY) how = { kind: "deny" };
      if (!how) return changed;
      // Everyone in the Pond may decide on a card except a Viewer: the Pond's policy, read once for the tapper by the seam.
      if (!who.canMakeTask) return { acted: false, reply: POLICY_NO };
      const done = await port.decide(taskId, ref, how, who);
      if (!done.ok) return { acted: false, reply: done.reply };
      const verb = how.kind === "allow" ? "Allowed" : how.kind === "deny" ? "Denied" : "Answered";
      return { acted: true, reply: `${verb} by ${who.name}` };
    },
  };
}
