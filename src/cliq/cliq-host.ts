// Cliq's side of the daemon (05.12): builds the channel from the config (one-way cards, and the two-way inbox when the
// relay settings are present). A bad webhook turns Cliq off with a warning; it never fails start-up.
import { CliqChannel } from "./channel.js";
import { CliqWebhook } from "./client.js";
import { CliqLinks, dcOfCliqHost } from "./cliq-links.js";
import { CliqConnect, connectCommand, LINK_ANSWER, NEEDS_NEW_HANDLERS, type CliqPerson } from "./connect.js";
import { CLIQ_BUTTON_FUNCTION } from "./channel.js";
import { CliqHandlers } from "./handlers.js";
import { CliqRelayInbox, type CliqInboxRecord, type RelayStore } from "./inbox.js";
import { CliqInboundJournal, type Disposition } from "./cliq-inbound.js";
import { FleetAssistant } from "../fleet/assistant.js";
import { ClaudeLimitsStore } from "../fleet/claude-limits.js";
import { channelFilter, NotifySettingsStore, PushCounter } from "../fleet/notify-settings.js";
import { RoomMomentNotifier } from "../fleet/room-moments.js";
import { canTakeMessageNow } from "../channels/chat-route.js";
import { readActivity } from "../fleet/activity.js";
import { FleetReplyRouter, replyTargetFor } from "../fleet/reply-router.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { SwitchableStore } from "../cloud/switchable-store.js";
import { logger } from "../utils/logger.js";
import type { SqueakConfig } from "../squeak/config.js";
import type { FleetMonitor } from "../fleet/fleet-monitor.js";
import type { FleetStore } from "../fleet/fleet-store.js";
import type { CliqStore } from "./cliq-store.js";
import type { MirrorSetupEvents } from "./mirror-setup.js";
import type { CliqWizard } from "./wizard.js";
import type { HandlerContract } from "./handler-contract.js";
import type { CloudLocation } from "../cloud/location.js";

export interface CliqHostDeps {
  config: Pick<SqueakConfig, "cliqWebhookUrl" | "cliqTwoWay" | "remoteDatabaseUrl"> &
    Partial<Pick<SqueakConfig, "cliqRelay">>;
  cloud: () => SwitchableStore | null;
  monitor: () => FleetMonitor;
  store: () => FleetStore;
  /** Cliq's own tables (05.16), on the same connection. */
  cliqStore: () => CliqStore;
  router: () => FleetReplyRouter;
  claudeLimits: () => ReturnType<ClaudeLimitsStore["latest"]>;
  notifySettings: NotifySettingsStore;
  pushCounter: PushCounter;
  roomMoments: RoomMomentNotifier;
  cliqHandlers: CliqHandlers;
  assistant: FleetAssistant;
  hookStatus: () => string;
  /** Hands the session host's Room mirror what a `room` or `result` relay record carried. Absent: those records drop. */
  mirrorInbound?: (body: Record<string, unknown>) => Promise<unknown>;
  /** The Room in Cliq setup (cliq/mirror-setup.ts): told what arrives so its steps can tick, and handed bridge results. */
  mirrorSetup?: Pick<MirrorSetupEvents, "heard" | "joined" | "deliverResult">;
  /** What each pasted handler last reported; every record is heard by it. */
  contract?: Pick<HandlerContract, "observe"> | null;
  /** The live probe's ear: its own button tap is consumed, not acted on. */
  probe?: { observe(record: CliqInboxRecord): boolean } | null;
  /** The setup wizard's ear (cliq/wizard.ts): sees every signed record first, and hears the first ones before an owner exists. */
  wizard?: Pick<CliqWizard, "observe">;
  /** Linking Cliq people to Squeak accounts (relay `cliq-links.js`). Absent: only the owner is heard from Cliq. */
  links?: CliqLinks | null;
  /** Where inbound records are journaled (squeak.db) before they are deleted from the relay. Absent: in memory. */
  journal?: () => CliqInboundJournal;
  /** The webhook the channel posts through, handed back so the app can post one-off notes (an awake session's end). */
  onWebhook: (webhook: CliqWebhook) => void;
}

/**
 * The Room mirror's two record kinds, forwarded to the session host (where the Room lives). With no Pond bound the
 * host answers 404 and nothing happens; any other failure is a warning, never a stalled inbox.
 */
