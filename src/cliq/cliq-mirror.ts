import { logger } from "../utils/logger.js";
import { registerSecret } from "../utils/log-redact.js";
import { DEFAULT_POLICY } from "../shared/pond-policy.js";
import {
  MIRROR_ID_PREFIX,
  RoomMirror,
  type MirrorRoomPort,
  TASK_CARD_ID_PREFIX,
  type MirrorInboundResult,
  type RoomMirrorOptions,
} from "../mirror/room-mirror.js";
import { taskStartText } from "../mirror/task-card-text.js";
import {
  DT_POST_PREFIX,
  DT_ASK_PREFIX,
  DuckThreadMirror,
  mergeAsks,
  type DuckThreadPort,
} from "../mirror/duck-thread-mirror.js";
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
import {
  CliqMirrorAdapter,
  EchoGuard,
  PeopleBook,
  cliqTarget,
  parseCliqTarget,
  type PeopleBookOptions,
} from "./cliq-mirror-adapter.js";
import { CLIQ_BUTTON_FUNCTION } from "./channel.js";
import { CliqStore } from "./cliq-store.js";
import { CliqReconciler } from "./cliq-reconcile.js";
import type { HandlerContract } from "./handler-contract.js";
import { markdownToCliq } from "./client.js";
import { RoomCardTaps, type CardTap } from "../mirror/room-card-taps.js";
import { askFamily, ASK_FAMILY, ASK_TYPED, parseAskPostId, type AsksPort } from "../mirror/ask-card.js";
import { encodeCardKey } from "../mirror/room-card-taps.js";
import {
  controlFamily,
  CONTROL_CHANGES_TYPED,
  CONTROL_REROUTE_TYPED,
  CONTROL_FAMILY,
  parseControlPostId,
  type ControlsPort,
} from "../mirror/task-control-card.js";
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
  /** The handler cut a very long message at the relay's size limit: the Room post says so. */
  truncated?: boolean;
  /** `edited`: new text for a message heard before. `deleted`: it is gone. Absent: a new message. */
  action?: "edited" | "deleted";
  /** The Squeak account this user is linked to (the daemon looked it up on the relay); never the owner's. */
  accountId?: string;
  /** Set when the message is inside a Cliq thread: `chatId` is then the thread's chat. */
  thread?: {
    parentChatId: string;
    title: string;
    /** The channel message the thread was opened on, when Cliq said (a thread's record or its history rows carry it). */
    parentMessageId?: string;
  };
}

/** How many of a Pond's newest mirrored posts a thread opened in Cliq is matched against by title (the last fallback). */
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

