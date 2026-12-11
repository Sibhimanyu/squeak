import fs from "node:fs";
import path from "node:path";

import {
  CLIQ_PLATFORM,
  handleMirrorInbound,
  handleMirrorTap,
  pondOfTap,
  startCliqMirror,
  type RunningCliqMirror,
  type CliqRoomMessage,
} from "../cliq/cliq-mirror.js";
import { parseCliqTarget } from "../cliq/cliq-mirror-adapter.js";
import { CliqLinks, dcOfCliqHost, type LinkedPondMember } from "../cliq/cliq-links.js";
import { cloudEnabled } from "../cloud/enabled.js";
import { activeLocation, readCloudConfig } from "../cloud/config.js";
import { CliqStore } from "../cliq/cliq-store.js";
import { CLIQ_HANDLER_CONTRACT_FILE, HandlerContract } from "../cliq/handler-contract.js";
import { CLIQ_MIRROR_STATE_FILE } from "../cliq/mirror-setup.js";
import type { MirrorMembersPort, RoomMirrorOptions } from "../mirror/room-mirror.js";
import { duckImageUrl } from "../shared/duck-colour.js";
import { DEFAULT_POLICY, type PondPolicy } from "../shared/pond-policy.js";
import type { Role } from "../shared/pond-wire.js";
import { MirrorStore } from "../mirror/mirror-store.js";
import { reconcileOutbound } from "../mirror/outbound-reconcile.js";

/** How many of a Pond's newest Room posts one outbound reconcile pass looks at. */
const OUTBOUND_RECONCILE_POSTS = 2_000;
import type { AsksPort } from "../mirror/ask-card.js";
import type { ControlsPort } from "../mirror/task-control-card.js";
import type { DuckThreadPort } from "../mirror/duck-thread-mirror.js";
import type { SuggestionsPort } from "../mirror/suggestion-card.js";
import type { Room } from "../native/room.js";
import type { NativeStore } from "../native/store.js";
import { logger } from "../utils/logger.js";
import { registerSecret } from "../utils/log-redact.js";
import { readEnvValues } from "./channels-setup.js";
import { resolveSqueakEnvPath } from "./paths.js";

/**
 * Whether a bound Cliq channel has threads on, from what `create-channel` and `repair` learned (the same
 * `cliq-mirror-state.json` the Pond popout reads). Unknown (an older channel, or no state yet) counts as on.
 */
export function cliqThreadsOn(store: MirrorStore, supportDir: string): (pondId: string, platform: string) => boolean {
  return (pondId, platform) => {
    if (platform !== CLIQ_PLATFORM) return true;
    try {
      const binding = store.getBinding(pondId, platform);
      if (!binding) return true;
      const { chatId } = parseCliqTarget(binding.target);
      const state = JSON.parse(fs.readFileSync(path.join(supportDir, CLIQ_MIRROR_STATE_FILE), "utf8")) as {
        threads?: Record<string, boolean>;
      };
      return state.threads?.[chatId] !== false;
    } catch {
      return true;
    }
  };
}

type CliqSettings = {
  cliqWebhookUrl: string | null;
  cliqTwoWay: { relayId?: string; relaySecret: string; ownerId: string; ownerEmail?: string } | null;
};

/**
 * Cliq's settings as the env file says now. `loadSqueakConfig` keeps a value already in `process.env`, so a host that
 * started before Cliq was set up (or before its secret was regenerated) would never see the new one; this reads the file.
 */
export function currentCliqSettings(envPath: string = resolveSqueakEnvPath()): CliqSettings {
  const env = readEnvValues(envPath);
  const webhook = env.SQUEAK_CLIQ_WEBHOOK_URL?.trim() || null;
  const secret = env.SQUEAK_CLIQ_RELAY_SECRET?.trim();
  const ownerId = env.SQUEAK_CLIQ_OWNER_ID?.trim();
  const ownerEmail = env.SQUEAK_CLIQ_OWNER_EMAIL?.trim();
  const relayId = env.SQUEAK_CLIQ_RELAY_ID?.trim();
  const ready = relayId && secret && ownerId && ownerEmail;
  for (const value of [webhook, secret, ownerId]) registerSecret(value);
  return {
    cliqWebhookUrl: webhook,
    cliqTwoWay:
      ready && secret && ownerId
        ? { relayId, relaySecret: secret, ownerId, ...(ownerEmail ? { ownerEmail } : {}) }
        : null,
  };
}

