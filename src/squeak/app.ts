import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import type { FleetDucklings } from "../fleet/types.js";
import { PondStreamsFeed } from "../fleet/pond-streams-feed.js";
import type { PondBoardRowWire, PondMemoryWire } from "../shared/shapes.js";
import { setThreadArchived, type ThreadArchiveResult } from "../fleet/thread-archive.js";
import { ProjectInference, readKnownPonds } from "../fleet/project-inference.js";
import { fileURLToPath } from "node:url";
import { startupPhase } from "./startup.js";
import { appOwnsSignals, shutdownOnSignals } from "./early-listen.js";
import { CliqChannel } from "../cliq/channel.js";
import { CliqWebhook } from "../cliq/client.js";
import { CliqHandlers } from "../cliq/handlers.js";
import { CliqMirrorSetup } from "../cliq/mirror-setup.js";
import { claudeCliRunner, FleetAssistant } from "../fleet/assistant.js";
import { ClaudeLimitsStore } from "../fleet/claude-limits.js";
import { ClaudeLimitsRefresher } from "../fleet/claude-limits-refresh.js";
import { ClaudeAccountSwitcher } from "../fleet/claude-accounts.js";
import { fetchClaudeUsage } from "../usage/claude-usage-api.js";
import { ChatPresetsStore } from "../fleet/chat-presets.js";
import { SendDefaultStore } from "../fleet/send-default.js";
import {
  channelFilter,
  NotifySettingsStore,
  PushCounter,
  shouldPushRoomMomentTo,
  wantsAllFinishes,
  type NotifyChannel,
} from "../fleet/notify-settings.js";
import { RoomMomentNotifier } from "../fleet/room-moments.js";
import { UsageStats } from "../usage/usage-stats.js";
import { HooksSetup } from "../fleet/hooks-setup.js";
import { externalHookAgents } from "../fleet/external-hooks.js";
import { FleetController } from "../fleet/fleet-controller.js";
import { HandsGrantsReader } from "../fleet/hands-grants.js";
import { BackgroundWorkReader } from "../fleet/background-work.js";
import { SubagentActivityReader } from "../fleet/subagent-activity.js";
import { FleetReplyRouter } from "../fleet/reply-router.js";
import type { HooksDeps } from "../fleet/control/hooks.js";
import { AddonHost } from "../addon-host.js";
import { addonConfigFor, type AddonConfigSource } from "./addon-config.js";
import { lastAgentMessage } from "../fleet/last-agent-message.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { CloudControl } from "../cloud/control.js";
import { HostedCloud, deferMoveRequested, hostedRelayUrl } from "../cloud/hosted.js";
import { activeLocation, createCloudStore, readCloudConfig } from "../cloud/config.js";
import { movePath, sealGatewayMove } from "../cloud/move.js";
import { SwitchableStore } from "../cloud/switchable-store.js";
import { RemoteBridge } from "../remote/remote-bridge.js";
import { LocalAdvertiser, LocalChannelServer } from "../remote/local-channel.js";
import { MirrorStore } from "../remote/mirror-store.js";
import { createFleetRuntime, type FleetRuntime } from "../fleet/runtime.js";
import { defaultHookInstallPaths } from "../fleet/hook-install.js";
import { NativeReplier } from "../fleet/native-reply.js";
import { NativeHostClient, tokenFromFile } from "../native/client.js";
import { DEFAULT_HOST_PORT } from "../native/server.js";
import { NotificationChoicesStore, noticeWanted } from "../native/notification-choices.js";
import { TelegramAvatar } from "../telegram/avatar.js";
import { TelegramStatus } from "./telegram-status.js";
import { TelegramHost } from "../telegram/telegram-host.js";
import { buildCliqLinks, createCliqChannel } from "../cliq/cliq-host.js";
import type { CliqLinks } from "../cliq/cliq-links.js";
import { LinkedAccounts } from "../cliq/linked-accounts.js";
import { CliqStore } from "../cliq/cliq-store.js";
import { hookStatus } from "./hook-status.js";
import { VoiceHost } from "../voice/voice-host.js";
import { MachineHost } from "./machine-host.js";
import type { SqueakMachine } from "./machine.js";
import { controlTable } from "./control-table.js";
import { remoteBridgeDeps } from "./remote-deps.js";
import { claimPath, OrphanWatch, realOrphanWatchDeps } from "./orphan-watch.js";
import { loadMacVersion } from "../cloud/client-version.js";
import { ChannelsSetup, RESTART_DELAY_MS } from "./channels-setup.js";
import { resolveSqueakEnvPath } from "./paths.js";
import { TelegramClient } from "../telegram/client.js";
import { logger } from "../utils/logger.js";
import { runStopSteps, type StopStep } from "./shutdown.js";
import { openInSqueakLink } from "../fleet/open-link.js";
import type { SqueakConfig } from "./config.js";

/**
 * Squeak: a notification-only daemon with its own bot.
 *
 * Deliberately separate from the bridge. The bridge is a conversation — you
 * navigate it and talk to agents through it. This is a pager, and mixing the
 * two in one chat means status pings bury the conversation and vice versa.
 */
