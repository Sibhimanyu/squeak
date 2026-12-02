// "Who handles this chat" and "may a reply go in" for every surface (05.15b): the phone, Telegram, Cliq and the voice
// call. One `routeOf(session)` answers who owns a chat (a host app, Squeak's own session host, or a terminal), what to
// call it, whether a reply may go in and what a phone may do with it. One `turnStamp` / `replyMatchesTurn` is the
// reply-safety rule: a reply must name the chat's current turn, or it is refused. Each surface keeps its own stamp
// format and its own refusal words; only the decision is shared.
//
// This is also the one place the legacy host-session alias is read: a session with only a `hostSessionId` (an old
// Conductor chat, before hosts had ids) is a host chat whose source is "conductor". Phones still get that id on the
// wire (phone-view.ts); nothing else in core derives ownership from it.
import { createHash } from "node:crypto";

import { replyTargetFor } from "../fleet/reply-router.js";
import type { ReplyFailureHandler, ReplyOptions, ReplyOutcome } from "../fleet/reply-types.js";
import type { AttentionItem, FleetSession } from "../fleet/types.js";

/** What a reply says when no add-on names the host app (a session's `rules.label` does). */
export const HOST_LABEL_FALLBACK = "the host app";

/**
 * What the chat surfaces need from a replier; narrow so tests can fake it.
 * `target` is `replyTargetFor(session)`: a host chat's id, or a fleet key for a session outside the host.
 */
export interface FleetReplier {
  lastTurnText(target: string): string | null;
  /** The newest turn's id where one exists; stands in for the text when a turn has none yet. */
  lastTurnId?(target: string): string | null;
  send(target: string, text: string, onFailed: ReplyFailureHandler, options?: ReplyOptions): Promise<ReplyOutcome>;
  /** Whether a session outside the host can be answered at all. Absent: only host chats can. */
  canReply?(session: FleetSession): boolean;
}

export type ChatOwner = "host" | "squeak" | "terminal";

/** What the bridge has wired, so the route can say which actions a phone is offered. */
export interface PhoneActionCaps {
  stop: boolean;
  rename: boolean;
  close: boolean;
  model: boolean;
  /** A host workspace the Mac can archive. */
  archiveWorkspace: boolean;
  queue: boolean;
  /** Earlier messages can be read: a host's transcript, or a Squeak chat's own history (with a live watch). */
  earlierHost: boolean;
  earlierNative: boolean;
  /** The Mac can archive a chat in Squeak, and this one is not mid-turn. */
  archiveChat: boolean;
  diff: boolean;
}

export interface ChatRoute {
  /** The id a phone addresses the chat by; null for a chat it cannot act on (a terminal agent, a transcript). */
  handle: string | null;
  owner: ChatOwner;
  /** Who the chat belongs to, for a phone's badge and words. */
  source: { id: string; label: string } | null;
  /**
   * The host holds a blocked question open inside its own process, so a second writer would talk past it
   * (chat apps answer such a chat only from a finish).
   */
  holdsQuestion: boolean;
  /** The phone's reply gate: a host's chats unless the replier says no, anything else only when it says yes. */
  canReply(): boolean;
  /** The chat apps' gate: whether the replier can answer this chat at all, whatever it is doing now. */
  canAnswer(): boolean;
  /** Whether a command's `sessionId` names this chat: its handle, or (an older phone) its host-session id. */
  names(sessionId: string): boolean;
  /** What a phone may do with this chat; `deltaAction` is the history-delta action when the phone speaks it. */
  actions(caps: PhoneActionCaps, deltaAction: string | null): string[];
  /** Whether chat apps may put answer buttons on a card of this kind. */
  canReplyFromCard(kind: AttentionItem["kind"]): boolean;
  /** Whether a message could be typed in now, for surfaces that offer a send without a card. */
  canTakeMessageNow(): boolean;
}