export function mirrorHooks(
  send: (body: Record<string, unknown>) => Promise<unknown>,
  setup?: Pick<MirrorSetupEvents, "heard" | "joined" | "deliverResult">,
  people?: {
    /** The Zoho user id of the owner: heard without a link. */
    ownerId: string;
    /** The Squeak account a Cliq user was linked to through this Mac's account, or null. Throws when the relay is down. */
    accountOf(person: CliqPerson): Promise<string | null>;
    /** Someone who is not linked spoke: offer them Connect (once a day, in their DM). */
    nudge(person: CliqPerson): Promise<void>;
  },
): {
  onRoom: (record: CliqInboxRecord) => Promise<Disposition>;
  /** A tap on a Room card's button (kind `button`, key `rc:...`): forwarded to the host's one tap seam. */
  onRoomCard: (record: CliqInboxRecord) => Promise<Disposition>;
  /**
   * The reply form's text (kind `reply`) on a message that is a Room card, not a push card. True when the host says it is a
   * Room card (the text went to it); false for anything else, which the push-card path then handles as before.
   */
  onRoomReply: (record: CliqInboxRecord) => Promise<boolean>;
  onResult: (record: CliqInboxRecord) => void;
  onJoined: (record: CliqInboxRecord) => void;
} {
  /**
   * The host's answer. A failure (the host is down, or has no mirror yet: a 404) THROWS, so the journal keeps the record and
   * retries it; it is never taken for "nothing to do". A host that answers but says no is the caller's to read.
   */
  const forward = async (body: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const answer = await send(body);
    if (typeof answer !== "object" || answer === null) throw new Error("the session host gave no answer");
    return answer as Record<string, unknown>;
  };
  /** What the host said about a record it heard, as the journal reads it: done, held for a retry, or ignored with a reason. */
  const verdict = (answer: Record<string, unknown>): Disposition => {
    if (answer.ok === true) return;
    const reason = typeof answer.reason === "string" ? answer.reason : "refused";
    if (reason === "retry") throw new Error("held: an Owner post is still going out");
    const message = typeof answer.message === "string" ? answer.message : "";
    return { ignored: message && message !== reason ? message : reason };
  };
  // The same link lookup as a message: the owner needs none, anyone else is a Member only through a linked account. The
  // button handler and the reply form carry the person's organisation (Cliq handlers v4); an older one does not, and then
  // only the owner can act.
  const tapperAccount = async (record: CliqInboxRecord): Promise<string | null> => {
    if (!people || !record.userId || record.userId === people.ownerId || !record.orgId) return null;
    const person: CliqPerson = { cliqUserId: record.userId, orgId: record.orgId, name: record.name ?? "" };
    return people.accountOf(person).catch((error) => {
      logger.warn("cliq link lookup failed", { error: String(error) });
      return null;
    });
  };
  return {
    onRoom: async (record) => {
      const room = record.room;
      if (!room) return { ignored: "a channel message with no details" };
      setup?.heard(room.chatType === "thread" && room.parentChatId ? room.parentChatId : room.chatId);
      const person: CliqPerson = { cliqUserId: record.userId, orgId: room.orgId, name: room.name };
      // The owner needs no link. Anyone else is looked up on the relay; a failed lookup counts as "not linked now".
      let accountId: string | null = null;
      if (people && record.userId && record.userId !== people.ownerId && room.orgId) {
        accountId = await people.accountOf(person).catch((error) => {
          logger.warn("cliq link lookup failed", { error: String(error) });
          return null;
        });
      }
      const answer = await forward({
        kind: "room",
        chatId: room.chatId,
        messageId: room.messageId,
        replyToId: room.replyToId,
        orgId: room.orgId,
        userId: record.userId,
        name: room.name,
        text: record.body,
        sentAt: record.sentAt,
        ...(room.action ? { action: room.action } : {}),
        ...(room.truncated ? { truncated: true } : {}),
        ...(accountId ? { accountId } : {}),
        ...(room.chatType === "thread"
          ? {
              chatType: "thread",
              parentChatId: room.parentChatId,
              title: room.title,
              ...(room.parentMessageId ? { parentMessageId: room.parentMessageId } : {}),
            }
          : {}),
      });
      if (people && answer.reason === "not-linked" && room.orgId) await people.nudge(person).catch(() => undefined);
      return verdict(answer);
    },
    onRoomCard: async (record) => {
      const accountId = await tapperAccount(record);
      const answer = await forward({
        kind: "tap",
        recordId: record.id,
        key: record.arg,
        messageId: record.msgid,
        orgId: record.orgId ?? "",
        userId: record.userId,
        name: record.name ?? "",
        sentAt: record.sentAt,
        ...(accountId ? { accountId } : {}),
      });
      return answer.ok === true
        ? undefined
        : { ignored: `a tap the Room did not act on (${String(answer.status ?? answer.reason ?? "no")})` };
    },
    onRoomReply: async (record) => {
      const accountId = await tapperAccount(record);
      let answer: Record<string, unknown>;
      try {
        answer = await forward({
          kind: "card-reply",
          recordId: record.id,
          messageId: record.msgid,
          text: record.body,
          orgId: record.orgId ?? "",
          userId: record.userId,
          name: record.name ?? "",
          sentAt: record.sentAt,
          ...(accountId ? { accountId } : {}),
        });
      } catch (error) {
        // No mirror on the host (404): this is not a Room card, and the push-card path answers as it always did. Any other
        // failure keeps the record for a retry.
        if ((error as { status?: number }).status === 404) return false;
        throw error;
      }
      return answer.reason !== "not-a-card";
    },
    onResult: (record) => {
      // The daemon's own Check waits for its result here; the session host's bridge gets the rest.
      setup?.deliverResult(record.cmdId ?? "", record.body);
      void forward({ kind: "result", cmdId: record.cmdId ?? "", body: record.body }).catch((error) => {
        // No mirror (404) is expected when none is bound; anything else is a warning, as before.
        if ((error as { status?: number }).status !== 404)
          logger.warn("cliq room mirror forward failed", { error: String(error) });
      });
    },
    onJoined: (record) => {
      if (record.room) setup?.joined(record.room.chatId);
    },
  };
}