/** What a Room post says after a Cliq message the handler had to cut (the first 4000 characters are all that came). */
export const CUT_NOTE = " \u2026 (cut in Cliq)";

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
  /** A Room post by id (a thread's root is read to match its title; a quote-reply finds its thread's root; an Owner's edit finds its author). */
  postById(id: string): {
    text: string;
    threadOf?: string | null;
    authorKind?: string;
    authorId?: string | null;
    deletedAt?: number | null;
  } | null;
  /** The Room's own edit and delete, for an Owner's change in Cliq of a post the Room sent as them. */
  room?: Pick<MirrorRoomPort, "editPost" | "deletePost">;
  /** The Duck-thread feed's inbound side: a reply in a thread that is a Duck's thread is a turn on that Duck. */
  duckThreads?: Pick<DuckThreadMirror, "inbound">;
  duckOfEntry?(pondId: string, itemId: string): string | null;
  taskPostId?(taskId: string): string | null;
  personNameOf?(pondId: string, userId: string): string | null;
  /** Prepare the person's current Pond identity, for either live ingress or history. */
  preparePerson?(pondId: string, message: CliqRoomMessage): Promise<CliqRoomMessage>;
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
   * arrived) is by its chat id. A new one is told by the id of the message it was opened on (`parentMessageId`: Cliq's
   * own record of it, from the thread's record or its history), looked up among the threads and posts the mirror sent. Only
   * a thread with no parent id is matched by its title (which Cliq sets to the text of that message) against the Pond's
   * newest mirrored posts, the last fallback. The pair is kept. Null when nothing matches (the thread was opened on a
   * message the Room never saw): the message then goes to the main Room.
   */
  private rootOfThread(
    pondId: string,
    threadChatId: string,
    title: string,
    parentMessageId: string | undefined,
  ): string | null {
    const known = this.o.store.threadByChat(CLIQ_PLATFORM, pondId, threadChatId);
    if (known) return known.rootPostId;
    const parent = parentMessageId ? canonicalMessageId(parentMessageId) : null;
    if (parent) {
      const opened = this.o.store.threadByExternalRoot(CLIQ_PLATFORM, pondId, parent);
      if (opened) {
        this.o.store.setThread(CLIQ_PLATFORM, pondId, opened.rootPostId, opened.externalRootId, threadChatId);
        return opened.rootPostId;
      }
      const post = this.o.store.postIdOf(CLIQ_PLATFORM, pondId, parent);
      if (post) {
        const root = this.rootOfPost(post);
        this.o.store.setThread(CLIQ_PLATFORM, pondId, root, parent, threadChatId);
        return root;
      }
      return null;
    }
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

  /** A post's thread root: a reply in a thread is in its root's thread, a post that is not a reply is its own root. */
  private rootOfPost(postId: string): string {
    return this.o.postById(postId)?.threadOf || postId;
  }

  /**
   * An Owner's edit or delete in Cliq of a message the Room sent as them: the same Room post follows it, through the Room's
   * own edit and delete (the same as a Mac edit). The Room's refusal comes back as it said it (a dead letter with the reason).
   * Null: not a Room post of the Owner's (a card, a Duck's line, a Duck-thread entry): nothing for the Room to change.
   */
  private ownPostChange(m: CliqRoomMessage, postId: string, pondId: string): CliqRoomResult | null {
    const row = this.o.postById(postId);
    const mine = row && row.authorKind === "person" && (row.authorId ?? "owner") === "owner";
    if (!row || !mine || !this.o.room) return null;
    if (row.deletedAt != null) return { ok: true, postId, duplicate: true };
    const actor = { kind: "person" as const, id: "owner" };
    try {
      if (m.action === "deleted") this.o.room.deletePost(postId, actor);
      else this.o.room.editPost(postId, actor, this.textOf(m, pondId));
      return { ok: true, postId, duplicate: false };
    } catch (error) {
      return { ok: false, reason: "rejected", message: error instanceof Error ? error.message : String(error) };
    }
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
    return this.o.mirror.edit({ ...base, text: this.textOf(m, pondId) });
  }

  /** A cut message says so, so the Room never shows half a message as if it were whole. */
  private textOf(m: CliqRoomMessage, pondId: string): string {
    const text = this.mentionsToRoom(m.text, pondId);
    return m.truncated ? `${text}${CUT_NOTE}` : text;
  }

  /** Cliq's `{@<user id>}` mention becomes the Room's `@Name` for a person heard in the channel; Duck `@names` are plain text already. */
  private mentionsToRoom(text: string, pondId: string): string {
    return text.replace(/\{@([A-Za-z0-9_.-]+)\}/g, (_all, id: string) => {
      const name = this.o.personNameOf?.(pondId, id) ?? this.o.people?.nameOf(id);
      return name ? `@${name}` : "@someone";
    });
  }

  async receive(m: CliqRoomMessage): Promise<CliqRoomResult> {
    const ignored = (message: string): CliqRoomResult => ({ ok: false, reason: "ignored", message });
    if (!m.userId || !m.messageId || !m.chatId || (m.text.trim() === "" && m.action !== "deleted"))
      return ignored("not a person's message");
    if (m.sentAt) {
      const age = this.now() - m.sentAt;
      if (age > ROOM_MAX_AGE_MS || age < -MAX_CLOCK_SKEW_MS) return ignored("too old");
    }
    const pondId = this.pondOfChat(m.thread ? m.thread.parentChatId : m.chatId);
    if (!pondId) return ignored("this channel is not mirrored");
    if (this.o.preparePerson) m = await this.o.preparePerson(pondId, m);
    // A message Squeak posted itself, should Cliq ever report it back: its id is one we stored when sending.
    const known = this.o.store.postIdOf(CLIQ_PLATFORM, pondId, m.messageId);
    if (known && !known.startsWith(MIRROR_ID_PREFIX)) {
      if (m.action && m.userId === this.o.ownerId) {
        const applied = this.ownPostChange(m, known, pondId);
        if (applied) return applied;
      }
      return ignored(OWN_MESSAGE);
    }
    // The Owner's own post through the connection comes back as their message: it is already in the Room. Known by the
    // id Cliq answered with, never by its words. The echo can beat that answer: while an Owner post is still going out,
    // an Owner message that is not yet known is held (asked again), so identical words are never eaten.
    if (m.userId === this.o.ownerId && !m.action) {
      if (this.o.echoes?.isOwn(m.messageId)) return ignored(OWN_POST);
      if (!known && (this.o.echoes?.inFlight() ?? 0) > 0)
        return { ok: false, reason: "retry", message: "an Owner post is still going out" };
    }
    if (m.action) return this.change(m, pondId);
    const replyToId = m.replyToId ? canonicalMessageId(m.replyToId) : null;
    const quoted = replyToId ? this.o.store.postIdOf(CLIQ_PLATFORM, pondId, replyToId) : null;
    const root = m.thread
      ? this.rootOfThread(pondId, m.chatId, m.thread.title, m.thread.parentMessageId)
      : quoted && this.rootOfPost(quoted);
    const quotedDuckId = quoted?.startsWith(DT_POST_PREFIX)
      ? this.o.duckOfEntry?.(pondId, quoted.slice(DT_POST_PREFIX.length))
      : null;
    if (quoted?.startsWith(DT_POST_PREFIX) && !quotedDuckId)
      return { ok: false, reason: "rejected", message: "That Duck thread entry is no longer available." };
    const externalUser = {
      orgId: m.orgId,
      userId: m.userId,
      name: m.name || "Cliq",
      ...(m.accountId && m.userId !== this.o.ownerId ? { accountId: m.accountId } : {}),
    };
    const askTaskId = quoted ? askTaskOfPost(quoted) : null;
    const askDuck = askTaskId?.startsWith(DT_ASK_PREFIX) ? askTaskId.slice(DT_ASK_PREFIX.length) : null;
    const quotedDuck = quotedDuckId || askDuck;
    const quotedTaskId = quoted && taskOfPost(quoted);
    if ((quotedDuck || (root && !quotedTaskId)) && this.o.duckThreads) {
      const turn = await this.o.duckThreads.inbound({
        platform: CLIQ_PLATFORM,
        pondId,
        rootPostId: root ?? "",
        ...(quotedDuck ? { quotedDuckId: quotedDuck } : {}),
        externalMessageId: m.messageId,
        externalUser,
        text: this.textOf(m, pondId),
      });
      if (turn) {
        if (turn.ok && m.name && (m.userId === this.o.ownerId || m.accountId))
          this.o.people?.remember(m.name, m.userId);
        return turn;
      }
    }
    const taskId = quotedTaskId || (root && taskOfPost(root));
    const taskRoot = taskId ? this.o.taskPostId?.(taskId) : null;
    if (taskId && !taskRoot)
      return { ok: false, reason: "rejected", message: "That Task thread is no longer available." };
    const roomRoot = taskRoot ?? root;
    const result = this.o.mirror.receive({
      platform: CLIQ_PLATFORM,
      pondId,
      externalMessageId: m.messageId,
      externalUser,
      text: this.textOf(m, pondId),
      ...(replyToId ? { replyToExternalId: replyToId } : {}),
      ...(roomRoot ? { threadRootPostId: roomRoot } : {}),
      ...(m.sentAt ? { sentAt: m.sentAt } : {}),
    });
    if (result.ok && m.name && (m.userId === this.o.ownerId || m.accountId)) this.o.people?.remember(m.name, m.userId);
    return result;
  }
}

/** Task and card ids are synthetic addresses, with a separator after the full Task id. */
function askTaskOfPost(postId: string): string | null {
  return parseAskPostId(postId)?.taskId ?? /^ask:(.+):[^:]+$/.exec(postId)?.[1] ?? null;
}

function taskOfPost(postId: string): string | null {
  if (postId.startsWith(TASK_CARD_ID_PREFIX)) return postId.slice(TASK_CARD_ID_PREFIX.length).split("#", 1)[0] || null;
  return parseControlPostId(postId)?.taskId ?? /^suggest:(.+):v\d+$/.exec(postId)?.[1] ?? askTaskOfPost(postId);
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
  deps: {
    fetch?: typeof fetch;
    transport?: BridgeTransport;
    /** The handler contract the adapter's lanes wait on (handler-contract.ts). Absent: the lanes never wait. */
    contract?: Pick<HandlerContract, "isCurrent" | "refresh">;
    /** Who can be @mentioned: where the PeopleBook keeps what it learned, and the daemon's directory it is seeded from. */
    people?: PeopleBookOptions;
  } = {},
): CliqMirrorParts {
  const url = incomingUrlFrom(env.webhookUrl);
  // The direct REST post carries the webhook token in its URL: never let it reach a log.
  registerSecret(url.searchParams.get("zapikey"));
  const waiter = new ResultWaiter();
  const transport = deps.transport ?? new RelayResultTransport(url, waiter, deps.fetch);
  const bridge = new CliqBridge({ secret: env.secret, transport });
  const echoes = new EchoGuard();
  const people = new PeopleBook(deps.people ?? {});
  const adapter = new CliqMirrorAdapter({
    bridge,
    echoes,
    people,
    ...(deps.contract ? { contract: deps.contract } : {}),
    ...(env.image ? { defaultImage: env.image } : {}),
    direct: {
      webhookUrl: env.webhookUrl,
      botName: botNameFrom(env.webhookUrl),
      ...(env.ownerEmail ? { buttonFunction: { name: CLIQ_BUTTON_FUNCTION, owner: env.ownerEmail } } : {}),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    },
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
  transport?: BridgeTransport;
  fetch?: typeof fetch;
  /**
   * What the pasted handlers must be and last were. While the Incoming Webhook handler is not current the Cliq lanes
   * wait (their queue is durable) and the mirror asks it to say hello now and then; the moment it answers current the
   * lanes go and Cliq's history is read. Absent: no gate (a test).
   */
  contract?: HandlerContract;
  /** Who a linked account is in a Pond. Absent: the Owner only. */
  members?: RoomMirrorOptions["members"];
  /** Whether a bound channel has threads on, as setup learned it. Absent: yes. */
  threadsOn?: RoomMirrorOptions["threadsOn"];
  /** The Suggested Task card's Task side (RoomTasks): its buttons act through it. Absent: no Suggested card, no taps. */
  suggestions?: SuggestionsPort;
  /** The question and Allow / Deny cards' Task side (RoomTasks). Absent: no ask cards, no taps on them. */
  asks?: AsksPort;
  /** The Task controls card's Task side (RoomTasks): Ship it, Ask for changes, Retry. Absent: no controls card, no taps on it. */
  controls?: ControlsPort;
  /** The Duck-thread feed: the same projection the Mac's thread panel draws, and a way to write a turn into it. Absent: Duck threads are not mirrored. */
  duckThreads?: DuckThreadPort;
  /** The Room's Tasks, so a Member's post that asks for a Task runs through the approval gate (`withMemberPost`). Absent: it fails closed. */
  tasks?: RoomMirrorOptions["tasks"];
  /** The per-Member hourly post quota, shared with the Mac path. Absent: the mirror keeps its own. */
  memberSlots?: RoomMirrorOptions["memberSlots"];
  /** Where the PeopleBook keeps and reads names (squeak.db and the Room's own people), from the host. */
  people?: PeopleBookOptions;
  /** The Owner's name as the Room has it, for "Started by <name>" when Cliq did not say. */
  ownerName?: () => string;
  /** Read Cliq's history at start and every ten minutes (the host sets it; a test leaves it off and calls `reconciler.trigger`). */
  reconcile?: boolean;
  preparePerson?: CliqMirrorServiceOptions["preparePerson"];
  taskPostId?(taskId: string): string | null;
  preparePeople?(pondId: string): Promise<void>;
  cliqStore?: CliqStore;
  personNameOf?: CliqMirrorServiceOptions["personNameOf"];
}

/** How often a stale Incoming Webhook handler is asked to say hello again (the owner may have pasted it meanwhile). */
export const HELLO_WHILE_STALE_MS = 60_000;

/**
 * The Room mirror's gate on the handler contract. Becoming stale pauses nothing by itself (the adapter's `ready` does);
 * becoming current resumes every Cliq lane and reads Cliq's history. While stale a `hello` goes out on a slow timer so
 * the first current answer is noticed even if the daemon's cue is lost. One log line per change is the contract's.
 */
export function gateOnContract(
  contract: HandlerContract,
  bridge: Pick<CliqBridge, "execute">,
  mirror: Pick<RoomMirror, "resume">,
  reconciler: Pick<CliqReconciler, "trigger">,
  reconcile: boolean,
  everyMs = HELLO_WHILE_STALE_MS,
): () => void {
  const unsubscribe = contract.subscribe((piece, current) => {
    if (piece !== "incoming" || !current) return;
    mirror.resume(CLIQ_PLATFORM);
    if (reconcile) void reconciler.trigger("version").catch(() => undefined);
  });
  const timer = setInterval(() => {
    contract.refresh();
    if (!contract.isCurrent("incoming")) void bridge.execute("hello").catch(() => undefined);
  }, everyMs);
  timer.unref?.();
  return () => {
    unsubscribe();
    clearInterval(timer);
  };
}

export interface RunningCliqMirror {
  service: CliqMirrorService;
  controls?: Pick<ControlsPort, "view">;
  /** A tap on a Room card's button (the daemon forwarded the signed record). */
  taps: RoomCardTaps;
  /** The Room card a Cliq message is (the Pond and post it was sent as), or null: the reply form's message is found by it. */
  cardOf(messageId: string): { pondId: string; postId: string } | null;
  waiter: ResultWaiter;
  /** Reads Cliq's history and imports what the Room missed; also the hook outbound reconcile hangs off (`onReconcile`). */
  reconciler: CliqReconciler;
  /** The handler contract, when the host gates on it: the daemon's cue (`kind: "contract"`) makes it look at the file again. */
  contract: HandlerContract | null;
  /** The live mirror and Duck-thread feed, handed to outbound reconcile so it enqueues into the same outbox. */
  mirror: RoomMirror;
  duckThreads: DuckThreadMirror | null;
  stop(): void;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The host's side of `POST /native/mirror/inbound`: what the daemon forwarded from a signed relay record. */
export async function handleMirrorInbound(
  running: RunningCliqMirror,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  // The daemon asking whether a mirror is running at all (Room in Cliq setup): any answer says yes.
  if (body.kind === "status") return { ok: true, running: true };
  // The daemon heard the Incoming Webhook handler report a version: look at the contract again (it resumes the lanes).
  if (body.kind === "contract") {
    running.contract?.refresh();
    return { ok: true };
  }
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
  const result = await running.service.receive({
    chatId: str(body.chatId),
    messageId: str(body.messageId),
    replyToId: str(body.replyToId) || null,
    orgId: str(body.orgId),
    userId: str(body.userId),
    name: str(body.name),
    text: str(body.text),
    sentAt,
    ...(body.action === "edited" || body.action === "deleted" ? { action: body.action } : {}),
    ...(body.truncated === true ? { truncated: true } : {}),
    ...(str(body.accountId) ? { accountId: str(body.accountId) } : {}),
    ...(body.chatType === "thread"
      ? {
          thread: {
            parentChatId: str(body.parentChatId),
            title: str(body.title),
            ...(str(body.parentMessageId) ? { parentMessageId: str(body.parentMessageId) } : {}),
          },
        }
      : {}),
  });
  return result.ok
    ? { ok: true, duplicate: result.duplicate }
    : { ok: false, reason: result.reason, message: result.message };
}

/** A forwarded Room-card button tap (`kind: "tap"`), handed to the one seam. The answer says what happened, nothing more. */
export async function handleMirrorTap(
  running: Pick<RunningCliqMirror, "taps" | "cardOf" | "controls">,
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
 * message the form was opened on. The text answers a question or asks for changes on a Task controls card.
 */
function tapKey(
  running: Pick<RunningCliqMirror, "cardOf" | "controls">,
  body: Record<string, unknown>,
): { key: string; text?: string } | null {
  if (body.kind === "tap") return { key: str(body.key) };
  if (body.kind !== "card-reply") return null;
  const card = running.cardOf(canonicalMessageId(str(body.messageId)) ?? "");
  const control = card ? parseControlPostId(card.postId) : null;
  // The form is shared: a waiting Task accepts a Duck name, a result accepts the changes asked for.
  if (control) {
    return {
      key: encodeCardKey({
        family: CONTROL_FAMILY,
        action: running.controls?.view(control.taskId).live?.actions.some((a) => a.id === "reroute")
          ? CONTROL_REROUTE_TYPED
          : CONTROL_CHANGES_TYPED,
        taskId: control.taskId,
        ref: control.version,
      }),
      text: str(body.text),
    };
  }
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
  running: Pick<RunningCliqMirror, "taps" | "cardOf" | "controls">,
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
 * is bound (`squeakd cliq-mirror bind`, or Room in Cliq in the Mac app); the mirror reads bindings per post, so linking a
 * Pond needs no host restart. An install with no Cliq settings never gets here.
 */
export function startCliqMirror(d: StartCliqMirrorDeps): RunningCliqMirror | null {
  const parts = buildCliqMirrorParts(d.env, {
    ...(d.transport ? { transport: d.transport } : {}),
    ...(d.fetch ? { fetch: d.fetch } : {}),
    ...(d.contract ? { contract: d.contract } : {}),
    ...(d.people ? { people: d.people } : {}),
  });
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
  // A question or approval card is a Task's, or a Duck thread's (its Task id is `dt_<duck>`): one port answers both.
  const asks = mergeAsks(d.asks, d.duckThreads?.asks);
  // The Suggested card reads the Suggestion through the Task cards port: one feed, one projection.
  const taskCards: RoomMirrorOptions["taskCards"] | undefined = d.taskCards
    ? {
        ...d.taskCards,
        ...(d.suggestions
          ? { suggestion: (id) => d.suggestions!.live(id), suggestionOutcome: (id) => d.suggestions!.outcome(id) }
          : {}),
        ...(d.controls ? { controls: (id) => d.controls!.view(id) } : {}),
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
    ...(d.tasks ? { tasks: d.tasks } : {}),
    ...(d.memberSlots ? { memberSlots: d.memberSlots } : {}),
  });
  // The second feed: a Duck's thread, read from the same projection the Mac draws, goes out through the mirror's own queue.
  const cliqStore = d.cliqStore ?? new CliqStore(d.feed.store.sharedDb());
  const port = d.duckThreads;
  const duckThreads = port
    ? new DuckThreadMirror({
        sink: mirror.sink(),
        store: d.store,
        port: {
          watch: (listener) => port.watch(listener),
          pondOf: (sessionId) => port.pondOf(sessionId),
          sessionOf: (duckId) => port.sessionOf(duckId),
          send: (sessionId, text, o) => port.send(sessionId, text, o),
          ...(port.asks ? { asks: port.asks } : {}),
          read(sessionId) {
            const snapshot = port.read(sessionId);
            if (snapshot)
              cliqStore.indexDuckEntries(
                snapshot.pondId,
                snapshot.duckId,
                snapshot.items.filter((item) => item.kind === "person" || item.kind === "duck").map((item) => item.id),
              );
            return snapshot;
          },
        },
      })
    : null;
  const service = new CliqMirrorService({
    store: d.store,
    mirror,
    room: d.room,
    ...(duckThreads && port
      ? {
          duckThreads,
          duckOfEntry: (pondId: string, itemId: string) => {
            const indexed = cliqStore.duckOfEntry(pondId, itemId);
            if (indexed) return indexed;
            for (const duck of d.feed.store.listDucks(pondId)) {
              const snapshot = duck.currentSessionId ? port.read(duck.currentSessionId) : null;
              if (snapshot?.items.some((i) => i.id === itemId)) return snapshot.duckId;
            }
            return null;
          },
        }
      : {}),
    taskPostId: (id) => d.taskCards?.card(id)?.postId ?? d.taskPostId?.(id) ?? null,
    ...(d.preparePerson ? { preparePerson: d.preparePerson } : {}),
    ...(d.personNameOf ? { personNameOf: d.personNameOf } : {}),
    ownerId: d.env.ownerId,
    // A Task's "On it:" line is no Room post: its text is the card's, so a thread opened on it matches by title.
    postById: (id) => {
      const taskId = id.startsWith(TASK_CARD_ID_PREFIX) ? taskOfPost(id) : null;
      const card = taskId ? d.taskCards?.card(taskId) : null;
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
      ...(asks ? { [ASK_FAMILY]: askFamily(asks) } : {}),
      ...(d.controls ? { [CONTROL_FAMILY]: controlFamily(d.controls) } : {}),
    },
    accounts,
    members,
    nameOf: (_platform, userId) => parts.people.nameOf(userId),
    ownerName: d.ownerName ?? (() => "The owner"),
    bound: (pondId, platform) => d.store.getBinding(pondId, platform)?.enabled === true,
    say: (to) => mirror.say(to),
  });
  const stopMirror = mirror.start();
  const stopThreads = duckThreads?.start() ?? (() => undefined);
  const reconciler = new CliqReconciler({
    bridge: parts.bridge,
    store: d.store,
    service,
    echoes: parts.echoes,
    ownerId: d.env.ownerId,
    ...(d.preparePeople ? { preparePeople: d.preparePeople } : {}),
    state: cliqStore,
    ...(d.contract ? { ready: () => d.contract!.isCurrent("incoming") } : {}),
  });
  // Only the host asks for the timer (`reconcile`): a test that starts a mirror never reads Cliq's history unasked.
  const stopReconcile = d.reconcile ? reconciler.start() : () => undefined;
  // The gate: stale handlers pause the lanes; a current one (told by the daemon, or seen on the file) lets them go, once.
  const stopGate = d.contract
    ? gateOnContract(d.contract, parts.bridge, mirror, reconciler, d.reconcile === true)
    : () => undefined;
  const stop = (): void => {
    stopGate();
    stopReconcile();
    stopThreads();
    stopMirror();
  };
  logger.info("cliq room mirror on", { bound: d.store.listBindings(CLIQ_PLATFORM).length });
  const cardOf = (messageId: string): { pondId: string; postId: string } | null =>
    d.store.cardOfMessage(CLIQ_PLATFORM, messageId);
  return {
    service,
    ...(d.controls ? { controls: d.controls } : {}),
    taps,
    cardOf,
    waiter: parts.waiter,
    reconciler,
    contract: d.contract ?? null,
    mirror,
    duckThreads,
    stop,
  };
}

/**
 * `squeakd cliq-mirror bind <pondId>`: makes the Pond's private channel through the bridge and records the binding.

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