export function routeOf(session: FleetSession, replier?: Pick<FleetReplier, "canReply"> | null): ChatRoute {
  const hosted = Boolean(session.hostId || session.hostSessionId);
  const native = session.origin === "squeak";
  const owner: ChatOwner = hosted ? "host" : native ? "squeak" : "terminal";
  const handle = hosted ? replyTargetFor(session) : native ? session.key : null;
  const holdsQuestion = Boolean(session.hostSessionId);

  const source = session.hostId
    ? { id: session.hostId, label: session.rules?.label ?? session.hostId }
    : session.hostSessionId
      ? { id: "conductor", label: session.rules?.label ?? "Conductor" }
      : native
        ? { id: "squeak", label: "Squeak" }
        : null;

  const canAnswer = (): boolean => {
    if (!replier) return false;
    return session.hostSessionId ? true : (replier.canReply?.(session) ?? false);
  };

  return {
    handle,
    owner,
    source,
    holdsQuestion,
    canReply: () => {
      if (!handle || !replier) return false;
      return hosted ? replier.canReply?.(session) !== false : replier.canReply?.(session) === true;
    },
    canAnswer,
    names: (sessionId) =>
      handle === sessionId || (session.hostSessionId !== null && session.hostSessionId === sessionId),
    actions(caps, deltaAction) {
      if (!handle) return [];
      const actions: string[] = [];
      if (this.canReply()) actions.push("reply");
      if (owner === "host") {
        if (caps.stop) actions.push("stop");
        if (caps.rename) actions.push("rename");
        if (caps.close) actions.push("close");
        if (caps.model) actions.push("model");
        if (caps.archiveWorkspace) actions.push("archive");
        if (caps.queue) actions.push("queue");
        actions.push("photos");
        if (caps.earlierHost) {
          actions.push("earlier");
          if (deltaAction) actions.push(deltaAction);
        }
      }
      // A Squeak chat's history and queue come from its own database and the session host.
      if (owner === "squeak" && caps.earlierNative) {
        actions.push("earlier");
        if (deltaAction) actions.push(deltaAction);
      }
      if (caps.archiveChat) actions.push("archiveChat");
      if (caps.diff) actions.push("diff");
      return actions;
    },
    canReplyFromCard(kind) {
      if (!canAnswer()) return false;
      // The session host queues while a native chat works and answers a blocked one: a blocked card gets Reply too.
      if (native) return true;
      // A question a finished chat asks is answered like any finish: it is idle, so a reply is allowed.
      const finish = kind === "finished_unreviewed" || kind === "asked_question";
      if (holdsQuestion) return finish;
      return finish || kind === "blocked_question";
    },
    canTakeMessageNow() {
      if (!canAnswer()) return false;
      // The session host queues a message while a native chat works and answers one it is blocked on.
      if (native) return true;
      if (session.state === "working" || session.state === "awaiting_approval") return false;
      // A blocked host chat holds its question open inside the host's own process.
      return !(holdsQuestion && session.state === "awaiting_input");
    },
  };
}

/**
 * A host chat is answered only from a finish: a blocked one is holding its question open inside the host's own
 * process, and a second writer would talk past it. A terminal agent is typed into, so one waiting for input can be
 * answered too — but never one waiting on an approval, whose prompt a typed digit would answer. The send checks
 * again either way. Shared by every surface that puts answer buttons on a card.
 */
export function canReplyFromCard(item: AttentionItem, replier: FleetReplier | null | undefined): boolean {
  return routeOf(item.session, replier).canReplyFromCard(item.kind);
}

/** Whether a message could be typed into this session *now*: the card rules applied to its current state. */
export function canTakeMessageNow(session: FleetSession, replier: FleetReplier | null | undefined): boolean {
  return routeOf(session, replier).canTakeMessageNow();
}

/** Whether the replier can answer this session at all, whatever it is doing now. */
export function canAnswerSession(session: FleetSession, replier: FleetReplier | null | undefined): boolean {
  return routeOf(session, replier).canAnswer();
}

/** How a surface writes down "the turn a card was about". The decision is the same; the wire format differs. */
export type TurnFormat =
  /** Telegram: a hash of the newest message's text, else `id:<turn id>`, else "none". */
  | "text-or-id"
  /** Cliq and the voice call: a hash of the newest message's text, else "none". */
  | "text"
  /** The phone: the newest turn's id; null when there is none. */
  | "id";

export interface TurnReader {
  lastTurnText?(target: string): string | null;
  lastTurnId?(target: string): string | null;
}

/** The stamp of a message already in hand: a short hash of its text, "none" when there is no message. */
export function textStamp(text: string | null | undefined): string {
  return text ? createHash("sha256").update(text).digest("hex").slice(0, 16) : "none";
}

/** Which turn this chat is on right now, written the way the surface stores it. */
export function turnStamp(replier: TurnReader | null | undefined, target: string, format: "id"): string | null;
export function turnStamp(
  replier: TurnReader | null | undefined,
  target: string,
  format: "text" | "text-or-id",
): string;
export function turnStamp(replier: TurnReader | null | undefined, target: string, format: TurnFormat): string | null {
  if (format === "id") return replier?.lastTurnId?.(target) ?? null;
  const text = replier?.lastTurnText?.(target) ?? null;
  if (text || format === "text") return textStamp(text);
  const id = replier?.lastTurnId?.(target) ?? null;
  return id ? `id:${id}` : "none";
}

/** THE reply-safety rule: a reply is allowed only while the chat is still on the turn that was shown. */
export function replyMatchesTurn(
  replier: TurnReader | null | undefined,
  target: string,
  shown: string | null,
  format: TurnFormat,
): boolean {
  return turnStamp(replier, target, format as "id") === shown;
}

/**
 * Whether it went through the host's window matters to the reader: only then is it already visible there. A
 * background reply is not, until the host reloads the chat.
 */
export function deliveredText(
  sent: string,
  outcome: Extract<ReplyOutcome, { status: "started" }>,
  hostLabel: string = HOST_LABEL_FALLBACK,
): string {
  if (outcome.via === "conductor") {
    return `${sent} in ${hostLabel}. I'll message you when it answers.`;
  }
  if (outcome.via === "terminal") {
    return `${sent} in its terminal.`;
  }
  if (outcome.via === "native") {
    return outcome.delivery === "queued" ? `${sent} in Squeak; it reads it when the turn ends.` : `${sent} in Squeak.`;
  }
  const why = outcome.fallbackReason ? ` because ${outcome.fallbackReason}` : "";
  return `${sent} in the background${why}. ${hostLabel} will show it the next time it loads the chat. I'll message you when it answers.`;
}