export interface MirrorLink {
  inbound:
    | ((body: Record<string, unknown>) => Record<string, unknown> | null | Promise<Record<string, unknown> | null>)
    | null;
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
    ): Promise<{ memberId: string; role: Role; policy: PondPolicy; name?: string } | null> | null;
  },
  now: () => number = Date.now,
): {
  port: MirrorMembersPort;
  prime(projectId: string, accountId: string): Promise<void>;
  /** The Member's Squeak name (from the Pond's Member documents), while their lookup stands. */
  nameOf(projectId: string, accountId: string): string | null;
} {
  const known = new Map<
    string,
    { at: number; member: { memberId: string; role: Role } | null; policy: PondPolicy; name: string | null }
  >();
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
    nameOf(projectId, accountId) {
      const hit = known.get(key(projectId, accountId));
      return hit && now() - hit.at < MEMBER_KEEP_MS ? hit.name : null;
    },
    async prime(projectId, accountId) {
      const found = await source.memberFor(projectId, accountId);
      known.set(key(projectId, accountId), {
        at: now(),
        member: found ? { memberId: found.memberId, role: found.role } : null,
        policy: found?.policy ?? DEFAULT_POLICY,
        name: found?.name?.trim() || null,
      });
      if (known.size > 200) known.delete(known.keys().next().value as string);
    },
  };
}