/** The add-ons loaded for this run (src/addons.ts): every distributed one, and any `SQUEAK_ADDONS` names. */
let addonHost: AddonHost | null = null;

/**
 * Call once before `new SqueakApp` (after the config has put `.env` into `process.env`). Loads the add-ons and runs
 * their start-up maintenance, enabled or not (the host add-on puts back what Squeak's old relay changed, which
 * protects installs whose relay add-on is gone).
 */
export async function loadSqueakAddons(config: AddonConfigSource): Promise<void> {
  addonHost = new AddonHost(config.supportDir);
  await addonHost.load(addonConfigFor(config));
}

/** What a surface hears when it asks for a host app's feature and no add-on offers it. */
const HOST_OFF = "That needs an app Squeak reads. Add it in Squeak › Settings › Extensions.";

export class SqueakApp {
  private readonly config: SqueakConfig;
  private readonly telegram: TelegramClient | null;
  /** Sets the bot's profile photo to Squeak's logo; the Mac app's route and the phone's `telegramAvatar` end in it. */
  private readonly telegramAvatar: TelegramAvatar;
  private readonly telegramStatus: TelegramStatus;
  /** Telegram and Cliq setup (channels-setup.ts); the phone's signed `telegram` and `cliq` commands end in it. */
  private readonly channelsSetup: ChannelsSetup;
  /** The in-app Cliq setup: the handlers to paste and when the first tap arrived (`/control/cliq/handlers`). */
  private readonly cliqHandlers: CliqHandlers;
  /** Room in Cliq, guided (`/control/cliq/mirror`). */
  private readonly cliqMirror: CliqMirrorSetup;
  /** Linking Cliq people to Squeak accounts; null until Cliq is two-way here. */
  private cliqLinks: CliqLinks | null = null;
  private readonly cliqLinked = new LinkedAccounts(() => this.cliqLinks);
  /** What Telegram and Cliq may push (notify-settings.json), edited from the Mac app and the phone. */
  private readonly notifySettings: NotifySettingsStore;
  private readonly projectInference: ProjectInference;
  /** What a message to a working chat does when it names no mode (send-default.json). */
  private readonly sendDefault: SendDefaultStore;
  /** New chat presets (chat-presets.json): one setting for the Mac app, the phone and the web. */
  private readonly chatPresets: ChatPresetsStore;
  /** Cards each channel pushed today, for the Mac app's "Fewer?" tip. */
  private readonly pushCounter = new PushCounter();
  private readonly runtime: FleetRuntime;
  private readonly controller: FleetController;
  /** The add-ons (host add-ons...): which are loaded and enabled, and the registries core consumes. */
  private readonly addons: AddonHost;
  /** Host app chats through their add-on's replier, terminal agents typed into; what every Mac-side surface uses. */
  private readonly router: FleetReplyRouter;
  /** Talks to `squeak host`; calls fail with "not running" when it is down, which never breaks the daemon. */
  private readonly nativeHost: NativeHostClient;
  /** The host's Pond Streams as `/state.pondStreams` carries them; a plain read that refreshes in the background. */
  private readonly pondStreamsFeed = new PondStreamsFeed({ fetch: () => this.nativeHost.pondStreams() });
  /** Each Pond's unseen Memory count (10.3), read the same way. */
  private readonly memoryUnseenFeed = new PondStreamsFeed<Record<string, PondMemoryWire>>({
    fetch: () => this.nativeHost.memoryUnseen(),
  });
  /** Each Pond's Board (spec 30), read the same way. */
  private readonly boardFeed = new PondStreamsFeed<Record<string, PondBoardRowWire[]>>({
    fetch: () => this.nativeHost.board(),
  });
  /** Each Pond's unread and mentions for `/state.deskGlance.rooms` (27.1), read the same way. */
  private readonly roomUnreadFeed = new PondStreamsFeed<Record<string, { unread: number; mentions: number }>>({
    fetch: () => this.nativeHost.roomUnread(),
  });
  private readonly remote: RemoteBridge | null;
  /** The phone channel's store, behind a switch so a move to Catalyst (or back) needs no restart; null when none is set up. */
  private readonly cloud: SwitchableStore | null;
  private readonly cloudControl: CloudControl;
  /** Squeak's hosted cloud: signing in provisions this Mac's own key (cloud/hosted.ts). */
  private readonly hosted: HostedCloud;
  /** The direct same-Wi-Fi path to a paired phone (remote/local-channel.ts); null when off. */
  private readonly localChannel: LocalChannelServer | null;
  private readonly cliq: CliqChannel | null;
  private cliqStore: CliqStore | null = null;
  private readonly roomMoments: RoomMomentNotifier;
  /** The Cliq webhook the channel posts through, for one-off notes (an awake session's end). */
  private cliqWebhook: CliqWebhook | null = null;
  /** Everything voice: calls, the call-in inbox, the realistic voice, the gateway (src/voice/voice-host.ts). */
  private readonly voiceHost: VoiceHost;
  /** Plain-language questions from Cliq, answered through the Mac's own `claude`. */
  private readonly assistant: FleetAssistant;
  /** Claude's plan limits, as the assistant's own `claude` runs last reported them. */
  private readonly claudeLimits: ClaudeLimitsStore;
  private readonly backgroundWork = new BackgroundWorkReader();
  private readonly subagents = new SubagentActivityReader(this.backgroundWork);
  private readonly claudeRefresher: ClaudeLimitsRefresher;
  /** What Squeak Hands holds, for the Mac app's permission explainer (GET /control/hands/grants). */
  private readonly handsGrants = new HandsGrantsReader();
  /** The Mac's awake session, heat, hotspot, lid, energy mode and controls (machine-host.ts). */
  private readonly machine: MachineHost;
  private projectIconsTimer: NodeJS.Timeout | null = null;
  /** Detailed usage for the phone's Usage › Details (usage/usage-stats.ts). */
  private readonly usageStats: UsageStats;
  /** The Telegram poll loop and handlers (src/telegram/telegram-host.ts); null without a bot token. */
  private telegramHost: TelegramHost | null = null;
  private stopped = false;
  /** Cleans up if Squeak.app is dragged to the Trash; armed only for an app-managed daemon (app-install.json). */
  private orphanWatch: OrphanWatch | null = null;

