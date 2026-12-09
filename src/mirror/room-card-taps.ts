// Cliq Room-card tap -> RoomTasks: the one seam a tap on a Room card's button goes through, whatever the card is.
//
// A card family (the Suggested Task card today; question and Allow/Deny cards next) owns what its buttons mean. This
// module owns what every tap needs first: the button id's shape, "has this record been acted on already", "who tapped"
// (resolved to a Squeak account, never by email), "may they act in this Pond", and "say the outcome in the card's
// thread". It decides nothing about a Task: a family's `handle` is the only code that touches RoomTasks.
//
// Lives in src/mirror/ (not src/cliq/) because it names no platform: the Cliq side only turns a signed button record into
// a `CardTap` (src/cliq/cliq-mirror.ts), and Telegram or Slack could do the same.

import { decide, type PondPolicy } from "../shared/pond-policy.js";
import type { Role } from "../shared/pond-wire.js";
import { logger } from "../utils/logger.js";
import type { MirrorAccountsPort, MirrorMembersPort } from "./room-mirror.js";

/** Every Room-card button id starts with this, so a tap is told from a push card's `pick:A`, `room:approve:3`, `reply`. */
export const CARD_KEY_PREFIX = "rc";
/** Cliq keeps a button key short; ours stay well under this (a task id, a version or request id, two letters). */
export const CARD_KEY_MAX = 100;
/**
 * How old a Room-card tap may be. NOT the ten minutes a push card's tap gets (`channel.ts`): that limit exists because a
 * push card's tap acts on whatever the agent is doing now. A Room card's key names the Task and the version it was drawn
 * for, and the family refuses a tap whose card is no longer the live one, so an old tap cannot act on a changed thing. A
 * Suggested card may be tapped the next morning; seven days is the outbox's own window.
 */
export const CARD_TAP_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** Replies sent to taps already acted on, remembered so the same record (a redelivery) acts once. */
const SEEN_KEEP = 500;

/** What a button's id says: which family of card, what the button does, which Task, and which version or request. */
export interface CardKey {
  /** One letter per family of card (`s`: the Suggested Task card). */
  family: string;
  /** One or two letters (`g`, `n`, `d` for Go, New Duck, Drop). */
  action: string;
  taskId: string;
  /** The Suggestion's version, or a request id: whatever makes the card this card and not a newer one. */
  ref: string;
}

/**
 * A key part may itself hold a colon (a Task id is `task:<uuid>`), so parts are escaped: `%` → `%25`, `:` → `%3A`.
 * The family and action are this seam's own letters and never need it.
 */
export const escapePart = (part: string): string => part.replaceAll("%", "%25").replaceAll(":", "%3A");
export const unescapePart = (part: string): string => part.replaceAll("%3A", ":").replaceAll("%25", "%");

export function encodeCardKey(k: CardKey): string {
  for (const part of [k.family, k.action, k.taskId, k.ref]) {
    if (!part) throw new Error("a card key part is empty");
  }
  if (k.family.includes(":") || k.action.includes(":")) throw new Error("a card key family or action has a colon");
  const key = `${CARD_KEY_PREFIX}:${k.family}:${k.action}:${escapePart(k.taskId)}:${escapePart(k.ref)}`;
  if (key.length > CARD_KEY_MAX) throw new Error("a card key is too long for the platform");
  return key;
}

export function parseCardKey(key: string): CardKey | null {
  const parts = key.split(":");
  if (parts.length !== 5 || parts[0] !== CARD_KEY_PREFIX || key.length > CARD_KEY_MAX) return null;
  const [, family, action, taskId, ref] = parts as [string, string, string, string, string];
  return family && action && taskId && ref
    ? { family, action, taskId: unescapePart(taskId), ref: unescapePart(ref) }
    : null;
}

/** True for a button id this seam owns. */
export const isCardKey = (key: string): boolean => key.startsWith(`${CARD_KEY_PREFIX}:`);

/** Who tapped, as the Pond knows them. The family acts as this person; it never learns a platform's user id. */
export interface Tapper {
  kind: "owner" | "member";
  /** The Squeak account (`owner` for this Mac's Owner). */
  accountId: string;
  /** The Pond member id (`owner` for the Owner). */
  memberId: string;
  name: string;
  /** The Pond policy lets them make a Task. */
  canMakeTask: boolean;
  /** The Pond policy lets them start a Duck from the Room. False: their Task waits for the Owner. */
  canStart: boolean;
}

/** One card family: knows its Tasks and what its buttons do. */
export interface CardFamily {
  /** The Pond a Task is in, or null when there is no such Task (nothing can be said about it). */
  pondOf(taskId: string): string | null;
  /** The card's title, for the reply quoted in the channel when threads are off. */
  titleOf?(taskId: string): string | null;
  /**
   * Acts on a tap by `who`. Returns the words Squeak says in the card's thread, and whether anything was done. It checks
   * that the card is still the live one (`ref`) first and answers `CARD_CHANGED` (not acted) when it is not; it throws
   * only for something unexpected.
   */
  handle(tap: {
    pondId: string;
    taskId: string;
    action: string;
    ref: string;
    who: Tapper;
    /** The words a person typed (the Reply form), for an action that takes them. */
    text?: string;
  }): Promise<{ acted: boolean; reply: string }>;
}

export const CARD_CHANGED = "This changed; use the newer card.";
export const NOT_LINKED = "Connect Squeak first.";
export const NOT_A_MEMBER = "Only members of this Pond can act on cards here.";