/** A picture is sent to Cliq only when it is a public https address. */
export function publicHttpsImage(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname.includes(".") ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Who an inbound Cliq message is, in Squeak's words: the Owner by the Room's own name for them, a linked Member by the
 * name the Pond's Member documents give. Cliq's own display name is not used for either. Anyone else keeps Cliq's.
 */
export function squeakNameOf(d: {
  ownerId: string;
  ownerName: () => string;
  userId: string;
  memberName: string | null;
}): string | null {
  if (d.userId === d.ownerId) return d.ownerName();
  return d.memberName;
}

/**
 * The session host's Room mirrors. Inert by default: a mirror starts only when a Pond is bound to its platform
 * (`squeakd cliq-mirror bind <pondId>`), and Cliq's settings are present. Never fails the host's start.
 */
export function startRoomMirrors(d: {
  store: NativeStore;
  room: Room;
  link: MirrorLink;
  /** Where Task cards come from (WorkState's feed and the card projection). Absent: Task cards are not mirrored. */
  taskCards?: RoomMirrorOptions["taskCards"];
  taskPostId?(taskId: string): string | null;
  /** The Suggested Task card's Task side (RoomTasks): its buttons act through it. Absent: no Suggested card. */
  suggestions?: SuggestionsPort;
  /** The question and Allow / Deny cards' Task side (RoomTasks). Absent: no ask cards. */
  asks?: AsksPort;
  /** The Task controls card (Ship it, Ask for changes, Retry): its Task side (RoomTasks). Absent: no controls card. */
  controls?: ControlsPort;
  /** The Duck-thread feed (`native/duck-thread-port.ts`). Absent: a Duck's thread is not mirrored. */
  duckThreads?: DuckThreadPort;
  /** Who a linked Squeak account is in a Pond (Flotilla's Member documents). Absent: only the Owner can post from Cliq. */
  members?: Parameters<typeof memberPort>[0];
  /** Shared cloud Pond id of a local project. Local Ponds have no linked Member directory. */
  sharedPondOfProject?(projectId: string): string | null;
  /** Tests can provide a local link directory. */
  linkedMembers?(pondId: string): Promise<LinkedPondMember[]>;
  transport?: import("../cliq/cliq-bridge.js").BridgeTransport;
  /** The Room's Tasks: a Member's "make it a task" from Cliq goes through its approval gate (`withMemberPost`). Absent: fails closed. */
  tasks?: RoomMirrorOptions["tasks"];
  /** The per-Member hourly post quota, the Mac path's own. Absent: the mirror keeps its own. */
  memberSlots?: RoomMirrorOptions["memberSlots"];
  /** A person's Squeak picture (a public https URL), by Pond and the post's author id. Absent: the bot's own picture. */
  personAvatar?: (pondId: string, authorId: string) => string | null | undefined;
  /** The support folder (where `cliq-mirror-state.json` lives): per-channel threads state feeds the mirror's `threadsOn`. */
  supportDir?: string;
  /** Tests pass settings; the host reads the env file's. */
  settings?: CliqSettings;
}): RunningCliqMirror | null {
  // The Room-to-Cliq mirror rides the cloud's Cliq inbox; with the `cloud` switch off it does not start.
  if (!cloudEnabled()) return null;
  try {
    const config = d.settings ?? currentCliqSettings();
    if (!config.cliqWebhookUrl || !config.cliqTwoWay) return null;
    const members = d.members ? memberPort(d.members) : null;
    const cliqStore = new CliqStore(d.store.sharedDb());
    const ownerCliqId = config.cliqTwoWay.ownerId;
    const mirrorStore = new MirrorStore(d.store.sharedDb());
    const dc = dcOfCliqHost(new URL(config.cliqWebhookUrl).hostname);
    const links =
      dc && d.supportDir && config.cliqTwoWay.relayId
        ? new CliqLinks({
            cloud: () => activeLocation(readCloudConfig(d.supportDir!), null),
            dc,
            channel: config.cliqTwoWay.relayId,
            accountUrl: () => null,
          })
        : null;
    const directoryOf = d.linkedMembers ?? (links ? (pondId: string) => links.pondDirectory(pondId) : null);
    const directories = new Map<string, LinkedPondMember[]>();
    const preparePeople = async (projectId: string): Promise<void> => {
      const shared = d.sharedPondOfProject?.(projectId);
      if (!shared || !directoryOf) return;
      const directory = await directoryOf(shared);
      directories.set(projectId, directory);
      for (const { name, cliqUserId } of directory) if (name) cliqStore.setCliqPerson(name, cliqUserId);
    };
    const preparePerson = async (projectId: string, m: CliqRoomMessage): Promise<CliqRoomMessage> => {
      if (!directories.has(projectId)) await preparePeople(projectId).catch(() => undefined);
      if (m.userId === ownerCliqId) return { ...m, name: d.room.ownerName() };
      const candidates = m.orgId
        ? []
        : (directories.get(projectId) ?? []).filter((person) => person.cliqUserId === m.userId);
      const historicalAccount = candidates[0]?.accountId;
      const accountId =
        m.accountId ?? (candidates.every((p) => p.accountId === historicalAccount) ? historicalAccount : undefined);
      if (!members || !accountId) return m;
      await members.prime(projectId, accountId);
      const name = members.nameOf(projectId, accountId);
      return { ...m, accountId, ...(name ? { name } : {}) };
    };
    const running = startCliqMirror({
      ...(d.transport ? { transport: d.transport } : {}),
      // The daemon writes what each pasted handler last reported; this host only reads it (and waits while stale).
      ...(d.supportDir
        ? { contract: new HandlerContract({ file: path.join(d.supportDir, CLIQ_HANDLER_CONTRACT_FILE) }) }
        : {}),
      people: {
        storage: { load: () => cliqStore.listCliqPeople(), save: (name, id) => cliqStore.setCliqPerson(name, id) },
        seed: () => [
          ...[...directories.values()].flatMap((directory) =>
            directory.map(({ name, cliqUserId }) => ({ name, id: cliqUserId })),
          ),
          { name: d.room.ownerName(), id: ownerCliqId },
        ],
      },
      preparePerson,
      preparePeople,
      cliqStore,
      personNameOf: (projectId, userId) =>
        userId === ownerCliqId
          ? d.room.ownerName()
          : directories.get(projectId)?.find((person) => person.cliqUserId === userId)?.name || null,
      ...(d.tasks ? { tasks: d.tasks } : {}),
      ...(d.memberSlots ? { memberSlots: d.memberSlots } : {}),
      ...(members ? { members: members.port } : {}),
      env: {
        webhookUrl: config.cliqWebhookUrl,
        secret: config.cliqTwoWay.relaySecret,
        ownerId: config.cliqTwoWay.ownerId,
        ownerEmail: config.cliqTwoWay.ownerEmail,
        image: process.env.SQUEAK_CLIQ_MIRROR_IMAGE?.trim() || undefined,
      },
      ownerName: () => d.room.ownerName(),
      reconcile: !d.settings,
      ...(d.suggestions ? { suggestions: d.suggestions } : {}),
      ...(d.asks ? { asks: d.asks } : {}),
      ...(d.controls ? { controls: d.controls } : {}),
      ...(d.duckThreads ? { duckThreads: d.duckThreads } : {}),
      store: mirrorStore,
      ...(d.supportDir ? { threadsOn: cliqThreadsOn(mirrorStore, d.supportDir) } : {}),
      room: d.room,
      ...(d.personAvatar
        ? {
            personAvatarUrl: (pondId: string, row: { authorId: string | null }) =>
              publicHttpsImage(d.personAvatar!(pondId, row.authorId ?? "")),
          }
        : {}),
      feed: { store: d.store, turnsOf: (id) => d.room.turnsOf(id) },
      postById: (id) => d.store.roomPostById(id),
      duckImageUrl,
      ...(d.taskCards ? { taskCards: d.taskCards } : {}),
      ...(d.taskPostId ? { taskPostId: d.taskPostId } : {}),
    });
    if (running) {
      running.reconciler.onReconcile(() => {
        reconcileOutbound({
          platform: CLIQ_PLATFORM,
          store: mirrorStore,
          mirror: running.mirror,
          ...(running.duckThreads ? { duckThreadMirror: running.duckThreads } : {}),
          // The newest posts only (the window is at most 7 days; `since` in roomPosts is a seq, not a time).
          postsInPond: (pondId, since) =>
            d.store.roomPosts(pondId, { limit: OUTBOUND_RECONCILE_POSTS }).filter((r) => r.at >= since),
          tasksInPond: (pondId) =>
            d.store.roomTaskRows(pondId).map((r) => {
              try {
                const t = JSON.parse(r.data) as { updatedAt?: number; createdAt?: number };
                const at = t.updatedAt ?? t.createdAt;
                return typeof at === "number" ? { id: r.id, at } : r.id;
              } catch {
                return r.id;
              }
            }),
          duckSessionsInPond: (pondId) =>
            d.store.listDucks(pondId).flatMap((duck) => (duck.currentSessionId ? [duck.currentSessionId] : [])),
          ...(d.duckThreads ? { duckThreads: d.duckThreads } : {}),
        });
      });
      d.link.inbound = async (body) => {
        // A linked person (the daemon found their account on the relay): read their Membership before they are heard.
        const accountId = typeof body.accountId === "string" ? body.accountId : "";
        const tapped = body.kind === "tap" || body.kind === "card-reply";
        if (tapped && members && accountId) {
          const pondId = pondOfTap(running, body);
          if (pondId) await members.prime(pondId, accountId);
        }
        // A tap on a Room card's button goes through the one seam (`mirror/room-card-taps.ts`), not the message path.
        if (tapped) return handleMirrorTap(running, body);
        return handleMirrorInbound(running, body);
      };
    }
    return running;
  } catch (error) {
    logger.warn("room mirror did not start", { error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

type RoomMirrorDeps = Parameters<typeof startRoomMirrors>[0];

/**
 * The host's Room mirror, kept in step with Cliq's settings without a host restart (a restart would stop running chats).
 * The settings are read again whenever the daemon asks (`{kind: "reload"}`, sent after the wizard saved a token or owner,
 * after a Pond was linked, and when the daemon starts), on a status ask, and before every inbound message. A mirror that
 * is not running starts the moment the settings are all there; one whose webhook, secret or owner changed is stopped and
 * started again with the new ones. Linked Ponds need no help: the mirror reads its bindings per post.
 */
export function manageRoomMirrors(d: RoomMirrorDeps): { ensure(): RunningCliqMirror | null; stop(): void } {
  const inner: MirrorLink = { inbound: null };
  let running: RunningCliqMirror | null = null;
  let print = "";
  const settingsOf = (): string => {
    try {
      const config = d.settings ?? currentCliqSettings();
      if (!config.cliqWebhookUrl || !config.cliqTwoWay) return "";
      return [
        config.cliqWebhookUrl,
        config.cliqTwoWay.relaySecret,
        config.cliqTwoWay.relayId ?? "",
        config.cliqTwoWay.ownerId,
        config.cliqTwoWay.ownerEmail ?? "",
      ].join("\u0000");
    } catch {
      return "";
    }
  };
  const ensure = (): RunningCliqMirror | null => {
    const next = settingsOf();
    if (next === print && (running !== null || next === "")) return running;
    if (running) {
      running.stop();
      logger.info("room mirror: Cliq settings changed, restarting the mirror");
    }
    running = null;
    inner.inbound = null;
    print = next;
    if (next === "") return null;
    running = startRoomMirrors({ ...d, link: inner });
    // A start that failed is tried again at the next ask rather than remembered as done.
    if (!running) print = "";
    return running;
  };
  d.link.inbound = async (body) => {
    const mirror = ensure();
    if (body.kind === "reload") return { ok: true, running: mirror !== null };
    return inner.inbound ? inner.inbound(body) : null;
  };
  ensure();
  return {
    ensure,
    stop: () => {
      running?.stop();
      running = null;
      inner.inbound = null;
    },
  };
}
