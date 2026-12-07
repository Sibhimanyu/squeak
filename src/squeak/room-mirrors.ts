import { handleMirrorInbound, startCliqMirror, type RunningCliqMirror } from "../cliq/cliq-mirror.js";
import type { RoomMirrorOptions } from "../mirror/room-mirror.js";
import { MirrorStore } from "../mirror/mirror-store.js";
import type { Room } from "../native/room.js";
import type { NativeStore } from "../native/store.js";
import { logger } from "../utils/logger.js";
import { loadSqueakConfig } from "./config.js";

export interface MirrorLink {
  inbound: ((body: Record<string, unknown>) => Record<string, unknown>) | null;
}

/**
 * The session host's Room mirrors. Inert by default: a mirror starts only when a Pond is bound to its platform
 * (`squeak cliq-mirror bind <pondId>`), and Cliq's settings are present. Never fails the host's start.
 */
export function startRoomMirrors(d: {
  store: NativeStore;
  room: Room;
  link: MirrorLink;
  /** Where Task cards come from (WorkState's feed and the card projection). Absent: Task cards are not mirrored. */
  taskCards?: RoomMirrorOptions["taskCards"];
  /** Tests pass settings; the host reads the env file's. */
  settings?: { cliqWebhookUrl: string | null; cliqTwoWay: { relaySecret: string; ownerId: string } | null };
}): RunningCliqMirror | null {
  try {
    const config = d.settings ?? loadSqueakConfig();
    if (!config.cliqWebhookUrl || !config.cliqTwoWay) return null;
    const running = startCliqMirror({
      env: {
        webhookUrl: config.cliqWebhookUrl,
        secret: config.cliqTwoWay.relaySecret,
        ownerId: config.cliqTwoWay.ownerId,
        image: process.env.SQUEAK_CLIQ_MIRROR_IMAGE?.trim() || undefined,
        resultVia: process.env.SQUEAK_CLIQ_MIRROR_RESULT === "relay" ? "relay" : "response",
      },
      store: new MirrorStore(d.store.sharedDb()),
      room: d.room,
      feed: { store: d.store, turnsOf: (id) => d.room.turnsOf(id) },
      postById: (id) => d.store.roomPostById(id),
      ...(d.taskCards ? { taskCards: d.taskCards } : {}),
    });
    if (running) d.link.inbound = (body) => handleMirrorInbound(running, body);
    return running;
  } catch (error) {
    logger.warn("room mirror did not start", { error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}