/** One tap, as the platform side hands it over (a signed record whose button id is a card key). */
export interface CardTap {
  platform: string;
  /** The relay record's id: the same record delivered twice acts once. */
  recordId: string;
  /** The key of the button (`encodeCardKey`). */
  key: string;
  /** The outside message the button was on: the card. Null when the platform did not say. */
  messageId: string | null;
  /** Words the person typed on the card (its Reply form), for the family's typed action. */
  text?: string;
  user: { orgId: string; userId: string; name?: string; accountId?: string };
  /** When the tap was made (ms epoch); null when unknown. */
  sentAt?: number | null;
}

export type TapResult =
  | { status: "acted"; reply: string }
  | { status: "refused"; reply: string }
  | { status: "duplicate" | "ignored" };

export interface RoomCardTapsDeps {
  families: Record<string, CardFamily>;
  accounts: MirrorAccountsPort;
  members: MirrorMembersPort;
  /** The name a person was heard under (Cliq's PeopleBook), by platform user id. */
  nameOf?(platform: string, userId: string): string | null;
  ownerName(): string;
  /** True when the Pond has a mirror binding on the platform that is on. A tap in an unmirrored Pond is ignored. */
  bound(pondId: string, platform: string): boolean;
  /** Says `text` in the card's thread (or, with threads off, in the channel quoting the card). Durable like every send. */
  say(to: {
    platform: string;
    pondId: string;
    /** The tap record's id: the reply is one post however often it is asked. */
    id: string;
    cardMessageId: string | null;
    text: string;
    quote: string | null;
  }): void;
  now?(): number;
}

/** A person's policy, for what a tap needs: may they make a Task, and may they start a Duck from the Room. */
function policyFor(
  members: MirrorMembersPort,
  pondId: string,
  member: { memberId: string; role: Role },
): { canMakeTask: boolean; canStart: boolean } {
  const policy: PondPolicy = members.policyOf(pondId);
  const actor = { kind: "human" as const, memberId: member.memberId, role: member.role };
  return {
    canMakeTask: decide(actor, "make-task", { via: "room" }, policy).ok,
    canStart: member.role === "owner" || decide(actor, "start-duck", { via: "room" }, policy).ok,
  };
}

export class RoomCardTaps {
  private readonly seen = new Set<string>();
  /** One tap at a time per Task: two taps racing see each other's result, so a Suggestion is taken up once. */
  private readonly chain = new Map<string, Promise<unknown>>();

  constructor(private readonly d: RoomCardTapsDeps) {}

  /** The Pond a tap's Task is in (so the host can read the tapper's Membership first), or null. */
  pondOf(key: string): string | null {
    const k = parseCardKey(key);
    return k ? (this.d.families[k.family]?.pondOf(k.taskId) ?? null) : null;
  }

  async handle(tap: CardTap): Promise<TapResult> {
    const id = `${tap.platform}\u0000${tap.recordId}`;
    if (this.seen.has(id)) return { status: "duplicate" };
    this.seen.add(id);
    if (this.seen.size > SEEN_KEEP) this.seen.delete(this.seen.values().next().value as string);

    const key = parseCardKey(tap.key);
    const family = key ? this.d.families[key.family] : undefined;
    if (!key || !family) return { status: "ignored" };
    const pondId = family.pondOf(key.taskId);
    if (!pondId || !this.d.bound(pondId, tap.platform)) return { status: "ignored" };

    const say = (text: string): void =>
      this.d.say({
        platform: tap.platform,
        pondId,
        id: tap.recordId,
        cardMessageId: tap.messageId,
        text,
        quote: family.titleOf?.(key.taskId) ?? null,
      });
    const refuse = (reply: string): TapResult => {
      say(reply);
      return { status: "refused", reply };
    };

    const now = (this.d.now ?? Date.now)();
    if (tap.sentAt && now - tap.sentAt > CARD_TAP_MAX_AGE_MS) return refuse(CARD_CHANGED);

    const who = this.tapper(tap, pondId);
    if ("refusal" in who) return refuse(who.refusal);

    const previous = this.chain.get(key.taskId) ?? Promise.resolve();
    const run = previous.then(async (): Promise<TapResult> => {
      try {
        const outcome = await family.handle({
          pondId,
          taskId: key.taskId,
          action: key.action,
          ref: key.ref,
          who: who.tapper,
          ...(tap.text ? { text: tap.text } : {}),
        });
        say(outcome.reply);
        return { status: outcome.acted ? "acted" : "refused", reply: outcome.reply };
      } catch (error) {
        logger.warn("room card tap failed", { error: error instanceof Error ? error.message : String(error) });
        return refuse("That did not go through.");
      }
    });
    this.chain.set(
      key.taskId,
      run.finally(() => {
        if (this.chain.get(key.taskId) === run) this.chain.delete(key.taskId);
      }),
    );
    return run;
  }

  /** Who the platform user is in this Pond: the owner, a linked Member, or a refusal with the words to say. */
  private tapper(tap: CardTap, pondId: string): { tapper: Tapper } | { refusal: string } {
    const accountId = this.d.accounts.accountOf(tap.platform, tap.user.orgId, tap.user.userId) ?? tap.user.accountId;
    if (!accountId) return { refusal: NOT_LINKED };
    const member = this.d.members.memberOf(pondId, accountId);
    if (!member) return { refusal: NOT_A_MEMBER };
    const owner = member.role === "owner";
    const name =
      tap.user.name?.trim() ||
      this.d.nameOf?.(tap.platform, tap.user.userId) ||
      (accountId === "owner" ? this.d.ownerName() : "A Member");
    return {
      tapper: {
        kind: owner ? "owner" : "member",
        accountId,
        memberId: member.memberId,
        name,
        ...policyFor(this.d.members, pondId, member),
      },
    };
  }
}
