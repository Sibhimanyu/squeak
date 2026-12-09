import { runChatCommand, type ChatCommandContext } from "../channels/commands.js";
import { parseChoices, type ParsedChoices } from "../fleet/choices.js";
import {
  canReplyFromCard,
  deliveredText,
  replyMatchesTurn,
  textStamp,
  turnStamp,
  type FleetReplier,
} from "../channels/chat-route.js";
import type { FleetMonitor } from "../fleet/fleet-monitor.js";
import type { FleetStore } from "../fleet/fleet-store.js";
import type { CliqStore } from "./cliq-store.js";
import { cardLabel, renderAttentionCard, renderQuotaAlert, renderRadar, renderUsage } from "../fleet/radar.js";
import { replyTargetFor } from "../fleet/reply-router.js";
import type { AssistantAnswer } from "../fleet/assistant.js";
import type { ClaudeLimits } from "../fleet/claude-limits.js";
import type { AttentionItem, FleetSession } from "../fleet/types.js";
import type { NotifyFilter } from "../fleet/notify-settings.js";
import { isCardKey } from "../mirror/room-card-taps.js";
import { logCliqFailure, type CliqButton, type CliqWebhook } from "./client.js";
import type { CliqInboxRecord, CliqRelayInbox } from "./inbox.js";
import { CliqInboundJournal, type Disposition } from "./cliq-inbound.js";
import { pieceVersionOf } from "./inbox.js";
import Database from "better-sqlite3";

/** The Cliq function every card button runs (docs/cliq.md). */
export const CLIQ_BUTTON_FUNCTION = "squeakbutton";
/** Cliq shows at most five buttons on a message. */
const MAX_BUTTONS = 5;
/** Reply and Full message take two, so a card can hold up to three letters. */
const MAX_CHOICE_BUTTONS = MAX_BUTTONS - 2;
/** Same window the phone channel allows a signed command. */
const MAX_AGE_MS = 10 * 60_000;
/** A Cliq clock a little ahead of the Mac's is not a forged record. */
const MAX_CLOCK_SKEW_MS = 2 * 60_000;
const DEFAULT_POLL_MS = 5_000;
/** With a streamed inbox a pass runs on every record; this is only the safety net. */
const STREAMED_POLL_MS = 60_000;
/** A record and its claim (a delete, also a change) become one pass. */
const WAKE_DEBOUNCE_MS = 50;
const BACKOFF_MS = 30_000;