  constructor(config: SqueakConfig, machine: SqueakMachine = {}) {
    this.config = config;
    this.addons = addonHost ?? new AddonHost(config.supportDir);
    this.machine = new MachineHost({
      config,
      effects: machine,
      addons: this.addons,
      changed: () => this.remote?.changed(),
      announce: (text) => this.announce(text),
      workingChat: () => this.runtime?.monitor.snapshot.active.some((s) => s.state === "working") === true,
      phoneSeenWithin: (ms) => this.remote?.phoneSeenWithin(ms) === true,
      phoneLive: () => this.localChannel?.hasPhone() === true && this.remote?.isPhoneOpen() === true,
      phoneOpen: () => this.remote?.isPhoneOpen() === true,
    });
    this.usageStats = new UsageStats({ cachePath: path.join(config.supportDir, "usage-stats.json") });
    this.telegram = config.botToken ? new TelegramClient(config.botToken) : null;
    const telegram = this.telegram;
    this.telegramAvatar = new TelegramAvatar({ telegram });
    this.notifySettings = new NotifySettingsStore(path.join(config.supportDir, "notify-settings.json"));
    this.sendDefault = new SendDefaultStore(path.join(config.supportDir, "send-default.json"));
    this.chatPresets = new ChatPresetsStore(path.join(config.supportDir, "chat-presets.json"), () => {
      try {
        return this.addons.chatModels();
      } catch {
        return [];
      }
    });
    this.voiceHost = new VoiceHost({
      config,
      cloud: () => this.cloud,
      monitor: () => this.runtime.monitor,
      router: () => this.router,
      addons: this.addons,
      notifySettings: this.notifySettings,
      backgroundWork: this.backgroundWork,
      hostOff: HOST_OFF,
      changed: () => this.remote?.changed(),
      announce: (text) => this.announce(text),
      pushToChannel: (channel, text) => this.pushToChannel(channel, text),
    });
    this.telegramStatus = new TelegramStatus({
      sender: telegram ? { sendMessage: (chatId, text) => telegram.sendMessage(chatId, text) } : null,
      allowedChatIds: config.allowedChatIds,
      redact: config.botToken ? [config.botToken] : [],
    });
    this.channelsSetup = new ChannelsSetup({
      envPath: resolveSqueakEnvPath(),
      namesPath: path.join(config.supportDir, "telegram-chats.json"),
      status: this.telegramStatus,
      live: () => ({ cliqOneWay: Boolean(config.cliqWebhookUrl), cliqTwoWay: Boolean(config.cliqTwoWay) }),
      // launchd's KeepAlive starts the daemon again, now with the saved settings.
      restart: () => {
        logger.info("channel settings changed; restarting to use them");
        process.exit(0);
      },
    });
    this.cliqHandlers = new CliqHandlers({
      envPath: resolveSqueakEnvPath(),
      supportDir: config.supportDir,
      cloud: () => activeLocation(readCloudConfig(config.supportDir), config.remoteDatabaseUrl),
      restart: () => {
        logger.info("cliq handlers regenerated; restarting to verify with the new secret");
        setTimeout(() => process.exit(0), RESTART_DELAY_MS).unref();
      },
    });
    this.cliqMirror = new CliqMirrorSetup({
      envPath: resolveSqueakEnvPath(),
      supportDir: config.supportDir,
      handlers: this.cliqHandlers,
      hostMirrorRunning: () =>
        this.nativeHost.mirrorInbound({ kind: "status" }).then(
          () => true,
          () => false,
        ),
    });
    startupPhase("database");
    this.projectInference = new ProjectInference({
      supportDir: config.supportDir,
      ponds: () => readKnownPonds(config.supportDir, path.join(config.supportDir, "native.db")),
    });
    this.runtime = createFleetRuntime({
      projects: this.projectInference,
      pondIdOf: (session) => this.remote?.pondIdOf(session) ?? null,
      annotator: { annotate: (sessions) => this.addons.annotateSessions(sessions) },
      observers: () => this.addons.observers(),
      watch: () => this.addons.watchSpecs(),
      liveness: this.addons.liveness(),
      acceptHooks: () => this.externalOn(),
      stateFields: () => this.addons.stateFields(),
      // Each Pond's Streams (11.3a): the last copy of the host's cached snapshot, refreshed off the `/state` read.
      pondStreams: () => this.pondStreamsFeed.read(),
      pondMemory: () => this.memoryUnseenFeed.read(),
      pondBoard: () => this.boardFeed.read(),
      roomUnread: () => this.roomUnreadFeed.read(),
      // The Streams route is always on, so its feed says whether the session host answers (the duck's offline mood).
      hostReachable: () => this.pondStreamsFeed.reachable(),
      cloudHosted: () => this.hosted.view(),
      // Read-only; a missing file (host never run) is simply no native chats.
      nativeDbPath: path.join(config.supportDir, "native.db"),
      stateDbPath: config.dbPath,
      supportDir: config.supportDir,
      hookPort: config.hookPort,
      pollIntervalMs: config.pollIntervalMs,
      activeWindowMs: config.activeWindowMs,
      idleAfterMs: config.idleAfterMs,
      contextPressurePercent: config.contextPressurePercent,
      codexQuotaWarnPercent: config.codexQuotaWarnPercent,
    });

    this.addons.bind({
      snapshot: () => this.runtime.monitor.snapshot,
      refresh: () => void this.runtime.monitor.refresh(),
    });
    // Enabling or disabling an add-on shows on the next refresh, which this asks for now.
    this.addons.onChange(() => {
      this.runtime.monitor.rewatch();
      this.router.attachListeners();
      void this.refreshProjectIcons();
      this.remote?.changed();
    });
    this.nativeHost = new NativeHostClient({
      baseUrl: `http://127.0.0.1:${Number.parseInt(process.env.SQUEAK_HOST_PORT ?? "", 10) || DEFAULT_HOST_PORT}`,
      token: tokenFromFile(defaultHookInstallPaths(config.supportDir).tokenPath),
    });
    this.router = new FleetReplyRouter({
      hosts: () => this.addons.repliers(),
      externalOn: () => this.externalOn(),
      native: new NativeReplier({
        client: this.nativeHost,
        lastMessage: (session) =>
          session.transcriptPath ? lastAgentMessage(session.agent, session.transcriptPath) : null,
      }),
      sessions: () => this.runtime.monitor.snapshot.sessions,
    });
    this.runtime.setCanReply((session) => this.router.canReply(session));
    // A Squeak chat's background helpers come from the session host, read on every refresh (a read in flight is shared).
    let ducklingsRead: Promise<Map<string, FleetDucklings>> | null = null;
    // The chat the Mac has in front gets no notice (01.5b): read here too, so it is fresh before the notices are decided.
    let focusedKey: string | null = null;
    this.runtime.monitor.notices.setFocused(() => focusedKey);
    // 19.14 (flag `notificationChoices`): the person's choices drop the notices they turned off; flag off keeps all.
    const choices = new NotificationChoicesStore(this.config.supportDir);
    this.runtime.monitor.notices.setWanted((kind) => {
      const active = choices.active();
      return !active || noticeWanted(active, kind);
    });
    const readFocus = (): Promise<void> =>
      this.nativeHost.focus().then(
        (id) => void (focusedKey = id ? `squeak-native:${id}` : null),
        () => void (focusedKey = null),
      );
    this.runtime.setNativeDucklings(async () => {
      const focusRead = readFocus();
      const helpers = await readHelpers();
      await focusRead;
      return helpers;
    });
    const readHelpers = (): Promise<Map<string, FleetDucklings>> => {
      if (ducklingsRead) return ducklingsRead;
      ducklingsRead = this.nativeHost
        .listSessions()
        .then(
          (rows) =>
            new Map(
              rows.flatMap((row) => (row.ducklings?.items.length ? [[row.id, row.ducklings] as const] : [])),
            ) as Map<string, FleetDucklings>,
          () => new Map<string, FleetDucklings>(),
        )
        .then((map) => {
          ducklingsRead = null;
          return map;
        });
      return ducklingsRead;
    };
    // A finished turn's last message, read in full, tells the fleet whether it ends on a question for you.
    this.runtime.setLastMessage((session) =>
      session.hostId && session.hostSessionId
        ? this.router.lastTurnText(session.hostSessionId!)
        : session.transcriptPath
          ? lastAgentMessage(session.agent, session.transcriptPath)
          : null,
    );

    // Answers an agent's pending question or plan, for the Mac app and the phone (docs/answering-questions.md): the
    // host that runs the chat validates it against the question as it is pending now and delivers it.
    const answers = {
      pending: (sessionId: string) => this.router.answers(sessionId)?.pending(sessionId) ?? null,
      answer: async (
        sessionId: string,
        input: Parameters<NonNullable<ReturnType<FleetReplyRouter["answers"]>>["answer"]>[1],
      ) => {
        const host = this.router.answers(sessionId);
        return host
          ? host.answer(sessionId, input)
          : ({ status: "refused", reason: "That chat's app isn't added to Squeak." } as const);
      },
    };

    // The phone channel, when a Firebase project is configured. Same replier,
    // same busy rules; the bridge adds pairing and signature checks on top.
    // cloud.json decides Firebase or Catalyst; absent, Firebase from SQUEAK_REMOTE_DATABASE_URL as always.
    const cloudFile = readCloudConfig(config.supportDir);
    const cloudLocation = activeLocation(cloudFile, config.remoteDatabaseUrl);
    this.cloud = cloudLocation
      ? new SwitchableStore(
          createCloudStore(cloudLocation, { onUnauthorized: () => this.hosted.onUnauthorized() }),
          cloudLocation,
        )
      : null;
    this.hosted = new HostedCloud({
      supportDir: config.supportDir,
      url: hostedRelayUrl(),
      current: () => this.cloud?.location ?? null,
      legacy: () => {
        const location = this.cloud?.location;
        if (!location) return null;
        if (location.provider === "firebase") return config.legacyShared ? "shared" : "firebase";
        return location.hosted ? null : "catalyst-own";
      },
      channelId: () => {
        try {
          const raw = JSON.parse(fs.readFileSync(path.join(config.supportDir, "remote.json"), "utf8")) as {
            channelId?: unknown;
          };
          return typeof raw.channelId === "string" ? raw.channelId : null;
        } catch {
          return null;
        }
      },
      moveTo: (target) => this.cloudControl.moveTo(target),
      deferMove: () => deferMoveRequested(config.supportDir),
      onSettled: () => void this.linkHeldTicket(),
      restart: () => {
        logger.info("hosted cloud changed; restarting to use it");
        process.exit(0);
      },
    });
    const bridgeProjectId =
      config.remoteProjectId ??
      (cloudLocation?.provider === "catalyst" ? (cloudFile?.catalyst?.projectId ?? "catalyst") : null);
    this.cloudControl = new CloudControl({
      supportDir: config.supportDir,
      hosted: this.hosted,
      onUnauthorized: () => this.hosted.onUnauthorized(),
      // Never used when no store is set up: the routes then answer that Firebase is not set up.
      store: this.cloud ?? new SwitchableStore(new RtdbRest("https://unset.firebaseio.com"), null),
      firebase: () => ({ databaseUrl: config.remoteDatabaseUrl, projectId: config.remoteProjectId }),
      announceMove: async (target) => {
        // Both channels, on the store they are on now: the phones' and the add-on's.
        await this.remote?.announceMove(target);
        const relay = this.config.voiceRelay;
        if (relay && this.cloud)
          await this.cloud.set(movePath(relay.channel), sealGatewayMove(relay.key, target, Date.now()));
      },
    });
    const cloudStore = bridgeProjectId ? this.cloud : null;
    // The direct path mirrors every document the bridge writes, so both transports show the same sealed ones.
    const localMirror = cloudStore && config.remoteLocal ? new MirrorStore(cloudStore) : null;
    this.remote =
      bridgeProjectId && cloudStore
        ? new RemoteBridge(
            remoteBridgeDeps({
              config,
              projectId: bridgeProjectId,
              // The Realtime Database when configured: streamed, billed by bytes not reads.
              store: localMirror ?? cloudStore,
              cloudLocation,
              cloud: this.cloud,
              localChannel: () => this.localChannel,
              addons: this.addons,
              router: this.router,
              runtime: this.runtime,
              subagents: this.subagents,
              claudeLimits: () => this.claudeLimits?.latest() ?? null,
              // The phone's Refresh on Usage: the same once-a-minute refresher as the Mac's button.
              refreshUsage: () => this.claudeRefresher.refresh(),
              usageStats: this.usageStats,
              machine: this.machine,
              telegramAvatar: this.telegramAvatar,
              channelsSetup: this.channelsSetup,
              voice: this.voiceHost.phone(),
              notify: {
                state: () => this.notifyView(),
                apply: (request) => this.applyNotify(request),
              },
              sendDefault: {
                state: () => this.sendDefault.mode,
                apply: (request) => this.applySendDefault(request),
              },
              claudeAccounts: {
                state: () => this.claudeAccountsView(),
                apply: (request) => this.applyClaudeAccount(request),
              },
              presets: {
                state: () => this.chatPresets.snapshot(),
                apply: (request) => this.applyPresets(request),
              },
              // A signed phone may start a chat in a listed workspace; the bridge re-reads the list per command.
              answers,
              archiveThread: (key, archived) => this.setThreadArchived(key, archived),
              newChatHost: () => this.newChatHost(),
              announce: (text) => this.announce(text),
              hostOff: HOST_OFF,
            }),
          )
        : null;
    const bridge = this.remote;
    this.localChannel =
      bridge && localMirror
        ? new LocalChannelServer({
            mirror: localMirror,
            access: () => bridge.localAccess(),
            port: config.remoteLocalPort,
            advertiser: new LocalAdvertiser(),
          })
        : null;

    // The Mac app answers chats through the same replier as Telegram, over
    // the loopback ingress, gated by the hook token.
    this.runtime.ingress.setControl(
      controlTable({
        config,
        answers,
        cloudControl: this.cloudControl,
        hosted: this.hosted,
        cloud: this.cloud,
        remote: this.remote,
        linkHeldTicket: () => this.linkHeldTicket(),
        addons: this.addons,
        newChatHost: () => this.newChatHost(),
        hostOff: HOST_OFF,
        telegramStatus: this.telegramStatus,
        router: this.router,
        runtime: this.runtime,
        subagents: this.subagents,
        refreshClaudeUsage: () => this.claudeRefresher.refresh(),
        handsGrants: this.handsGrants,
        machine: this.machine,
        projectInference: this.projectInference,
        setThreadArchived: (key, archived) => this.setThreadArchived(key, archived),
        notifyView: () => this.notifyView(),
        applyNotify: (request) => this.applyNotify(request),
        sendDefault: this.sendDefault,
        applySendDefault: (request) => this.applySendDefault(request),
        claudeAccounts: this.claudeAccounts,
        applyClaudeAccount: (request) => this.applyClaudeAccount(request),
        chatPresets: this.chatPresets,
        applyPresets: (request) => this.applyPresets(request),
        telegramAvatar: this.telegramAvatar,
        cliqHandlers: this.cliqHandlers,
        cliqMirror: this.cliqMirror,
        cliqLinked: this.cliqLinked,
        voice: this.voiceHost.control(),
        hooks: this.hooksSetup(),
      }),
    );

    this.runtime.monitor.setWidenFinishes(() => wantsAllFinishes(this.notifySettings.settings));
    this.claudeLimits = new ClaudeLimitsStore(path.join(config.supportDir, "claude-limits.json"));
    this.runtime.setClaudeLimits(() => this.claudeLimits.latest());
    this.runtime.setAwake(() => this.machine.view(this.sendDefault.mode));
    const claudeRunner = claudeCliRunner(config.claudeBin, path.join(config.supportDir, "assistant"), (limits) =>
      this.claudeLimits.record(limits),
    );
    this.assistant = new FleetAssistant(claudeRunner);
    // Only a Refresh press reaches this: no timer, no model call, and the
    // Keychain is read only then.
    this.claudeRefresher = new ClaudeLimitsRefresher(this.claudeLimits, () => fetchClaudeUsage());
    // Room moments that need a person (fleet/room-moments.ts): three kinds, each through the channel's push rules.
    this.roomMoments = new RoomMomentNotifier({
      port: this.nativeHost,
      file: path.join(config.supportDir, "room-moments.json"),
      sinks: [
        {
          channel: "telegram",
          allowed: (kind) =>
            this.telegram !== null &&
            shouldPushRoomMomentTo("telegram", kind, this.notifySettings.settings, Date.now()),
          push: (card) => this.controller.pushRoomCard(card.text, card.buttons),
        },
        {
          channel: "cliq",
          allowed: (kind) =>
            this.cliq !== null && shouldPushRoomMomentTo("cliq", kind, this.notifySettings.settings, Date.now()),
          push: (card) => this.cliq!.pushRoomCard(card.text, card.buttons),
        },
      ],
    });
    this.cliqLinks = buildCliqLinks({
      config,
      cloud: () => activeLocation(readCloudConfig(config.supportDir), config.remoteDatabaseUrl),
      accountUrl: () => this.hosted.view().accountUrl ?? null,
    });
    this.cliq = createCliqChannel({
      links: this.cliqLinks,
      config,
      cloud: () => this.cloud,
      monitor: () => this.runtime.monitor,
      store: () => this.runtime.store,
      cliqStore: () => (this.cliqStore ??= new CliqStore(this.runtime.store.sharedDb())),
      router: () => this.router,
      claudeLimits: () => this.claudeLimits.latest(),
      notifySettings: this.notifySettings,
      pushCounter: this.pushCounter,
      roomMoments: this.roomMoments,
      cliqHandlers: this.cliqHandlers,
      mirrorInbound: (body) => this.nativeHost.mirrorInbound(body),
      mirrorSetup: this.cliqMirror,
      assistant: this.assistant,
      hookStatus: () => hookStatus(config),
      onWebhook: (webhook) => {
        this.cliqWebhook = webhook;
      },
    });
    this.voiceHost.init();

    this.controller = new FleetController({
      telegram: this.telegram,
      store: this.runtime.store,
      monitor: this.runtime.monitor,
      ingress: this.runtime.ingress,
      diff: this.runtime.diff,
      // No conversation view to hand a chat to — but a finished chat can be
      // answered in place, which is what the replier is for.
      openHostSession: null,
      replier: this.router,
      nativeResponder: {
        respond: (requestId, decision, message) => this.nativeHost.respond(requestId, decision, message),
      },
      roomMoments: this.roomMoments,
      // Telegram buttons only open https links, so the card points at a static page on GitHub Pages
      // (published by ios/scripts/release.sh) that hands off to the phone app.
      phoneLink: (hostSessionId) => (this.remote?.hasPairedPhone() ? openInSqueakLink(hostSessionId) : null),
      notify: channelFilter(this.notifySettings, "telegram", Date.now, this.pushCounter),
      fallbackChatIds: config.allowedChatIds ? Array.from(config.allowedChatIds) : [],
    });
    this.telegramHost = telegram
      ? new TelegramHost({
          telegram,
          allowedChatIds: config.allowedChatIds,
          pollTimeoutSeconds: config.pollTimeoutSeconds,
          status: this.telegramStatus,
          controller: () => this.controller,
          monitor: () => this.runtime.monitor,
          claudeLimits: () => this.claudeLimits.latest(),
          hookStatus: () => hookStatus(config),
          stopped: () => this.stopped,
        })
      : null;
  }

