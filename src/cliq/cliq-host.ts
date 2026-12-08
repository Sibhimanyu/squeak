// Cliq's side of the daemon (05.12): builds the channel from the config (one-way cards, and the two-way inbox when the
// relay settings are present). A bad webhook turns Cliq off with a warning; it never fails start-up.
import { CliqChannel } from "./channel.js";
import { CliqWebhook } from "./client.js";
import { CliqHandlers } from "./handlers.js";
import { CliqRelayInbox, type CliqInboxRecord, type RelayStore } from "./inbox.js";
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

export interface CliqHostDeps {
  config: Pick<SqueakConfig, "cliqWebhookUrl" | "cliqTwoWay" | "remoteDatabaseUrl">;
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
): {
  onRoom: (record: CliqInboxRecord) => Promise<void>;
  onResult: (record: CliqInboxRecord) => void;
  onJoined: (record: CliqInboxRecord) => void;
} {
  const forward = async (body: Record<string, unknown>): Promise<void> => {
    try {
      await send(body);
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status !== 404) logger.warn("cliq room mirror forward failed", { error: String(error) });
    }
  };
  return {
    onRoom: async (record) => {
      const room = record.room;
      if (!room) return;
      setup?.heard(room.chatType === "thread" && room.parentChatId ? room.parentChatId : room.chatId);
      await forward({
        kind: "room",
        chatId: room.chatId,
        messageId: room.messageId,
        replyToId: room.replyToId,
        orgId: room.orgId,
        userId: record.userId,
        name: room.name,
        text: record.body,
        sentAt: record.sentAt,
        ...(room.chatType === "thread"
          ? { chatType: "thread", parentChatId: room.parentChatId, title: room.title }
          : {}),
      });
    },
    onResult: (record) => {
      // The daemon's own Check waits for its result here; the session host's bridge gets the rest.
      setup?.deliverResult(record.cmdId ?? "", record.body);
      void forward({ kind: "result", cmdId: record.cmdId ?? "", body: record.body });
    },
    onJoined: (record) => {
      if (record.room) setup?.joined(record.room.chatId);
    },
  };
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
    return new CliqChannel({
      webhook,
      monitor: deps.monitor(),
      store: deps.store(),
      cards: deps.cliqStore(),
      claudeLimits: () => deps.claudeLimits(),
      notify: channelFilter(deps.notifySettings, "cliq", Date.now, deps.pushCounter),
      roomMoments: deps.roomMoments,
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
              }),
            ),
            replier: deps.router(),
            ownerId: twoWay.ownerId,
            ownerEmail: twoWay.ownerEmail,
            onOwnerRecord: () => deps.cliqHandlers.recordTap(),
            ...(deps.mirrorInbound ? mirrorHooks(deps.mirrorInbound, deps.mirrorSetup) : {}),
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
