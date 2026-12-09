import { logger } from "../utils/logger.js";
import { registerSecret } from "../utils/log-redact.js";
import { DEFAULT_POLICY } from "../shared/pond-policy.js";
import {
  MIRROR_ID_PREFIX,
  RoomMirror,
  TASK_CARD_ID_PREFIX,
  type MirrorInboundResult,
  type RoomMirrorOptions,
} from "../mirror/room-mirror.js";
import { taskStartText } from "../mirror/task-card-text.js";
import type { MirrorAdapter } from "../mirror/mirror-types.js";
import type { MirrorStore } from "../mirror/mirror-store.js";
import {
  BridgeError,
  CliqBridge,
  RelayResultTransport,
  ResultWaiter,
  botNameFrom,
  incomingUrlFrom,
  parseBridgeResult,
  type BridgeTransport,
} from "./cliq-bridge.js";
import { canonicalMessageId } from "./inbox.js";
import { CliqMirrorAdapter, EchoGuard, PeopleBook, cliqTarget, parseCliqTarget } from "./cliq-mirror-adapter.js";
import { CLIQ_BUTTON_FUNCTION } from "./channel.js";
import { CliqReconciler } from "./cliq-reconcile.js";
import { markdownToCliq } from "./client.js";
import { RoomCardTaps, type CardTap } from "../mirror/room-card-taps.js";
import { askFamily, ASK_FAMILY, ASK_TYPED, parseAskPostId, type AsksPort } from "../mirror/ask-card.js";
import { encodeCardKey } from "../mirror/room-card-taps.js";
import { suggestionFamily, SUGGESTION_FAMILY, type SuggestionsPort } from "../mirror/suggestion-card.js";

export const CLIQ_PLATFORM = "cliq";
/**
 * A channel message (new, edited or deleted, in the channel or a thread) older than this when it reaches the Mac is not
 * posted into the Room. Seven days: a Mac that was offline catches up on what was said meanwhile, in Cliq's send order,
 * each post keeping the time it was sent. Button taps, card replies and the Connect "Was this you?" answer keep their own
 * ten-minute limit (`channel.ts`): an old tap must never act. Replays stay refused by the signature (`cliq_seen`, kept
 * longer than this) and by the post id made from the Cliq message id.
 */
export const ROOM_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const MAX_CLOCK_SKEW_MS = 2 * 60_000;

/** One message of a mirrored channel, as the Participation handler's record carried it to the Mac. */
export interface CliqRoomMessage {
  chatId: string;
  messageId: string;
  replyToId?: string | null;
  orgId: string;
  userId: string;
  name: string;
  text: string;
  sentAt?: number | null;
  /** `edited`: new text for a message heard before. `deleted`: it is gone. Absent: a new message. */
  action?: "edited" | "deleted";
  /** The Squeak account this user is linked to (the daemon looked it up on the relay); never the owner's. */
  accountId?: string;
  /** Set when the message is inside a Cliq thread: `chatId` is then the thread's chat. */
  thread?: { parentChatId: string; title: string };
}

/** How many of a Pond's newest mirrored posts a thread opened in Cliq is matched against by title. */
const THREAD_MATCH_WINDOW = 60;
const THREAD_TITLE_MIN = 3;

const squash = (s: string): string =>
  s
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** An ignored message's reason that is not a loss (Squeak's own post coming back): logged, never a dead letter. */
export const OWN_POST = "our own post";
export const OWN_MESSAGE = "our own message";

export type CliqRoomResult =
  | MirrorInboundResult
  | { ok: false; reason: "ignored"; message: string }
  /** An Owner message that may be the echo of a post still going out: not decided yet, ask again shortly. */
  | { ok: false; reason: "retry"; message: string };

export interface CliqMirrorServiceOptions {
  store: MirrorStore;
  mirror: Pick<RoomMirror, "receive" | "edit" | "remove">;
  /** The Owner's own connection posts, expected back as echoes (dropped). */
  echoes?: Pick<EchoGuard, "isOwn" | "inFlight">;
  /** Who has spoken in the channel, by name, so a Room @mention can become a real Cliq mention. */
  people?: Pick<PeopleBook, "remember" | "nameOf">;
  /** A Room post by id (a thread's root is read to match its title). */
  postById(id: string): { text: string } | null;
  /** The Zoho user id (zuid) of the Owner: the only person heard from Cliq in this step (SQUEAK_CLIQ_OWNER_ID). */
  ownerId: string;
  now?: () => number;
}