function quote(text: string): string {
  return text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

/** What makes the channel two-way; without it, cards carry no buttons and nothing is read back. */
export interface CliqInbound {
  inbox: Pick<CliqRelayInbox, "list" | "delete"> & Partial<Pick<CliqRelayInbox, "watch">>;
  replier: FleetReplier;
  /** The Zoho user id allowed to act. A record written for anyone else is dropped. */
  ownerId: string;
  /** Cliq wants the function owner's email on each button. */
  ownerEmail: string;
  /** Called when a signed record from the owner arrives (the Mac's setup page ticks on the first). */
  onOwnerRecord?: () => void;
  hookStatus: () => string;
  /**
   * Plain-language questions and instructions (`fleet/assistant.ts`).
   * Absent: anything that is not a command gets a pointer to the cards.
   */
  ask?: ((question: string) => Promise<AssistantAnswer>) | null;
  /** Every tracked session, to turn an assistant's `send` into a card. */
  sessions: () => FleetSession[];
  pollIntervalMs?: number;
  /**
   * A message in a mirrored channel (kind `room`). Not the owner-only card path: who may speak is the Room mirror's
   * call (it resolves the Zoho user to an account). Absent: such records are dropped.
   */
  onRoom?: ((record: CliqInboxRecord) => Promise<Disposition> | Disposition) | null;
  /**
   * A tap on a Room card's button (kind `button`, key `rc:...`, `mirror/room-card-taps.ts`). Not the owner-only card path
   * and not its ten-minute window: who may act and whether the card is still the live one is the seam's call. Absent: dropped.
   */
  onRoomCard?: ((record: CliqInboxRecord) => Promise<Disposition> | Disposition) | null;
  /**
   * The reply form's text on a message (kind `reply`) that may be a Room card (a question's Reply button). True when it was
   * one and the Room mirror took it; false: it is not a Room card, and the push-card path below handles it as before.
   */
  onRoomReply?: ((record: CliqInboxRecord) => Promise<boolean>) | null;
  /** A bridge command's result that came back on the relay (kind `result`, the webhook-return fallback). */
  onResult?: ((record: CliqInboxRecord) => void) | null;
  /**
   * A message to the bot or a button tap that may be about linking a Cliq user to a Squeak account ("connect", "unlink",
   * a Yes/No on the confirm card). Anyone may ask, not only the owner. True when it was one, so nothing else acts on it.
   */
  onLink?: ((record: CliqInboxRecord) => Promise<boolean>) | null;
  /**
   * A Deluge piece (the Incoming Webhook, the Button or the Reply function) was heard at a different version than before:
   * the new handler can read what the old one could not, so the Room mirror reads Cliq's history again (ADR 0017).
   */
  onVersionChange?: (() => void) | null;
  /** The bot was added to a channel (kind `joined`): the Room in Cliq setup ticks its participation step. */
  onJoined?: ((record: CliqInboxRecord) => void) | null;
}

export interface CliqChannelDependencies {
  /** The user's notification settings for Cliq. Absent: every push goes, as before. */
  notify?: NotifyFilter | null;
  webhook: Pick<CliqWebhook, "post">;
  monitor: Pick<FleetMonitor, "onPush" | "onQuotaAlert" | "refresh">;
  store: Pick<FleetStore, "setMute" | "clearMute">;
  /** The card, pending-text and seen tables (05.16). */
  cards: Pick<CliqStore, "setCliqCard" | "getCliqCard" | "setCliqPending" | "takeCliqPending">;
  inbound?: CliqInbound | null;
  /**
   * Where inbound records are kept until they are handled (squeak.db). Absent: a private in-memory journal, which still
   * retries within the run but does not survive a restart.
   */
  journal?: CliqInboundJournal | null;
  /**
   * Setup's ear (the Cliq setup wizard): sees every signed record first. True means setup consumed it (a setup test
   * tap, or any record while no owner is confirmed yet). `inbox` is given only when there is no two-way inbound, so
   * setup can hear the first records before an owner exists.
   */
  setup?: { onSeen(record: CliqInboxRecord): boolean; inbox?: CliqInbound["inbox"] } | null;
  /** Runs a Room task decision from a Room moment card's button (`fleet/room-moments.ts`). */
  roomMoments?: { decide(handle: number, approve: boolean): Promise<string> } | null;
  /** The last Claude plan reading, for `usage`. */
  claudeLimits?: () => ClaudeLimits | null;
  now?: () => number;
}

type Card = { target: string; label: string; turn: string };

/**
 * Squeak's Cliq bot. Cards go out through the bot's `/message` endpoint.
 * What you do in Cliq cannot reach the Mac directly, so the bot's Deluge
 * handlers post it, signed, to a Firebase relay and this polls it
 * (`inbox.ts`).
 *
 * It listens to the same `onPush` and `onQuotaAlert` as the Telegram
 * controller, so the monitor has already applied `shouldPush`, snoozes and
 * mutes, and it answers through the same replier with the same busy rules.
 */
export class CliqChannel {
  private readonly deps: CliqChannelDependencies;
  private readonly now: () => number;
  private unsubscribe: Array<() => void> = [];
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private failing = false;
  private polling = false;
  /** A record landed during a pass; run another as soon as it ends. */
  private dirty = false;
  private unwatch: (() => void) | null = null;
  private readonly journal: CliqInboundJournal;
  /** The version each Deluge piece was last heard at in this run, to notice a change. */
  private readonly heardV = new Map<string, number>();

  constructor(deps: CliqChannelDependencies) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.journal = deps.journal ?? new CliqInboundJournal(new Database(":memory:"), { now: this.now });
  }

  /** The journal, so the Pond popout can say what was not shown. */
  inboundJournal(): CliqInboundJournal {
    return this.journal;
  }

  /**
   * Cards, and — when two-way — the inbox poll. Subscribe before the monitor
   * starts, or its first push is missed.
   */
  start(): void {
    this.listen();
    const inbox = this.deps.inbound?.inbox ?? this.deps.setup?.inbox;
    if (inbox) {
      this.stopped = false;
      this.unwatch = inbox.watch?.(() => this.wake()) ?? null;
      this.schedule(0);
    }
  }

  /** A record landed (or one is expected): run a pass now, or right after the one running. */
  wake(): void {
    if (this.stopped) {
      return;
    }
    if (this.polling) {
      this.dirty = true;
      return;
    }
    this.schedule(WAKE_DEBOUNCE_MS);
  }

  /** Just the cards, without the poll timer; `pollOnce` then runs the inbox by hand. */
  listen(): void {
    this.unsubscribe.push(
      this.deps.monitor.onPush((items) => {
        void this.pushAttention(items);
      }),
      this.deps.monitor.onQuotaAlert((usage, window) => {
        if (this.deps.notify && !this.deps.notify.quota()) {
          return;
        }
        void this.post(renderQuotaAlert(usage, window, this.now()));
      }),
    );
  }

  stop(): void {
    this.stopped = true;
    this.unwatch?.();
    this.unwatch = null;
    for (const unsubscribe of this.unsubscribe) {
      unsubscribe();
    }
    this.unsubscribe = [];
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** One pass over the inbox; the timer calls it, and tests call it directly. */
  async pollOnce(): Promise<void> {
    const inbound = this.deps.inbound ?? null;
    const inbox = inbound?.inbox ?? this.deps.setup?.inbox;
    if (!inbox) {
      return;
    }
    // Journal, then claim, then handle: a record is deleted from the relay only after it is safely kept here, and leaves the
    // journal only when it was handled (or ignored with a reason). A failure keeps it for the next pass.
    await this.journal.drain(inbox, async (record) => {
      this.noticeVersion(record);
      if (this.deps.setup?.onSeen(record) || !inbound) return;
      return this.handle(record, inbound);
    });
  }

  /** A Deluge piece that now reports another version than it did: tell the Room mirror to read the history again. */
  private noticeVersion(record: CliqInboxRecord): void {
    if (record.kind === "room" || record.kind === "joined" || record.kind === "unknown" || record.kind === "op-seen")
      return;
    const piece = record.src ?? record.kind;
    const v = pieceVersionOf(record);
    const before = this.heardV.get(piece);
    this.heardV.set(piece, v);
    if (before !== undefined && before !== v) this.deps.inbound?.onVersionChange?.();
  }

  private schedule(delayMs: number): void {
    if (this.stopped) {
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.polling = true;
      this.dirty = false;
      void this.pollOnce().then(
        () => {
          this.polling = false;
          this.failing = false;
          const idle = this.unwatch ? STREAMED_POLL_MS : (this.deps.inbound?.pollIntervalMs ?? DEFAULT_POLL_MS);
          // A record kept for a retry brings the next pass forward to when it is due.
          const due = this.journal.nextDueAt();
          const retry = due === null ? idle : Math.max(1_000, due - this.now());
          this.schedule(this.dirty ? 0 : Math.min(idle, retry));
        },
        (error) => {
          this.polling = false;
          // Log a failure streak once, not every thirty seconds.
          if (!this.failing) {
            logCliqFailure("cliq inbox poll failed", error);
          }
          this.failing = true;
          this.schedule(BACKOFF_MS);
        },
      );
    }, delayMs);
  }

  private async handle(record: CliqInboxRecord, inbound: CliqInbound): Promise<Disposition> {
    // A probe of a Participation operation Squeak does not act on: noted once in the log by the inbox, nothing to handle,
    // and no dead letter (it is not a message that was lost).
    if (record.kind === "op-seen") return;
    // Signed like every record (the inbox checked), but not a card command: the Room mirror decides who may speak.
    if (record.kind === "result") {
      inbound.onResult?.(record);
      return;
    }
    if (record.kind === "room") {
      if (!inbound.onRoom) return { ignored: "the Room mirror is not set up" };
      return inbound.onRoom(record);
    }
    if (record.kind === "joined") {
      inbound.onJoined?.(record);
      return;
    }
    if (record.kind === "button" && isCardKey(record.arg)) {
      if (!inbound.onRoomCard) return { ignored: "the Room mirror is not set up" };
      return inbound.onRoomCard(record);
    }
    // A reply form opened on a Room card (not one of the push cards this Mac made): its text goes to the Room mirror.
    if (
      record.kind === "reply" &&
      record.msgid &&
      inbound.onRoomReply &&
      !this.deps.cards.getCliqCard(record.msgid) &&
      (await inbound.onRoomReply(record))
    ) {
      return;
    }
    if ((record.kind === "message" || record.kind === "button") && inbound.onLink && (await inbound.onLink(record))) {
      return;
    }
    if (record.userId !== inbound.ownerId) {
      return { ignored: "from someone who is not the owner" };
    }
    inbound.onOwnerRecord?.();
    const age = record.sentAt === null ? Number.POSITIVE_INFINITY : this.now() - record.sentAt;
    if (age > MAX_AGE_MS || age < -MAX_CLOCK_SKEW_MS) {
      await this.post("Something you sent from Cliq took over ten minutes to reach the Mac, so I did not act on it.");
      return { ignored: "took over ten minutes to reach the Mac" };
    }

    const card = record.msgid ? this.deps.cards.getCliqCard(record.msgid) : null;
    switch (record.kind) {
      case "message":
        if (card) {
          await this.answer(card, record.body, inbound);
        } else if (record.msgid) {
          await this.post("That message is not one I can answer through. Reply to a card, or tap its Reply button.");
        } else {
          await this.command(record.body, inbound);
        }
        return;
      case "reply":
        if (!card) {
          await this.post("I could not tell which card that reply was for, so I sent nothing.");
          return;
        }
        await this.answer(card, record.body, inbound);
        return;
      case "button": {
        const room = /^room:(approve|drop):(\d+)$/.exec(record.arg);
        if (room) {
          const said = this.deps.roomMoments
            ? await this.deps.roomMoments.decide(Number(room[2]), room[1] === "approve")
            : "That task is no longer waiting.";
          await this.post(said);
          return;
        }
        if (!card) {
          await this.post("That card is not one I can act on any more.");
          return;
        }
        const pick = /^pick:([A-H])$/.exec(record.arg);
        if (pick) {
          await this.answer(card, pick[1]!, inbound, pick[1]!);
        } else if (record.arg === "full") {
          await this.fullMessage(card, inbound);
        } else if (record.arg === "confirm") {
          const text = this.deps.cards.takeCliqPending(record.msgid!);
          if (text === null) {
            await this.post("That was already sent or cancelled.");
          } else {
            await this.answer(card, text, inbound);
          }
        } else if (record.arg === "cancel") {
          await this.post(
            this.deps.cards.takeCliqPending(record.msgid!) === null ? "Nothing to cancel." : "Cancelled.",
          );
        } else {
          return { ignored: "a button this version does not know" };
        }
        return;
      }
      default:
        return { ignored: "a record of an unknown kind" };
    }
  }

  private async answer(card: Card, text: string, inbound: CliqInbound, letter?: string): Promise<void> {
    if (!text.trim()) {
      return;
    }
    if (!replyMatchesTurn(inbound.replier, card.target, card.turn, "text")) {
      await this.post(
        `**${card.label}** has moved on since that card, so I sent nothing. Type *radar* to see where it is.`,
      );
      return;
    }
    const outcome = await inbound.replier.send(card.target, text, (message) => {
      void this.post(`🟣 **${card.label}** — the reply did not go through: ${message}`);
    });
    if (outcome.status === "refused" || outcome.status === "unconfirmed") {
      await this.post(outcome.reason);
      return;
    }
    // Look again now, so the turn this starts registers and its finish pushes a new card.
    void this.deps.monitor.refresh().catch(() => undefined);
    const sent = letter ? `Sent **${letter}** to **${card.label}**` : `Sent to **${card.label}**`;
    const hostLabel = inbound
      .sessions()
      .find((candidate) => candidate.hostSessionId === card.target || candidate.key === card.target)?.rules?.label;
    await this.post(deliveredText(sent, outcome, hostLabel));
  }

  private async fullMessage(card: Card, inbound: CliqInbound): Promise<void> {
    const text = inbound.replier.lastTurnText(card.target);
    if (!text) {
      await this.post("There is no finished message to show — the chat may be working again.");
      return;
    }
    const id = await this.post(`**${card.label}**\n\n${text}`, this.buttons(parseChoices(text), inbound));
    if (id) {
      this.deps.cards.setCliqCard(id, { target: card.target, label: card.label, turn: textStamp(text) });
    }
  }

  private async command(text: string, inbound: CliqInbound): Promise<void> {
    const handled = await runChatCommand(text, this.commandContext(inbound));
    if (handled) {
      if (handled.reply !== null) {
        await this.post(handled.reply);
      }
      return;
    }
    if (inbound.ask) {
      await this.converse(text, inbound);
      return;
    }
    // Loose text has no addressee: several chats may be waiting, and
    // guessing which one it was for would put words in the wrong chat.
    await this.post("To answer a chat, reply to its card or tap Reply. Type *radar* to see what is running.");
  }

  /** What a chat command needs from Cliq: the store mutes, the monitor draws the radar. */
  private commandContext(inbound: CliqInbound): ChatCommandContext {
    return {
      requireSlash: false,
      assistant: inbound.ask !== null && inbound.ask !== undefined,
      radar: async () => renderRadar(await this.deps.monitor.refresh(), this.now()),
      snooze: async (durationMs) => {
        this.deps.store.setMute("*", new Date(this.now() + durationMs).toISOString());
      },
      unmute: async () => {
        this.deps.store.clearMute("*");
      },
      usage: async () => renderUsage(await this.deps.monitor.refresh(), this.now(), this.deps.claudeLimits?.() ?? null),
      hooks: () => inbound.hookStatus(),
    };
  }

  /**
   * A question or an instruction in plain words. The assistant may mute,
   * but it never types into an agent: a `send` becomes a card naming the
   * session and the exact text, and only its Send tap — through the same
   * checks as any other card — delivers it.
   */
  private async converse(text: string, inbound: CliqInbound): Promise<void> {
    let answer: AssistantAnswer;
    try {
      answer = await inbound.ask!(text);
    } catch (error) {
      logCliqFailure("cliq assistant failed", error);
      await this.post(
        `I could not work that out (${error instanceof Error ? error.message : "error"}). Type *radar* for what is running.`,
      );
      return;
    }

    const action = answer.action;
    switch (action.type) {
      case "mute":
        this.deps.store.setMute("*", new Date(this.now() + action.minutes * 60_000).toISOString());
        break;
      case "unmute":
        this.deps.store.clearMute("*");
        break;
      case "send": {
        const session = inbound.sessions().find((candidate) => candidate.key === action.sessionKey);
        if (session) {
          await this.proposeSend(session, action.text, answer.reply, inbound);
          return;
        }
        break;
      }
      default:
        break;
    }
    await this.post(answer.reply);
  }

  private async proposeSend(session: FleetSession, text: string, reply: string, inbound: CliqInbound): Promise<void> {
    const target = replyTargetFor(session);
    const label = cardLabel(session);
    const fn = { name: CLIQ_BUTTON_FUNCTION, owner: inbound.ownerEmail };
    const id = await this.post(
      `${reply}

Send to **${label}**:
${quote(text)}`,
      [
        { label: "Send", key: "confirm", function: fn },
        { label: "Cancel", key: "cancel", function: fn },
      ],
    );
    if (!id) {
      return;
    }
    // Bound to the turn it was proposed against, like any card: if the chat
    // moves on before the tap, the send is refused rather than landing on a
    // question it was not meant for.
    this.deps.cards.setCliqCard(id, { target, label, turn: turnStamp(inbound.replier, target, "text") });
    this.deps.cards.setCliqPending(id, text);
  }

  private async pushAttention(all: AttentionItem[]): Promise<void> {
    // The card stays on the radar; only the push is held back (notify-settings.ts).
    const items = this.deps.notify ? all.filter((item) => this.deps.notify!.item(item)) : all;
    const inbound = this.deps.inbound;
    for (const item of items) {
      const target = replyTargetFor(item.session);
      let turnText: string | null = null;
      if (inbound && canReplyFromCard(item, inbound.replier)) {
        try {
          turnText = inbound.replier.lastTurnText(target);
        } catch (error) {
          // A card without buttons is still a card; never lose the push over this.
          logCliqFailure("could not read the last message for a cliq card", error);
        }
      }
      // Buttons only when the turn is known: without it a tap could not be checked against it.
      const choices = turnText ? parseChoices(turnText) : null;
      const buttons = inbound && turnText ? this.buttons(choices, inbound) : [];
      const id = await this.post(renderAttentionCard(item, this.now(), choices), buttons);
      if (id && buttons.length > 0) {
        this.deps.cards.setCliqCard(id, { target, label: cardLabel(item.session), turn: textStamp(turnText) });
      }
    }
  }

  /** A Room moment card (`fleet/room-moments.ts`); buttons need the two-way relay. */
  async pushRoomCard(
    text: string,
    buttons: Array<{ label: string; action: "approve" | "drop"; handle: number }>,
  ): Promise<void> {
    const inbound = this.deps.inbound;
    const fn = inbound ? { name: CLIQ_BUTTON_FUNCTION, owner: inbound.ownerEmail } : null;
    await this.post(
      text,
      fn ? buttons.map((b) => ({ label: b.label, key: `room:${b.action}:${b.handle}`, function: fn })) : [],
    );
  }

  private buttons(choices: ParsedChoices | null, inbound: CliqInbound): CliqButton[] {
    const fn = { name: CLIQ_BUTTON_FUNCTION, owner: inbound.ownerEmail };
    const buttons: CliqButton[] = [];
    // More letters than fit are still answerable: Reply and type the letter.
    if (choices && choices.options.length <= MAX_CHOICE_BUTTONS) {
      for (const option of choices.options) {
        const label = option.letter === choices.recommended ? `${option.letter} ★` : option.letter;
        buttons.push({ label, key: `pick:${option.letter}`, function: fn });
      }
    }
    buttons.push({ label: "Reply", key: "reply", function: fn });
    buttons.push({ label: "Full message", key: "full", function: fn });
    return buttons;
  }

  /** Never throws: a failed post is logged, and the caller carries on. */
  private async post(text: string, buttons: CliqButton[] = []): Promise<string | null> {
    try {
      return await this.deps.webhook.post(text, { buttons });
    } catch (error) {
      logCliqFailure("cliq post failed", error);
      return null;
    }
  }
}
