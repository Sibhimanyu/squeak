import { handleMirrorInbound, pondOfInbound, startCliqMirror, type RunningCliqMirror } from "../cliq/cliq-mirror.js";
import type { MirrorMembersPort, RoomMirrorOptions } from "../mirror/room-mirror.js";
import { DEFAULT_POLICY, type PondPolicy } from "../shared/pond-policy.js";
import type { Role } from "../shared/pond-wire.js";
import { MirrorStore } from "../mirror/mirror-store.js";
import type { Room } from "../native/room.js";
import type { NativeStore } from "../native/store.js";
import { logger } from "../utils/logger.js";
import { loadSqueakConfig } from "./config.js";

export interface MirrorLink {
  inbound: ((body: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>>) | null;
}

/** How long a Member lookup made for one inbound message stands (the message is handled in the same breath). */
const MEMBER_KEEP_MS = 30_000;

/**
 * The Room mirror's Members, answered from what the Owner's Mac read for the message in hand. `memberOf` is synchronous
 * (the mirror decides in one step), so each inbound message first asks `prime`, which reads the Pond's Member documents
 * for the linked account and keeps the answer for a moment. The Owner is always the Owner; anyone not primed is nobody.
 */
export function memberPort(
  source: {
    memberFor(
      projectId: string,
      accountId: string,
    ): Promise<{ memberId: string; role: Role; policy: PondPolicy } | null> | null;
  },
  now: () => number = Date.now,
): { port: MirrorMembersPort; prime(projectId: string, accountId: string): Promise<void> } {
  const known = new Map<string, { at: number; member: { memberId: string; role: Role } | null; policy: PondPolicy }>();
  const key = (pond: string, account: string) => `${pond}\u0000${account}`;
  const port: MirrorMembersPort = {
    memberOf: (pondId, accountId) => {
      if (accountId === "owner") return { memberId: "owner", role: "owner" };
      const hit = known.get(key(pondId, accountId));
      return hit && now() - hit.at < MEMBER_KEEP_MS ? hit.member : null;
    },
    policyOf: (pondId) => {
      let newest: PondPolicy | null = null;
      for (const [k, v] of known)
        if (k.startsWith(`${pondId}\u0000`) && now() - v.at < MEMBER_KEEP_MS) newest = v.policy;
      return newest ?? DEFAULT_POLICY;
    },
  };
  return {
    port,
    async prime(projectId, accountId) {
      const found = await source.memberFor(projectId, accountId);
      known.set(key(projectId, accountId), {
        at: now(),
        member: found ? { memberId: found.memberId, role: found.role } : null,
        policy: found?.policy ?? DEFAULT_POLICY,
      });
      if (known.size > 200) known.delete(known.keys().next().value as string);
    },
  };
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
  /** Who a linked Squeak account is in a Pond (Flotilla's Member documents). Absent: only the Owner can post from Cliq. */
  members?: Parameters<typeof memberPort>[0];
  /** Tests pass settings; the host reads the env file's. */
  settings?: { cliqWebhookUrl: string | null; cliqTwoWay: { relaySecret: string; ownerId: string } | null };
}): RunningCliqMirror | null {
  try {
    const config = d.settings ?? loadSqueakConfig();
    if (!config.cliqWebhookUrl || !config.cliqTwoWay) return null;
    const members = d.members ? memberPort(d.members) : null;
    const running = startCliqMirror({
      ...(members ? { members: members.port } : {}),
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
    if (running) {
      d.link.inbound = async (body) => {
        // A linked person (the daemon found their account on the relay): read their Membership before they are heard.
        const accountId = typeof body.accountId === "string" ? body.accountId : "";
        const pondId = members && accountId ? pondOfInbound(running, body) : null;
        if (members && pondId) await members.prime(pondId, accountId).catch(() => undefined);
        return handleMirrorInbound(running, body);
      };
    }
    return running;
  } catch (error) {
    logger.warn("room mirror did not start", { error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}