/**
 * Cliq's inbound side of the Room mirror: finds the Pond by the channel's chat id, drops what is not a person's new
 * message, and hands the rest to the mirror. Owner-only: `accountOf` knows one account, the Owner.
 */
export class CliqMirrorService {
  private readonly now: () => number;
  private readonly unlinkedLogged = new Set<string>();

  constructor(private readonly o: CliqMirrorServiceOptions) {
    this.now = o.now ?? Date.now;
  }

  /** The pond a Cliq chat is bound to, or null. */
  pondOfChat(chatId: string): string | null {
    for (const b of this.o.store.listBindings(CLIQ_PLATFORM)) {
      if (!b.enabled) continue;
      try {
        if (parseCliqTarget(b.target).chatId === chatId) return b.pondId;
      } catch {
        // a binding written by hand with no chat id: it can post, not hear
      }
    }
    return null;
  }

  /** The mirror's account lookup: the Owner's Zoho user id is the one account; anyone else is not linked. */
  accountOf(_platform: string, _orgId: string, userId: string): string | null {
    if (userId === this.o.ownerId) return "owner";
    if (!this.unlinkedLogged.has(userId)) {
      this.unlinkedLogged.add(userId);
      logger.info("cliq mirror: a message from someone who is not linked was not posted", {});
    }
    return null;
  }

  /**
   * The Room post a Cliq thread hangs from. A thread already known (the Room started it, or an earlier message of it
   * arrived) is by its chat id. A new one is matched by its title, which Cliq sets to the text of the message the thread
   * was opened on, against the Pond's newest mirrored posts: the newest match wins, and the pair is kept. Null when
   * nothing matches (the thread was opened on a message the Room never saw): the message then goes to the main Room.
   */
  private rootOfThread(pondId: string, threadChatId: string, title: string): string | null {
    const known = this.o.store.threadByChat(CLIQ_PLATFORM, pondId, threadChatId);
    if (known) return known.rootPostId;
    const want = squash(title);
    if (want.length < THREAD_TITLE_MIN) return null;
    for (const c of this.o.store.recentMessages(CLIQ_PLATFORM, pondId, THREAD_MATCH_WINDOW)) {
      const taken = this.o.store.threadByRoot(CLIQ_PLATFORM, pondId, c.postId);
      if (taken?.threadChatId && taken.threadChatId !== threadChatId) continue;
      const post = this.o.postById(c.postId);
      if (!post) continue;
      const have = squash(markdownToCliq(post.text));
      if (!have || !(have.startsWith(want) || want.startsWith(have))) continue;
      this.o.store.setThread(CLIQ_PLATFORM, pondId, c.postId, c.externalId, threadChatId);
      return c.postId;
    }
    return null;
  }

  /** An edit or a delete of a message that came from Cliq: the same Room post follows it. */
  private change(m: CliqRoomMessage, pondId: string): CliqRoomResult {
    const base = {
      platform: CLIQ_PLATFORM,
      pondId,
      externalMessageId: m.messageId,
      externalUser: {
        orgId: m.orgId,
        userId: m.userId,
        name: m.name || "Cliq",
        ...(m.accountId && m.userId !== this.o.ownerId ? { accountId: m.accountId } : {}),
      },
    };
    if (m.action === "deleted") return this.o.mirror.remove({ ...base });
    return this.o.mirror.edit({ ...base, text: this.mentionsToRoom(m.text) });
  }

  /** Cliq's `{@<user id>}` mention becomes the Room's `@Name` for a person heard in the channel; Duck `@names` are plain text already. */
  private mentionsToRoom(text: string): string {
    return text.replace(/\{@([A-Za-z0-9_.-]+)\}/g, (_all, id: string) => {
      const name = this.o.people?.nameOf(id);
      return name ? `@${name}` : "@someone";
    });
  }