  async start(): Promise<void> {
    appOwnsSignals();
    const onSignal = shutdownOnSignals(() => this.stop());
    process.on("SIGINT", () => onSignal("SIGINT"));
    process.on("SIGTERM", () => onSignal("SIGTERM"));
    // The old core.db mirror is gone; drop a stale copy (and its WAL files) left in the support dir.
    for (const suffix of ["", "-wal", "-shm"])
      fs.rmSync(path.join(this.config.supportDir, `core.db${suffix}`), { force: true });
    // Answer first: hooks, /state and the control routes work from here on, before the slow work below.
    await this.runtime.ingress.start().catch((error: unknown) => {
      logger.warn("fleet hook ingress failed to start; falling back to polling only", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    // Before the controller, which starts the monitor: the first push must reach Cliq too.
    this.cliq?.start();
    this.roomMoments.start();
    this.voiceHost.start();
    if (this.config.caffeinate) this.machine.watchFleet(this.runtime.monitor);
    await this.machine.start();
    // The first read of every transcript (seconds, once; then only changed files), off the start's path.
    setTimeout(() => void this.usageStats.scan(), 30_000).unref?.();
    await this.machine.startWatching();
    // The host's repository icons, read now and every few minutes (they change when someone sets one).
    void this.refreshProjectIcons();
    this.projectIconsTimer = setInterval(() => void this.refreshProjectIcons(), 5 * 60_000);
    this.projectIconsTimer.unref?.();
    startupPhase("fleet");
    await this.controller.start();
    startupPhase("listening");
    void this.addons.start();
    this.remote?.start();
    this.hosted.start();
    void this.linkHeldTicket();
    // Never fatal: the cloud path carries on if the port or the network is not available.
    await this.localChannel?.start().catch((error: unknown) => {
      logger.warn("direct phone path did not start", { error: error instanceof Error ? error.message : String(error) });
    });
    if (this.telegramHost) {
      await this.telegramHost.start();
    } else {
      logger.info("telegram is off: no SQUEAK_BOT_TOKEN; the fleet, phone channel and Cliq still run");
    }

    loadMacVersion(this.config.supportDir);
    if (fs.existsSync(claimPath(this.config.supportDir))) {
      const cliJs = fileURLToPath(new URL("./cli.js", import.meta.url));
      this.orphanWatch = new OrphanWatch(
        realOrphanWatchDeps(this.config.supportDir, cliJs, (message) => logger.info(message)),
      );
      this.orphanWatch.start();
    }

    startupPhase("ready");
    logger.info("squeak started", { hookPort: this.config.hookPort });
    if (this.telegramHost) {
      await this.telegramHost.pollLoop();
    } else {
      // Nothing to poll: stay alive for the ingress, relay and Cliq until stopped.
      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          if (this.stopped) {
            clearInterval(timer);
            resolve();
          }
        }, 1000);
      });
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    this.machine.stopTimers();
    this.orphanWatch?.stop();
    // Each step is logged by name if it fails or hangs, and the rest still run (the undo steps matter most:
    // heat, lid actions and awake put the Mac's sleep, fans and frozen apps back). Bounded as a whole.
    const steps: StopStep[] = [
      ...this.machine.stopSteps(),
      {
        name: "project-icons timer",
        run: () => {
          if (this.projectIconsTimer) clearInterval(this.projectIconsTimer);
        },
      },
      { name: "remote", run: () => this.remote?.stop() },
      { name: "hosted", run: () => this.hosted.stop() },
      { name: "local channel", run: () => this.localChannel?.stop() },
      { name: "cliq", run: () => this.cliq?.stop() },
      { name: "room moments", run: () => this.roomMoments.stop() },
      ...this.voiceHost.stopSteps(),
      { name: "add-ons", run: () => this.addons.stop() },
      { name: "reply router", run: () => this.router.stop() },
      { name: "fleet controller", run: () => this.controller.stop() },
    ];
    const failed = await runStopSteps(steps);
    if (failed.length) logger.warn("squeak stopped with problems", { steps: failed });
    logger.info("squeak stopped");
  }