/** How long a link lookup is trusted before the relay is asked again: short, so an unlink or a removal bites quickly. */
const LOOKUP_CACHE_MS = 60_000;

/**
 * The relay links for this Mac's Cliq settings; null when Cliq is not two-way here.
 * `dc` comes from the webhook's own host, never from a message.
 */
export function buildCliqLinks(deps: {
  config: Pick<SqueakConfig, "cliqWebhookUrl" | "cliqTwoWay">;
  cloud: () => CloudLocation | null;
  accountUrl: () => string | null;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}): CliqLinks | null {
  const { cliqWebhookUrl: url, cliqTwoWay: twoWay } = deps.config;
  if (!url || !twoWay) return null;
  try {
    const dc = dcOfCliqHost(new URL(url).hostname);
    if (!dc) return null;
    return new CliqLinks({
      cloud: deps.cloud,
      dc,
      channel: twoWay.relayId,
      accountUrl: deps.accountUrl,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    });
  } catch {
    return null;
  }
}

/** The link lookup the mirror hooks use, remembered for a minute per person. */
export function cachedAccountOf(links: Pick<CliqLinks, "lookup">, now: () => number = Date.now) {
  const cache = new Map<string, { at: number; account: string | null }>();
  return async (person: CliqPerson): Promise<string | null> => {
    const key = `${person.orgId}:${person.cliqUserId}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < LOOKUP_CACHE_MS) return hit.account;
    const found = await links.lookup([{ orgId: person.orgId, userId: person.cliqUserId }]);
    const account = found[key] ?? null;
    cache.set(key, { at: now(), account });
    if (cache.size > 500) cache.delete(cache.keys().next().value as string);
    return account;
  };
}

/** A record deleted unread (bad signature, unreadable) is a dead letter with its reason, not a silent drop. */
function dropsTo(deps: CliqHostDeps): { onDrop?: (reason: string) => void } {
  const journal = deps.journal?.();
  return journal ? { onDrop: (reason) => journal.drop("unknown", reason) } : {};
}

function logCliqInbox(inbox: CliqRelayInbox): CliqRelayInbox {
  logger.info(`cliq inbox reads: ${inbox.describe()}`);
  return inbox;
}

/** The inbox's stores for this Mac's cloud (docs/cliq.md); Firebase only while the Mac is still on it. */
function cliqInboxStores(
  deps: CliqHostDeps,
  projectId: string | null,
): {
  store: RelayStore;
  legacy?: RelayStore | null;
  catalyst?: true;
  firebase?: { store: RelayStore; legacy?: RelayStore | null } | null;
} {
  const cloud = deps.cloud();
  if (cloud?.location?.provider === "catalyst") {
    // During the switch the bot's handlers may still post to the Realtime Database: read that inbox too (docs/cliq.md).
    const firebase =
      projectId && deps.config.remoteDatabaseUrl ? { store: new RtdbRest(deps.config.remoteDatabaseUrl) } : null;
    return { store: cloud, catalyst: true, firebase };
  }
  if (!deps.config.remoteDatabaseUrl)
    throw new Error("Cliq's relay is in Firebase here: set SQUEAK_REMOTE_DATABASE_URL, or move to Catalyst.");
  return { store: new RtdbRest(deps.config.remoteDatabaseUrl) };
}

/**
 * A bad URL turns Cliq off rather than failing startup: launchd would
 * restart the daemon in a loop, and Telegram and the duck with it.
 */
export function createCliqChannel(deps: CliqHostDeps): CliqChannel | null {
  const url = deps.config.cliqWebhookUrl;
  if (!url) {
    return null;
  }
  try {
    const webhook = new CliqWebhook(url);
    deps.onWebhook(webhook);
    const twoWay = deps.config.cliqTwoWay;
    const links = twoWay ? (deps.links ?? null) : null;
    const connect =
      twoWay && links
        ? new CliqConnect({
            links,
            dm: async (userId, text, buttons) => {
              await webhook.post(text, { ...(buttons ? { buttons } : {}), userIds: [userId] });
            },
            buttonFunction: { name: CLIQ_BUTTON_FUNCTION, owner: twoWay.ownerEmail },
          })
        : null;
    const relay = deps.config.cliqRelay;
    const setup = deps.wizard
      ? {
          onSeen: (record: CliqInboxRecord) => deps.wizard!.observe(record),
          // Before there is an owner, setup still listens to the relay: the first "hi" and each pasted piece arrive there.
          ...(!twoWay && relay
            ? {
                inbox: logCliqInbox(
                  new CliqRelayInbox({
                    ...cliqInboxStores(deps, relay.projectId),
                    relayId: relay.relayId,
                    secret: relay.relaySecret,
                    seen: deps.cliqStore(),
                    ...dropsTo(deps),
                  }),
                ),
              }
            : {}),
        }
      : null;
    return new CliqChannel({
      contract: deps.contract ?? null,
      probe: deps.probe ?? null,
      setup,
      webhook,
      monitor: deps.monitor(),
      store: deps.store(),
      cards: deps.cliqStore(),
      claudeLimits: () => deps.claudeLimits(),
      notify: channelFilter(deps.notifySettings, "cliq", Date.now, deps.pushCounter),
      roomMoments: deps.roomMoments,
      ...(deps.journal ? { journal: deps.journal() } : {}),
      inbound: twoWay
        ? {
            inbox: logCliqInbox(
              new CliqRelayInbox({
                // On Catalyst: the relay's `cliq` kind, watched through the store. Otherwise streamed from the
                // Realtime Database.
                ...cliqInboxStores(deps, twoWay.projectId),
                relayId: twoWay.relayId,
                secret: twoWay.relaySecret,
                seen: deps.cliqStore(),
                ...dropsTo(deps),
              }),
            ),
            replier: deps.router(),
            ownerId: twoWay.ownerId,
            ownerEmail: twoWay.ownerEmail,
            onOwnerRecord: () => deps.cliqHandlers.recordTap(),
            ...(deps.mirrorInbound
              ? mirrorHooks(
                  deps.mirrorInbound,
                  deps.mirrorSetup,
                  connect && links
                    ? {
                        ownerId: twoWay.ownerId,
                        accountOf: cachedAccountOf(links),
                        nudge: (person) => connect.nudge(person),
                      }
                    : undefined,
                )
              : {}),
            ...(connect ? { onLink: (record: CliqInboxRecord) => handleLinkRecord(connect, record) } : {}),
            hookStatus: () => deps.hookStatus(),
            ask: (question) =>
              deps.assistant.ask(question, {
                snapshot: deps.monitor().snapshot,
                lastTurnText: (session) => {
                  try {
                    return deps.router().lastTurnText(replyTargetFor(session));
                  } catch {
                    return null;
                  }
                },
                activity: (session) =>
                  session.transcriptPath ? readActivity(session.agent, session.transcriptPath) : null,
                canAnswer: (session) => canTakeMessageNow(session, deps.router()),
                claudeLimits: deps.claudeLimits(),
                nowMs: Date.now(),
              }),
            sessions: () => deps.monitor().snapshot.sessions,
          }
        : null,
    });
  } catch (error) {
    logger.warn("cliq disabled", { error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

/** A message to the bot or a button tap that is about linking. True when it was, so the owner's card paths never see it. */
export async function handleLinkRecord(connect: CliqConnect, record: CliqInboxRecord): Promise<boolean> {
  if (record.kind === "button") {
    if (!LINK_ANSWER.test(record.arg)) return false;
    await connect.answer(record.arg, record.userId);
    return true;
  }
  // A message that replies to a card is a card reply, never a command.
  const command = record.msgid ? null : connectCommand(record.body);
  if (!command) return false;
  if (!record.orgId) {
    // The handler that wrote this record does not carry the sender's organisation yet.
    await connect.say(record.userId, NEEDS_NEW_HANDLERS);
    return true;
  }
  const person: CliqPerson = { cliqUserId: record.userId, orgId: record.orgId, name: record.name ?? "" };
  if (command === "connect") await connect.offer(person);
  else await connect.unlink(person);
  return true;
}