  receive(m: CliqRoomMessage): CliqRoomResult {
    const ignored = (message: string): CliqRoomResult => ({ ok: false, reason: "ignored", message });
    if (!m.userId || !m.messageId || !m.chatId || (m.text.trim() === "" && m.action !== "deleted"))
      return ignored("not a person's message");
    if (m.sentAt) {
      const age = this.now() - m.sentAt;
      if (age > ROOM_MAX_AGE_MS || age < -MAX_CLOCK_SKEW_MS) return ignored("too old");
    }
    const pondId = this.pondOfChat(m.thread ? m.thread.parentChatId : m.chatId);
    if (!pondId) return ignored("this channel is not mirrored");
    if (m.name && (m.userId === this.o.ownerId || m.accountId)) this.o.people?.remember(m.name, m.userId);
    // A message Squeak posted itself, should Cliq ever report it back: its id is one we stored when sending.
    const known = this.o.store.postIdOf(CLIQ_PLATFORM, pondId, m.messageId);
    if (known && !known.startsWith(MIRROR_ID_PREFIX)) return ignored(OWN_MESSAGE);
    // The Owner's own post through the connection comes back as their message: it is already in the Room. Known by the
    // id Cliq answered with, never by its words. The echo can beat that answer: while an Owner post is still going out,
    // an Owner message that is not yet known is held (asked again), so identical words are never eaten.
    if (m.userId === this.o.ownerId && !m.action) {
      if (this.o.echoes?.isOwn(m.messageId)) return ignored(OWN_POST);
      if (!known && (this.o.echoes?.inFlight() ?? 0) > 0)
        return { ok: false, reason: "retry", message: "an Owner post is still going out" };
    }
    if (m.action) return this.change(m, pondId);
    let root = m.thread ? this.rootOfThread(pondId, m.chatId, m.thread.title) : null;
    // Quote-reply (Cliq's hover Reply): posted top-level, carrying the replied-to message id. When that message is one the
    // Room has, it is a reply in that post's thread, like a reply in a Cliq thread; otherwise a normal post.
    if (!m.thread && m.replyToId) root = this.o.store.postIdOf(CLIQ_PLATFORM, pondId, m.replyToId);
    return this.o.mirror.receive({
      platform: CLIQ_PLATFORM,
      pondId,
      externalMessageId: m.messageId,
      externalUser: {
        orgId: m.orgId,
        userId: m.userId,
        name: m.name || "Cliq",
        ...(m.accountId && m.userId !== this.o.ownerId ? { accountId: m.accountId } : {}),
      },
      text: this.mentionsToRoom(m.text),
      ...(m.replyToId ? { replyToExternalId: m.replyToId } : {}),
      ...(root ? { threadRootPostId: root } : {}),
      ...(m.sentAt ? { sentAt: m.sentAt } : {}),
    });
  }
}

export interface CliqMirrorEnv {
  webhookUrl: string;
  secret: string;
  ownerId: string;
  /** The owner's email: Cliq wants it on the card buttons' function (`squeakbutton`). Absent: cards go without buttons. */
  ownerEmail?: string | undefined;
  /** A public https picture for Duck lines that carry none. */
  image?: string | undefined;
}

export interface CliqMirrorParts {
  bridge: CliqBridge;
  adapter: CliqMirrorAdapter;
  waiter: ResultWaiter;
  botName: string;
  echoes: EchoGuard;
  people: PeopleBook;
}

/** The bridge and adapter for a Mac's Cliq settings. Never touches the network until a command runs. */
export function buildCliqMirrorParts(
  env: CliqMirrorEnv,
  deps: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; transport?: BridgeTransport } = {},
): CliqMirrorParts {
  const url = incomingUrlFrom(env.webhookUrl);
  // The direct REST post carries the webhook token in its URL: never let it reach a log.
  registerSecret(url.searchParams.get("zapikey"));
  const waiter = new ResultWaiter();
  const transport = deps.transport ?? new RelayResultTransport(url, waiter, deps.fetch);
  const bridge = new CliqBridge({ secret: env.secret, transport });
  const echoes = new EchoGuard();
  const people = new PeopleBook();
  const adapter = new CliqMirrorAdapter({
    bridge,
    echoes,
    people,
    ...(env.image ? { defaultImage: env.image } : {}),
    direct: {
      webhookUrl: env.webhookUrl,
      botName: botNameFrom(env.webhookUrl),
      ...(env.ownerEmail ? { buttonFunction: { name: CLIQ_BUTTON_FUNCTION, owner: env.ownerEmail } } : {}),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    },
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
  });
  return { bridge, adapter, waiter, botName: botNameFrom(env.webhookUrl), echoes, people };
}