  /** Agent hooks from the Mac app (fleet/hooks-setup.ts) for the ingress's `/control/hooks*` routes. */
  private hooksSetup(): NonNullable<HooksDeps["hooks"]> {
    const setup = new HooksSetup({
      supportDir: this.config.supportDir,
      port: this.config.hookPort,
      agents: () => this.externalAgents(),
    });
    return {
      enabled: () => this.externalOn(),
      status: () => setup.status(),
      install: () => setup.install(),
      uninstall: () => setup.uninstall(),
    };
  }

  /** Which external agents (Claude Code, Codex) the owner turned on: hooks and hook events exist only for these. */
  private externalAgents(): { claude: boolean; codex: boolean } {
    return externalHookAgents(this.addons.enabledIds());
  }

  private externalOn(): boolean {
    const agents = this.externalAgents();
    return agents.claude || agents.codex;
  }

  /** The enabled add-on's new-chat pieces, or null when none is on. */
  private newChatHost() {
    return this.addons.newChat();
  }

  private notifyView() {
    return {
      ...this.notifySettings.snapshot(),
      channels: { telegram: Boolean(this.config.botToken), cliq: Boolean(this.config.cliqWebhookUrl) },
      pushedToday: this.pushCounter.today(),
    };
  }

  /** The one place the send default changes: `POST /control/send-default` and the phone's signed `sendDefault`. */
  private applySendDefault(request: unknown) {
    const outcome = this.sendDefault.apply(request);
    return outcome.ok ? { ok: true as const, state: outcome.mode } : outcome;
  }