export interface StartCliqMirrorDeps {
  env: CliqMirrorEnv;
  store: MirrorStore;
  /** The Room and what the mirror's feed rule reads, from the host's graph. */
  room: RoomMirrorOptions["room"];
  feed: RoomMirrorOptions["feed"];
  postById: RoomMirrorOptions["postById"];
  duckImageUrl?: RoomMirrorOptions["duckImageUrl"];
  personAvatarUrl?: RoomMirrorOptions["personAvatarUrl"];
  taskCards?: RoomMirrorOptions["taskCards"];
  adapter?: MirrorAdapter;
  fetch?: typeof fetch;
  /** Who a linked account is in a Pond. Absent: the Owner only. */
  members?: RoomMirrorOptions["members"];
  /** Whether a bound channel has threads on, as setup learned it. Absent: yes. */
  threadsOn?: RoomMirrorOptions["threadsOn"];
  /** The Suggested Task card's Task side (RoomTasks): its buttons act through it. Absent: no Suggested card, no taps. */
  suggestions?: SuggestionsPort;
  /** The question and Allow / Deny cards' Task side (RoomTasks). Absent: no ask cards, no taps on them. */
  asks?: AsksPort;
  /** The Owner's name as the Room has it, for "Started by <name>" when Cliq did not say. */
  ownerName?: () => string;
  /** Read Cliq's history at start and every ten minutes (the host sets it; a test leaves it off and calls `reconciler.trigger`). */
  reconcile?: boolean;
}

export interface RunningCliqMirror {
  service: CliqMirrorService;
  /** A tap on a Room card's button (the daemon forwarded the signed record). */
  taps: RoomCardTaps;
  /** The Room card a Cliq message is (the Pond and post it was sent as), or null: the reply form's message is found by it. */
  cardOf(messageId: string): { pondId: string; postId: string } | null;
  waiter: ResultWaiter;
  /** Reads Cliq's history and imports what the Room missed; also the hook outbound reconcile hangs off (`onReconcile`). */
  reconciler: CliqReconciler;
  stop(): void;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The host's side of `POST /native/mirror/inbound`: what the daemon forwarded from a signed relay record. */
export function handleMirrorInbound(
  running: RunningCliqMirror,
  body: Record<string, unknown>,
): Record<string, unknown> {
  // The daemon asking whether a mirror is running at all (Room in Cliq setup): any answer says yes.
  if (body.kind === "status") return { ok: true, running: true };
  // The daemon heard a Deluge piece change version: read the history again (the new handler can read what the old one could not).
  if (body.kind === "reconcile") {
    void running.reconciler.trigger("version").catch(() => undefined);
    return { ok: true };
  }
  if (body.kind === "result") {
    try {
      running.waiter.deliver(str(body.cmdId), parseBridgeResult(str(body.body)));
      return { ok: true };
    } catch {
      return { ok: false, reason: "ignored" };
    }
  }
  const sentAt = typeof body.sentAt === "number" ? body.sentAt : null;
  const result = running.service.receive({
    chatId: str(body.chatId),
    messageId: str(body.messageId),
    replyToId: str(body.replyToId) || null,
    orgId: str(body.orgId),
    userId: str(body.userId),
    name: str(body.name),
    text: str(body.text),
    sentAt,
    ...(body.action === "edited" || body.action === "deleted" ? { action: body.action } : {}),
    ...(str(body.accountId) ? { accountId: str(body.accountId) } : {}),
    ...(body.chatType === "thread" ? { thread: { parentChatId: str(body.parentChatId), title: str(body.title) } } : {}),
  });
  return result.ok
    ? { ok: true, duplicate: result.duplicate }
    : { ok: false, reason: result.reason, message: result.message };
}

/** A forwarded Room-card button tap (`kind: "tap"`), handed to the one seam. The answer says what happened, nothing more. */
export async function handleMirrorTap(
  running: Pick<RunningCliqMirror, "taps" | "cardOf">,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const found = tapKey(running, body);
  if (!found) return { ok: false, reason: "not-a-card" };
  const tap: CardTap = {
    platform: CLIQ_PLATFORM,
    recordId: str(body.recordId),
    key: found.key,
    ...(found.text ? { text: found.text } : {}),
    messageId: canonicalMessageId(str(body.messageId)),
    user: {
      orgId: str(body.orgId),
      userId: str(body.userId),
      ...(str(body.name) ? { name: str(body.name) } : {}),
      ...(str(body.accountId) ? { accountId: str(body.accountId) } : {}),
    },
    sentAt: typeof body.sentAt === "number" ? body.sentAt : null,
  };
  if (!tap.recordId || !tap.key) return { ok: false, reason: "ignored" };
  const result = await running.taps.handle(tap);
  return { ok: result.status === "acted", status: result.status };
}

/**
 * The key a forwarded record acts under. A button tap carries its own. A reply form's text (`card-reply`) carries only the
 * message the form was opened on: when that message is a question card, the text is a typed answer to its request.
 */
function tapKey(
  running: Pick<RunningCliqMirror, "cardOf">,
  body: Record<string, unknown>,
): { key: string; text?: string } | null {
  if (body.kind === "tap") return { key: str(body.key) };
  if (body.kind !== "card-reply") return null;
  const card = running.cardOf(canonicalMessageId(str(body.messageId)) ?? "");
  const ask = card ? parseAskPostId(card.postId) : null;
  return ask
    ? {
        key: encodeCardKey({ family: ASK_FAMILY, action: ASK_TYPED, taskId: ask.taskId, ref: ask.requestId }),
        text: str(body.text),
      }
    : null;
}

/** The Pond a forwarded tap's Task is in, so the host can read the tapper's Membership before the tap is handled. */
export function pondOfTap(
  running: Pick<RunningCliqMirror, "taps" | "cardOf">,
  body: Record<string, unknown>,
): string | null {
  const found = tapKey(running, body);
  return found ? running.taps.pondOf(found.key) : null;
}

/** The Room's pond id of a forwarded `room` record, or null: the host reads membership for it before the message is heard. */
export function pondOfInbound(running: RunningCliqMirror, body: Record<string, unknown>): string | null {
  if (body.kind !== "room") return null;
  const thread = body.chatType === "thread";
  return running.service.pondOfChat(str(thread ? body.parentChatId : body.chatId));
}

/**
 * Starts the Cliq mirror when Cliq's two-way settings are present (the caller checks). A Pond is mirrored only once it
 * is bound (`squeak cliq-mirror bind`, or Room in Cliq in the Mac app); the mirror reads bindings per post, so linking a
 * Pond needs no host restart. An install with no Cliq settings never gets here.
 */
export function startCliqMirror(d: StartCliqMirrorDeps): RunningCliqMirror | null {
  const parts = buildCliqMirrorParts(d.env, d.fetch ? { fetch: d.fetch } : {});
  // The mirror asks `accounts` and the service asks the mirror: one reference closes the loop.
  const link: { service: CliqMirrorService | null } = { service: null };
  const members: RoomMirrorOptions["members"] = d.members ?? {
    // Owner-only: the Owner is the one Member heard from Cliq, with the policy a Pond starts with.
    memberOf: (_pond, account) => (account === "owner" ? { memberId: "owner", role: "owner" } : null),
    policyOf: () => DEFAULT_POLICY,
  };
  const accounts: RoomMirrorOptions["accounts"] = {
    accountOf: (p, org, user) => link.service?.accountOf(p, org, user) ?? null,
  };
  // The Suggested card reads the Suggestion through the Task cards port: one feed, one projection.
  const taskCards: RoomMirrorOptions["taskCards"] | undefined = d.taskCards
    ? {
        ...d.taskCards,
        ...(d.suggestions
          ? { suggestion: (id) => d.suggestions!.live(id), suggestionOutcome: (id) => d.suggestions!.outcome(id) }
          : {}),
        ...(d.asks ? { ask: (id) => d.asks!.live(id), askResolved: (id, rid) => d.asks!.resolved(id, rid) } : {}),
      }
    : undefined;
  const mirror = new RoomMirror({
    room: d.room,
    feed: d.feed,
    store: d.store,
    adapters: [d.adapter ?? parts.adapter],
    members,
    accounts,
    postById: d.postById,
    ...(d.duckImageUrl ? { duckImageUrl: d.duckImageUrl } : {}),
    ...(d.personAvatarUrl ? { personAvatarUrl: d.personAvatarUrl } : {}),
    ...(taskCards ? { taskCards } : {}),
    ...(d.threadsOn ? { threadsOn: d.threadsOn } : {}),
  });
  const service = new CliqMirrorService({
    store: d.store,
    mirror,
    ownerId: d.env.ownerId,
    // A Task's "On it:" line is no Room post: its text is the card's, so a thread opened on it matches by title.
    postById: (id) => {
      const card = /^task:[^#]+$/.test(id) ? d.taskCards?.card(id.slice(TASK_CARD_ID_PREFIX.length)) : null;
      return card ? { text: taskStartText(card) } : d.postById(id);
    },
    echoes: parts.echoes,
    people: parts.people,
  });
  link.service = service;
  // Every Room-card button comes through this one seam (docs/cliq.md "Room cards"); the families own what a button means.
  const taps = new RoomCardTaps({
    families: {
      ...(d.suggestions ? { [SUGGESTION_FAMILY]: suggestionFamily(d.suggestions) } : {}),
      ...(d.asks ? { [ASK_FAMILY]: askFamily(d.asks) } : {}),
    },
    accounts,
    members,
    nameOf: (_platform, userId) => parts.people.nameOf(userId),
    ownerName: d.ownerName ?? (() => "The owner"),
    bound: (pondId, platform) => d.store.getBinding(pondId, platform)?.enabled === true,
    say: (to) => mirror.say(to),
  });
  const stopMirror = mirror.start();
  const reconciler = new CliqReconciler({
    bridge: parts.bridge,
    store: d.store,
    service,
    echoes: parts.echoes,
    ownerId: d.env.ownerId,
  });
  // Only the host asks for the timer (`reconcile`): a test that starts a mirror never reads Cliq's history unasked.
  const stopReconcile = d.reconcile ? reconciler.start() : () => undefined;
  const stop = (): void => {
    stopReconcile();
    stopMirror();
  };
  logger.info("cliq room mirror on", { bound: d.store.listBindings(CLIQ_PLATFORM).length });
  const cardOf = (messageId: string): { pondId: string; postId: string } | null =>
    d.store.cardOfMessage(CLIQ_PLATFORM, messageId);
  return { service, taps, cardOf, waiter: parts.waiter, reconciler, stop };
}

/**
 * `squeak cliq-mirror bind <pondId>`: makes the Pond's private channel through the bridge and records the binding.

 */
export async function bindCliqMirror(
  pondId: string,
  pondName: string,
  d: { bridge: Pick<CliqBridge, "run">; store: MirrorStore },
): Promise<{ unique: string; chatId: string; threads: boolean | null; botAdded: boolean | null }> {
  const created = await d.bridge.run("create-channel", {
    name: `Squeak ${pondName}`.slice(0, 50),
    description: `The Room of ${pondName}, mirrored by Squeak.`,
  });
  if (!created.chatId || !created.uniqueName) throw new BridgeError("Cliq did not say which channel it made");
  d.store.setBinding({
    pondId,
    platform: CLIQ_PLATFORM,
    target: cliqTarget(created.uniqueName, created.chatId),
    enabled: true,
  });
  return {
    unique: created.uniqueName,
    chatId: created.chatId,
    threads: created.threads ?? null,
    botAdded: created.botAdded ?? null,
  };
}