  /** The one place a setting changes: the Mac app's route and the phone's signed `notify` command both end here. */
  private applyNotify(request: unknown) {
    const outcome = this.notifySettings.apply(request);
    return outcome.ok ? { ok: true as const, state: this.notifyView() } : outcome;
  }

  private readonly claudeAccounts = new ClaudeAccountSwitcher();

  /** The saved Claude accounts for the phone's view: only when this Mac can switch (claude-swap and two accounts). */
  private claudeAccountsView() {
    const list = this.claudeAccounts.list();
    return list.available ? list : null;
  }

  /**
   * The one place the Claude account changes: the Mac app's route and the phone's signed `claudeAccount` command
   * both end here. Exactly `{ use: name }`. Afterwards the usage reading is asked to refresh (it reads Claude Code's
   * own sign-in, so it now reports the new account; the refresher's own one-a-minute guard may answer from cache).
   */
  private async applyClaudeAccount(request: unknown) {
    const keys = typeof request === "object" && request !== null && !Array.isArray(request) ? Object.keys(request) : [];
    if (keys.length !== 1 || keys[0] !== "use") {
      return { ok: false as const, reason: "Not a Claude account request this Mac understands." };
    }
    const outcome = await this.claudeAccounts.use((request as { use: unknown }).use);
    if (!outcome.ok) return outcome;
    void this.claudeRefresher.refresh().catch(() => undefined);
    return { ok: true as const, current: outcome.current, state: this.claudeAccounts.list() };
  }

  /** The one place a preset changes: the Mac app's route and the phone's signed `presets` command both end here. */
  private applyPresets(request: unknown) {
    const outcome = this.chatPresets.apply(request);
    return outcome.ok ? { ok: true as const, state: outcome.doc } : outcome;
  }

  /** Hides a thread in Squeak only, or a Squeak chat through its host (fleet/thread-archive.ts); one path for the Mac and phones. */
  private setThreadArchived(key: string, archived: boolean): Promise<ThreadArchiveResult> {
    return setThreadArchived(
      {
        archived: this.runtime.archived,
        sessions: () => this.runtime.monitor.snapshot.sessions,
        refresh: () => void this.runtime.monitor.refresh(),
        nativeArchive: (id, value) => this.nativeHost.archive(id, value),
      },
      key,
      archived,
    );
  }

  private async refreshProjectIcons(): Promise<void> {
    if (await this.addons.projectIcons()?.refresh()) {
      this.remote?.changed();
    }
  }

  /** A one-off note to every allowed Telegram chat and to Cliq. */
  private announce(text: string): void {
    for (const chatId of this.config.allowedChatIds ?? []) {
      void this.telegram?.sendMessage(chatId, text).catch(() => undefined);
    }
    void this.cliqWebhook?.post(text).catch(() => null);
  }

  /** One short text to one channel only (Telegram's allowed chats, or Cliq), counted like a card. */
  private pushToChannel(channel: NotifyChannel, text: string): void {
    this.pushCounter.record(channel);
    if (channel === "cliq") {
      void this.cliqWebhook?.post(text).catch(() => null);
      return;
    }
    for (const chatId of this.config.allowedChatIds ?? []) {
      void this.telegram?.sendMessage(chatId, text).catch(() => undefined);
    }
  }

  /** Links the one-step sign-in's held ticket once this Mac's channel lives on the hosted relay; null while it cannot yet. */
  private async linkHeldTicket(): Promise<{ ok: true; email: string } | { ok: false; reason: string } | null> {
    const location = this.cloud?.location;
    if (!this.remote || location?.provider !== "catalyst" || !location.hosted) return null;
    const ticket = this.hosted.heldTicket();
    if (!ticket) return null;
    this.hosted.dropTicket();
    return this.remote.linkAccountFromTicket(ticket);
  }
}
