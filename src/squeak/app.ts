import { spawn, type ChildProcess } from "node:child_process";
import { HttpAccountRelay } from "../cloud/account.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import type { ChangeSet } from "../fleet/diff-view.js";
import type { FleetDucklings, FleetSession } from "../fleet/types.js";
import { PondStreamsFeed } from "../fleet/pond-streams-feed.js";
import type { PondMemoryWire } from "../shared/shapes.js";
import { readArchiveRequest, setThreadArchived, type ThreadArchiveResult } from "../fleet/thread-archive.js";
import { applyProjectCorrection, ProjectInference, readKnownPonds } from "../fleet/project-inference.js";
import { workFolder } from "../fleet/session-folder.js";
import { fileURLToPath } from "node:url";
import { startupPhase } from "./startup.js";
import { appOwnsSignals, shutdownOnSignals } from "./early-listen.js";
import { CliqChannel } from "../cliq/channel.js";
import { CliqWebhook } from "../cliq/client.js";
import { CliqHandlers } from "../cliq/handlers.js";
import { CliqRelayInbox, type RelayStore } from "../cliq/inbox.js";
import { claudeCliRunner, FleetAssistant } from "../fleet/assistant.js";
import { ClaudeLimitsStore } from "../fleet/claude-limits.js";
import { ClaudeLimitsRefresher } from "../fleet/claude-limits-refresh.js";
import { ClaudeAccountSwitcher } from "../fleet/claude-accounts.js";
import { fetchClaudeUsage } from "../fleet/claude-usage-api.js";
import { Caffeinator } from "../fleet/caffeinate.js";
import { applyAwakeAction, type AwakeEnd, AwakeSession, readAwakeAction } from "../fleet/awake-session.js";
import { LidSleepGuard, SUDOERS_PATH, sudoersRule } from "../fleet/lid-sleep.js";
import { ensureBackstop } from "../fleet/awake-backstop.js";
import { awakeRules, readPower, type PowerReading } from "../fleet/power-monitor.js";
import { LidActions, readOpenSettings, readSettings as readLidActionSettings } from "../fleet/lid-actions.js";
import { readPendingAsk } from "../fleet/question.js";
import { readPhoneImage } from "../remote/phone-image.js";
import { ChatPresetsStore } from "../fleet/chat-presets.js";
import { SendDefaultStore, resolveSendMode } from "../fleet/send-default.js";
import {
  channelFilter,
  NotifySettingsStore,
  PushCounter,
  shouldPushRoomMomentTo,
  wantsAllFinishes,
  type NotifyChannel,
} from "../fleet/notify-settings.js";
import { RoomMomentNotifier } from "../fleet/room-moments.js";
import { HOTSPOT_PHONE_RECENT_MS, HotspotFailover, macHotspotSystem, readHotspotRequest } from "../fleet/hotspot.js";
import {
  FANS_HELPER_PRIVILEGED,
  FANS_SUDOERS_PATH,
  fansSudoersRule,
  HEAT_CHECK_MS,
  HeatGovernor,
  macHeatSystem,
} from "../fleet/heat.js";
import { MacControls, macControlsSystem } from "../fleet/mac-controls.js";
import { macTabsSystem, WindowTabs } from "../fleet/window-tabs.js";
import { UsageStats } from "../fleet/usage-stats.js";
import { POWER_SUDOERS_PATH, PowerMode, isPowerChoice, powerSudoersRule, powerSystem } from "../fleet/power-mode.js";
import { answerControl } from "../fleet/answer.js";
import { HooksSetup } from "../fleet/hooks-setup.js";
import { externalHookAgents } from "../fleet/external-hooks.js";
import { canTakeMessageNow, FleetController } from "../fleet/fleet-controller.js";
import { HandsGrantsReader } from "../fleet/hands-grants.js";
import { readActivity } from "../fleet/activity.js";
import { BackgroundWorkReader } from "../fleet/background-work.js";
import { SubagentActivityReader } from "../fleet/subagent-activity.js";
import { parseChoices } from "../fleet/choices.js";
import { renderUsage } from "../fleet/radar.js";
import { isLooping } from "../fleet/attention.js";
import { loopingSteer } from "../fleet/looping.js";
import { FleetReplyRouter, replyTargetFor } from "../fleet/reply-router.js";
import { newChatControl } from "../fleet/new-chat.js";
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
import { defaultHookInstallPaths, fleetHooksInstalled } from "../fleet/hook-install.js";
import { NativeReplier } from "../fleet/native-reply.js";
import { NativePhone } from "../fleet/native-phone.js";
import { NativeHostClient, tokenFromFile } from "../native/client.js";
import { DEFAULT_HOST_PORT } from "../native/server.js";
import { TelegramAvatar } from "../telegram/avatar.js";
import { channelsControl, TelegramStatus } from "./telegram-status.js";
import { VoiceHost } from "../voice/voice-host.js";
import { claimPath, OrphanWatch, realOrphanWatchDeps } from "./orphan-watch.js";
import { loadMacVersion } from "../cloud/client-version.js";
import { ChannelsSetup, RESTART_DELAY_MS } from "./channels-setup.js";
import { flags } from "./flags.js";
import { resolveSqueakEnvPath } from "./paths.js";
import { TelegramClient, isTransientTelegramError, summarizeTelegramError } from "../telegram/client.js";
import type { TelegramChat, TelegramConversationTarget, TelegramUpdate } from "../types.js";
import { logger } from "../utils/logger.js";
import { runStopSteps, type StopStep } from "./shutdown.js";
import { normalizeTelegramCommand } from "../utils/telegram-command.js";
import { openInSqueakLink } from "../fleet/open-link.js";
import { splitMarkdown } from "../utils/tg-format.js";
import type { SqueakConfig } from "./config.js";

const COMMANDS = [
  { command: "radar", description: "Show what every agent is doing right now" },
  // /mute still works — it is what the button and the older habit say — but one
  // of the two is enough in the menu.
  { command: "snooze", description: "Silence alerts for an hour" },
  { command: "unmute", description: "Resume alerts" },
  { command: "usage", description: "Codex quota and Claude's estimated cost" },
  { command: "hooks", description: "Check whether live signal is wired up" },
  { command: "help", description: "What Squeak does" },
];

function helpText(): string {
  return [
    "**Squeak** watches every coding agent on the Mac and squeaks when one of them",
    "wants something.",
    "",
    "It messages you when a session:",
    "· is blocked waiting for your approval",
    "· is blocked waiting for an answer",
    "· is a Conductor chat and has finished",
    "",
    "**Answering a finished Conductor chat**",
    "· tap a letter when it asked you to pick one",
    "· tap Reply, or swipe left on the card, and type",
    "It is typed into Conductor's own window, so it shows there live. If the",
    "Mac is locked or the chat is not open as a tab, it runs in the background",
    "instead and Conductor shows it on its next reload. Either way the answer",
    "comes back here as a new card.",
    "",
    "Everything else — errors, sessions running low on context — waits on the radar.",
    "",
    "/radar  what is running right now",
    "/snooze  silence for an hour · /unmute  resume",
    "/usage  Codex quota and Claude's estimated cost",
    "/hooks  check live-signal wiring",
  ].join("\n");
}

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
  private readonly remote: RemoteBridge | null;
  /** The phone channel's store, behind a switch so a move to Catalyst (or back) needs no restart; null when none is set up. */
  private readonly cloud: SwitchableStore | null;
  private readonly cloudControl: CloudControl;
  /** Squeak's hosted cloud: signing in provisions this Mac's own key (cloud/hosted.ts). */
  private readonly hosted: HostedCloud;
  /** The direct same-Wi-Fi path to a paired phone (remote/local-channel.ts); null when off. */
  private readonly localChannel: LocalChannelServer | null;
  private readonly cliq: CliqChannel | null;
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
  /** Keeps the Mac awake while an agent works, and while plugged in (SQUEAK_CAFFEINATE). */
  private readonly caffeinator: Caffeinator;
  /** Joins the iPhone's hotspot when the Mac's internet drops while something needs it. */
  private readonly hotspot: HotspotFailover;
  private projectIconsTimer: NodeJS.Timeout | null = null;
  /** The user's awake session (menu bar, window, phone); held through the caffeinator. */
  private readonly awake: AwakeSession;
  /** What a closed lid does during a lid session: display off, mute, Low Power Mode, pause chat apps. */
  private readonly lidActions: LidActions;
  private lidRuleTimer: NodeJS.Timeout | null = null;
  private safetyTimer: NodeJS.Timeout | null = null;
  /** Temperatures and fans while an awake session runs (fleet/heat.ts). */
  private readonly heat: HeatGovernor;
  private heatTimer: NodeJS.Timeout | null = null;
  /** Volume and brightness every 2 s while a phone is on the direct path, so a Mac-side change shows live. */
  private liveControlsTimer: NodeJS.Timeout | null = null;
  /** Detailed usage for the phone's Usage › Details (fleet/usage-stats.ts). */
  private readonly usageStats: UsageStats;
  /** Volume, brightness and fans from the phone's Mac controls page (fleet/mac-controls.ts). */
  private readonly controls: MacControls;
  /** Automatic, Low Power or High Power from the phone (fleet/power-mode.ts). */
  private readonly energy: PowerMode;
  /** The Mac's last battery/heat/lid reading, for the phone; refreshed once a minute. */
  private power: PowerReading | null = null;
  private unwatchCaffeinate: (() => void) | null = null;
  private lastUpdateId = 0;
  private stopped = false;
  /** Cleans up if Squeak.app is dragged to the Trash; armed only for an app-managed daemon (app-install.json). */
  private orphanWatch: OrphanWatch | null = null;

  constructor(config: SqueakConfig) {
    this.config = config;
    this.caffeinator = new Caffeinator();
    const lidGuard = new LidSleepGuard({
      journalPath: path.join(config.supportDir, "lid-journal.json"),
      // High Power picked on the phone: heat and safety rules go back to it, not to battery's switch.
      powerPick: () => this.energy.pick,
    });
    this.energy = new PowerMode({
      file: path.join(config.supportDir, "power-mode.json"),
      system: powerSystem(),
      override: lidGuard,
      onChange: () => this.remote?.changed(),
    });
    this.awake = new AwakeSession({
      path: path.join(config.supportDir, "keep-awake.json"),
      hold: (on) => this.caffeinator.setKeepAwake(on),
      lid: lidGuard,
      onChange: () => {
        this.remote?.changed();
        // A session starting or ending changes which mode's actions apply; no need to wait for the poll.
        void this.lidActions?.check();
      },
      onEnd: (end) => this.announceAwakeEnd(end),
      // Sleep left disabled (a failed restore, another tool's disable, a bit put back mid-session).
      onWarning: (text) => this.announce(text),
    });
    this.addons = addonHost ?? new AddonHost(config.supportDir);
    this.hotspot = new HotspotFailover({
      settingsPath: path.join(config.supportDir, "hotspot.json"),
      system: macHotspotSystem(config.handsAppPath),
      // An awake session, an agent at work, or a phone that looked at this Mac lately: the times a lost connection
      // costs something. A phone that was just here is the one that will want to reach it again.
      wanted: () =>
        this.awake.active ||
        this.runtime?.monitor.snapshot.active.some((s) => s.state === "working") === true ||
        this.remote?.phoneSeenWithin(HOTSPOT_PHONE_RECENT_MS) === true,
      onChange: () => this.remote?.changed(),
      notify: (text) => this.announce(text),
    });
    this.heat = new HeatGovernor({
      // The Mac app bundles the reader; a hand-built one in the support folder works too.
      system: macHeatSystem([
        "/Applications/Squeak.app/Contents/Helpers/squeak-fans",
        path.join(config.supportDir, "squeak-fans"),
      ]),
      journalPath: path.join(config.supportDir, "heat-journal.json"),
      setLowPower: (want, why) => void this.awake.setHeat(want, why),
      end: (why) => this.awake.end("heat", why),
      notify: (text) => this.announce(text),
      onChange: () => this.remote?.changed(),
    });
    const readers = [
      "/Applications/Squeak.app/Contents/Helpers/squeak-fans",
      path.join(config.supportDir, "squeak-fans"),
    ];
    const appsHelpers = [
      "/Applications/Squeak.app/Contents/Helpers/squeak-apps",
      path.join(config.supportDir, "squeak-apps"),
    ];
    const controlsSystem = macControlsSystem(readers, appsHelpers, config.handsAppPath);
    // The front app's tabs: a host app's workspaces and chats from its add-on, any other app's through Squeak Hands.
    const tabs = new WindowTabs(
      macTabsSystem({
        handsAppPath: config.handsAppPath,
        front: async () => {
          const front = (await controlsSystem.running())?.find((app) => app.active);
          return front ? { id: front.id, name: front.name } : null;
        },
        hosts: () => this.addons.frontApps(),
      }),
    );
    this.controls = new MacControls(controlsSystem, this.heat, () => this.remote?.changed(), this.energy, tabs);
    this.usageStats = new UsageStats({ cachePath: path.join(config.supportDir, "usage-stats.json") });
    this.lidActions = new LidActions({
      settingsPath: path.join(config.supportDir, "awake-settings.json"),
      journalPath: path.join(config.supportDir, "lid-actions.json"),
      setLowPowerWanted: (wanted) => void this.awake.setLidLowPower(wanted),
      lidSessionOn: () => this.awake.state?.lidStatus === "on",
      sessionOn: () => this.awake.active,
      holdScreen: (on) => this.holdScreen(on),
    });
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
        ? new RemoteBridge({
            configPath: path.join(config.supportDir, "remote.json"),
            projectId: bridgeProjectId,
            // The Realtime Database when configured: streamed, billed by bytes not reads.
            store: localMirror ?? cloudStore,
            localEndpoint: () => this.localChannel?.endpoint() ?? null,
            onDevicesChanged: () => void this.localChannel?.refresh(),
            databaseUrl: cloudLocation?.provider === "catalyst" ? null : config.remoteDatabaseUrl,
            location: () => this.cloud?.location ?? null,
            preferredChannelId: () => readCloudConfig(config.supportDir)?.hosted?.macId ?? null,
            accountRelay: () => {
              const location = this.cloud?.location;
              return location?.provider === "catalyst"
                ? new HttpAccountRelay(location.relayUrl, location.relayKey, undefined, location.hosted === true)
                : null;
            },
            // A device of the linked account added without a code: always told (a security event, not muted).
            onOwnDeviceAdded: ({ text }) => this.announce(text),
            replier: this.router,
            // Squeak's own chats: the open request in full, answering it, starting a chat (src/fleet/native-phone.ts).
            native: new NativePhone({
              dbPath: path.join(config.supportDir, "native.db"),
              baseUrl: `http://127.0.0.1:${Number.parseInt(process.env.SQUEAK_HOST_PORT ?? "", 10) || DEFAULT_HOST_PORT}`,
              tokenPath: defaultHookInstallPaths(config.supportDir).tokenPath,
              models: () => this.addons.chatModels(),
            }),
            snapshot: () => this.runtime.monitor.snapshot,
            onSnapshot: (listener) => this.runtime.monitor.onSnapshot(listener),
            activity: (session) =>
              session.transcriptPath ? readActivity(session.agent, session.transcriptPath) : null,
            background: (session) =>
              session.transcriptPath ? this.subagents.tasks(session.transcriptPath, Date.now(), session.agent) : [],
            subagentActivity: (session, taskId, limit, stepChars) =>
              session.transcriptPath
                ? this.subagents.read(session.transcriptPath, taskId, Date.now(), { limit, stepChars }, session.agent)
                : null,
            // A question's prompts, or a plan waiting on approval with its text (the phone's plan card).
            question: (session) =>
              session.agent === "claude" && session.transcriptPath ? readPendingAsk(session.transcriptPath) : null,
            liveActivity: (session, limit, stepChars) =>
              session.transcriptPath ? readActivity(session.agent, session.transcriptPath, limit, { stepChars }) : null,
            verbose: config.remoteVerbose,
            // The phone's "what changed": the same reader Telegram's diff pages use.
            diff: this.runtime.diff,
            // An image a chat's agent showed, for the phone: only inside that chat's workspace.
            image: (source, cwd, root) => readPhoneImage(source, cwd, {}, root),
            // What enabled add-ons add to the phone: view fields, command kinds, pictures and media (RasanAI).
            addonPhone: this.addons.remotePhone(),
            claudeLimits: () => this.claudeLimits?.latest() ?? null,
            // The phone's Refresh on Usage: the same once-a-minute refresher as the Mac's button.
            refreshUsage: () => this.claudeRefresher.refresh(),
            stats: (range, agent) => this.usageStats.view(range, agent),
            controls: {
              state: () => this.controls.state,
              apply: (change) => this.controls.apply(change),
            },
            hotspot: {
              state: () => this.hotspot.state,
              apply: (request) => this.applyHotspot(request),
            },
            telegramAvatar: { apply: (request) => this.telegramAvatar.apply(request) },
            channelsSetup: {
              state: () => this.channelsSetup.state(),
              telegram: (change) => this.channelsSetup.telegram(change),
              cliq: (change) => this.channelsSetup.cliq(change),
            },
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
            awake: {
              state: () => this.awake.state,
              lidReady: () => this.awake.lidReady,
              power: () => (this.power ? phonePower(this.power) : null),
              heat: () => phoneHeat(this.heat, this.awake.active),
              apply: (request) => this.applyAwake(request),
              lidActions: () => this.lidActions.settings,
              openActions: () => this.lidActions.openSettings,
              rules: () => awakeRules(config.awakeSafety),
              lastEnd: () => this.awake.lastEnd,
              sleepProblem: () => this.awake.sleepProblem,
            },
            // A signed phone may start a chat in a listed workspace; the bridge re-reads the list per command.
            answerer: answers,
            projectIcons: () => this.addons.projectIcons()?.current() ?? {},
            renamer: { rename: (sessionId, title) => this.router.rename(sessionId, title) },
            archiver: { archive: (key, archived) => this.setThreadArchived(key, archived) },
            closer: { close: (sessionId) => this.router.close(sessionId) },
            addons: () => this.addons.enabledIds(),
            workspaceActions: {
              repos: () => this.addons.workspaceActions()?.repos() ?? [],
              archive: async (workspaceId) =>
                this.addons.workspaceActions()?.archive(workspaceId) ?? { ok: false, reason: HOST_OFF },
              create: async (repoId) =>
                this.addons.workspaceActions()?.create(repoId) ?? { ok: false, reason: HOST_OFF },
              prPrompt: (workspaceId) => this.addons.workspaceActions()?.prPrompt(workspaceId) ?? null,
            },
            newChat: {
              workspaces: () => this.newChatHost()?.workspaces(20) ?? [],
              models: () => this.addons.chatModels(),
              start: async (args) =>
                this.newChatHost()
                  ? newChatControl(this.newChatHost()!).startChat(args)
                  : { ok: false, reason: HOST_OFF },
            },
          })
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
    this.runtime.ingress.setControl({
      ...answerControl(answers),
      cloud: { handle: (method, route, body) => this.cloudControl.handle(method, route, body) },
      remote: async (action, deviceId, body) => {
        // The Mac app's sign-in on Squeak's hosted cloud: `{ token }` (an account token) sets this Mac up, with or
        // without a phone channel yet. A ticket (`{ ticket }`) links the account on a channel that already exists.
        if (action === "account-link" && body && typeof body === "object" && "token" in body) {
          const unreadable = { ok: false as const, reason: "That sign-in could not be read. Sign in again." };
          const keys = Object.keys(body);
          if (keys.length === 1) return this.hosted.signIn((body as { token: unknown }).token);
          // One browser pass: the page's ticket and token together. Provision first, then link the ticket on the
          // channel the hosted relay gives this Mac (held across the restart a brand-new Mac makes).
          const both = body as { ticket?: unknown; token?: unknown };
          if (
            keys.length !== 2 ||
            typeof both.ticket !== "string" ||
            both.ticket.length === 0 ||
            both.ticket.length > 512 ||
            typeof both.token !== "string" ||
            both.token.length > 1024
          )
            return unreadable;
          const current = this.cloud?.location ?? null;
          if (current && !(current.provider === "catalyst" && current.hosted)) {
            return { ok: false as const, reason: "Update Squeak, then sign in again." };
          }
          this.hosted.holdTicket(both.ticket);
          const signed = await this.hosted.signIn(both.token);
          if (!signed.ok) {
            this.hosted.dropTicket();
            return signed;
          }
          const linked = await this.linkHeldTicket();
          return linked ?? signed;
        }
        const remote = this.remote;
        if (!remote && action === "account") {
          // A brand-new Mac has no channel yet; the hosted cloud is what it signs in to.
          return { linked: false, signInUrl: this.hosted.view().signInUrl };
        }
        if (!remote) {
          return { configured: false, available: false };
        }
        switch (action) {
          case "status":
            return { available: true, ...(remote.status() as object) };
          case "approve":
            return { ok: deviceId ? await remote.approve(deviceId) : false };
          case "reject":
            return { ok: deviceId ? await remote.reject(deviceId) : false };
          case "revoke":
            return { ok: deviceId ? remote.revoke(deviceId) : false };
          case "reset":
            remote.reset();
            return { ok: true };
          case "account": {
            const state = remote.accountState();
            return state.signInUrl || this.cloud?.location
              ? state
              : { ...state, signInUrl: this.hosted.view().signInUrl };
          }
          case "account-avatar":
            return { avatar: await remote.accountAvatar(deviceId === "refresh") };
          case "account-settings":
            return remote.setAccountSettings(body);
          case "account-unlink":
            return remote.unlinkAccount();
          case "account-link":
            return remote.linkAccountFromTicket((body as { ticket?: unknown } | null)?.ticket);
          default:
            return { ok: false };
        }
      },
      // A host's new chats and workspace actions; with none enabled these answer as an empty list / a plain refusal.
      workspaces: () => (this.newChatHost() ? newChatControl(this.newChatHost()!).workspaces() : { workspaces: [] }),
      startChat: async (body) =>
        this.newChatHost() ? newChatControl(this.newChatHost()!).startChat(body) : { ok: false, reason: HOST_OFF },
      workspaceRepos: () => this.addons.workspaceActions()?.control.workspaceRepos() ?? { repos: [] },
      workspaceAction: async (body) =>
        this.addons.workspaceActions()?.control.workspaceAction(body) ?? { ok: false, reason: HOST_OFF },
      ...channelsControl(this.telegramStatus, () => ({
        cliqOneWay: Boolean(config.cliqWebhookUrl),
        cliqTwoWay: Boolean(config.cliqTwoWay),
        phone: this.remote !== null,
      })),
      sessionMessage: (target) => {
        const text = this.router.lastTurnText(target);
        return { text, choices: parseChoices(text) };
      },
      refreshClaudeUsage: () => this.claudeRefresher.refresh(),
      handsGrants: () => this.handsGrants.read(),
      awake: (request) => this.applyAwake(request),
      power: (choice) =>
        isPowerChoice(choice)
          ? this.energy.apply(choice)
          : Promise.resolve({ ok: false, reason: "That energy mode isn't available." }),
      // The same function the phone's signed `hotspot` command ends in.
      hotspot: (request) => this.applyHotspot(request),
      notify: { read: () => this.notifyView(), apply: (request) => this.applyNotify(request) },
      projectCorrection: (key, request) => applyProjectCorrection(this.projectInference, key, request),
      archiveThread: async (key, request) => {
        const parsed = readArchiveRequest(request);
        if (!parsed) return { ok: false, reason: "Say archived or not." };
        return this.setThreadArchived(key, parsed.archived);
      },
      sendDefault: {
        read: () => ({ mode: this.sendDefault.mode }),
        apply: (request) => {
          const outcome = this.applySendDefault(request);
          return outcome.ok ? { ok: true as const, state: { mode: outcome.state } } : outcome;
        },
      },
      claudeAccounts: {
        read: () => this.claudeAccounts.list(),
        apply: (request) => this.applyClaudeAccount(request),
      },
      presets: { read: () => this.chatPresets.snapshot(), apply: (request) => this.applyPresets(request) },
      telegramAvatar: (request) => this.telegramAvatar.apply(request),
      cliqHandlers: async () => {
        await this.cliqHandlers.ensure();
        return this.cliqHandlers.view();
      },
      cliqRetry: async () => {
        await this.cliqHandlers.ensure(true);
        return this.cliqHandlers.view();
      },
      cliqRegenerate: () => this.cliqHandlers.regenerate(),
      fanRule: () => {
        const rule = fansSudoersRule(os.userInfo().username);
        return rule ? { path: FANS_SUDOERS_PATH, rule, helperPath: FANS_HELPER_PRIVILEGED } : null;
      },
      powerRule: () => {
        const rule = powerSudoersRule(os.userInfo().username);
        return rule ? { path: POWER_SUDOERS_PATH, rule } : null;
      },
      lidRule: () => {
        const rule = sudoersRule(os.userInfo().username);
        return rule ? { path: SUDOERS_PATH, rule } : null;
      },
      ...this.voiceHost.control(),
      transcript: (target, limit, before) => this.router.transcript(target, limit, before),
      activity: (key) => {
        const session = this.runtime.monitor.snapshot.sessions.find((candidate) => candidate.key === key);
        if (!session?.transcriptPath) return { steps: [], total: 0 };
        // Subagents and background shells ride along for a Claude chat (fleet/background-work.ts), and a Codex chat's
        // subagents too (fleet/codex-subagents.ts).
        const background = this.subagents.tasks(session.transcriptPath, Date.now(), session.agent);
        return { ...readActivity(session.agent, session.transcriptPath), ...(background.length ? { background } : {}) };
      },
      changes: async (key) => (await this.readChanges(key))?.changes ?? null,
      changeFile: async (key, filePath) => {
        const read = await this.readChanges(key);
        if (!read) return null;
        const patch = await this.runtime.diff.readChangePatch(
          read.folder,
          read.session.baseRef,
          read.changes,
          filePath,
        );
        return patch ? { path: filePath, ...patch } : null;
      },
      subagentActivity: (key, taskId) => {
        const session = this.runtime.monitor.snapshot.sessions.find((candidate) => candidate.key === key);
        if (!session?.transcriptPath) return null;
        return this.subagents.read(session.transcriptPath, taskId, Date.now(), {}, session.agent);
      },
      chatModels: () => this.addons.chatModels(),
      flags: () => flags().list(),
      sessionAction: (sessionId, action, body) => this.router.action(sessionId, action, body),
      queue: (sessionId) => this.router.queue(sessionId),
      addonRoutes: [...this.addons.coreRoutes(), ...this.addons.routes()],
      hooks: this.hooksSetup(),
      queueAction: (sessionId, messageId, action) => this.router.queueAction(sessionId, messageId, action),
      stopRetrying: async (target) => {
        const session = this.runtime.monitor.snapshot.sessions.find(
          (candidate) => candidate.key === target || candidate.hostSessionId === target,
        );
        if (!session?.looping || !isLooping(session)) {
          return { status: "refused", reason: "That chat is not repeating a failing step now." };
        }
        // The steer comes from what the daemon saw, never from the caller; Squeak says it is Squeak.
        const outcome = await this.router.send(
          replyTargetFor(session),
          `Squeak: ${loopingSteer(session.looping)}`,
          (message) => {
            logger.warn("stop-retrying steer failed", { target, message });
          },
          { mode: "steer", urgent: true },
        );
        return outcome.status === "started"
          ? { ok: true, status: outcome.status }
          : {
              ok: false,
              status: outcome.status,
              reason: "reason" in outcome ? outcome.reason : "Squeak couldn't send that.",
            };
      },
      reply: async (target, text, mode, answersTurn) => {
        // A client that names the turn it answered is refused once the chat has moved on (answered on the laptop).
        if (typeof answersTurn === "string" && this.router.lastTurnId(target) !== answersTurn) {
          return { status: "refused", reason: "That chat has moved on, so nothing was sent." };
        }
        return this.router.send(
          target,
          text,
          (message) => {
            logger.warn("reply from the Mac app failed", { target, message });
          },
          { mode: resolveSendMode(mode, this.sendDefault.mode) },
        );
      },
    });

    this.runtime.monitor.setWidenFinishes(() => wantsAllFinishes(this.notifySettings.settings));
    this.claudeLimits = new ClaudeLimitsStore(path.join(config.supportDir, "claude-limits.json"));
    this.runtime.setClaudeLimits(() => this.claudeLimits.latest());
    this.runtime.setAwake(() => ({
      state: this.awake.state,
      lidReady: this.awake.lidReady,
      lastEnd: this.awake.lastEnd,
      lidActions: this.lidActions.settings,
      openActions: this.lidActions.openSettings,
      lidClosedNow: this.lidActions.active,
      sleepProblem: this.awake.sleepProblem,
      rules: awakeRules(config.awakeSafety),
      hotspot: this.hotspot.state,
      heat: this.heat.state,
      power: this.energy.state,
      sendDefault: this.sendDefault.mode,
    }));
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
    this.cliq = this.createCliq();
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
    if (this.config.caffeinate) {
      this.unwatchCaffeinate = this.runtime.monitor.onSnapshot((snapshot) => this.caffeinator.update(snapshot));
    }
    // The user's own switch is honoured even with SQUEAK_CAFFEINATE=off: they asked.
    // Undoes what a previous run left behind (sleep disabled, muted, apps paused) before anything else.
    // The session first, so the lid actions can tell a resumed lid session
    // with the lid still shut, and keep what they did rather than undo and redo it.
    await this.awake.restore();
    await this.lidActions.recover();
    await this.heat.recover();
    void this.controls.refresh();
    // The first read of every transcript (seconds, once; then only changed files), off the start's path.
    setTimeout(() => void this.usageStats.scan(), 30_000).unref?.();
    void this.energy.refresh(true);
    await this.hotspot.start().catch((error: unknown) =>
      logger.warn("hotspot failover failed to start", {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    this.lidActions.start();
    void this.refreshLidRule();
    this.lidRuleTimer = setInterval(() => void this.refreshLidRule(), 10 * 60_000);
    this.lidRuleTimer.unref?.();
    // The safety rules read the battery and heat once a minute while a session runs.
    this.safetyTimer = setInterval(() => void this.checkAwakeSafety(), 60_000);
    this.safetyTimer.unref?.();
    // Heat is looked at every 15 s, but acted on only during an awake session.
    this.heatTimer = setInterval(() => void this.checkHeat(), HEAT_CHECK_MS);
    this.heatTimer.unref?.();
    this.liveControlsTimer = setInterval(() => {
      if (this.localChannel?.hasPhone() && this.remote?.isPhoneOpen()) void this.controls.refresh();
    }, 2_000);
    this.liveControlsTimer.unref?.();
    // The host's repository icons, read now and every few minutes (they change when someone sets one).
    void this.refreshProjectIcons();
    this.projectIconsTimer = setInterval(() => void this.refreshProjectIcons(), 5 * 60_000);
    this.projectIconsTimer.unref?.();
    if (this.config.caffeinateOnPower) {
      this.caffeinator.holdOnPower();
    }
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
    if (this.telegram) {
      await this.startTelegram(this.telegram);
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
    if (this.telegram) {
      await this.pollLoop(this.telegram);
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

  private async startTelegram(telegram: TelegramClient): Promise<void> {
    if (!this.config.allowedChatIds) {
      logger.warn("SQUEAK_ALLOWED_CHAT_IDS is not set: every chat that messages the bot is trusted");
    }
    try {
      this.telegramStatus.setBot((await telegram.getMe()).username);
    } catch (error) {
      this.telegramStatus.setBot(null);
      this.telegramStatus.pollFailed(summarizeTelegramError(error).message);
    }
    await telegram.setMyCommands(COMMANDS).catch((error) => {
      logger.warn("could not publish squeak commands", { error: summarizeTelegramError(error) });
    });
  }

  async stop(): Promise<void> {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    this.unwatchCaffeinate?.();
    this.orphanWatch?.stop();
    if (this.lidRuleTimer) clearInterval(this.lidRuleTimer);
    if (this.safetyTimer) clearInterval(this.safetyTimer);
    if (this.heatTimer) clearInterval(this.heatTimer);
    if (this.liveControlsTimer) clearInterval(this.liveControlsTimer);
    // Each step is logged by name if it fails or hangs, and the rest still run (the undo steps matter most:
    // heat, lid actions and awake put the Mac's sleep, fans and frozen apps back). Bounded as a whole.
    const steps: StopStep[] = [
      { name: "controls", run: () => this.controls.stop() },
      { name: "heat", run: () => this.heat.stop() },
      {
        name: "project-icons timer",
        run: () => {
          if (this.projectIconsTimer) clearInterval(this.projectIconsTimer);
        },
      },
      { name: "lid-actions", run: () => this.lidActions.stop() },
      { name: "awake", run: () => this.awake.stop() },
      { name: "hotspot", run: () => this.hotspot.stop() },
      { name: "caffeinate", run: () => this.caffeinator.stop() },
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

  /** Hotspot failover's one entry: the phone's signed command and the Mac app's control route both end here. */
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

  /** A session's change list for the Mac inspector, by fleet key (or its host / agent id); null when unknowable. */
  private async readChanges(
    key: string,
  ): Promise<{ session: FleetSession; folder: string; changes: ChangeSet } | null> {
    const session = this.runtime.monitor.snapshot.sessions.find(
      (candidate) => candidate.key === key || candidate.hostSessionId === key || candidate.sourceId === key,
    );
    const folder = session ? workFolder(session) : null;
    if (!session || !folder) return null;
    const changes = await this.runtime.diff.readChanges(folder, session.baseRef);
    return changes ? { session, folder, changes } : null;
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

  private async applyHotspot(request: unknown) {
    const parsed = readHotspotRequest(request);
    return parsed
      ? this.hotspot.apply(parsed)
      : { ok: false as const, reason: "Not a hotspot request this Mac understands." };
  }

  /** The lid-open mode's display hold: a `caffeinate -d` child that dies with the daemon, so it cannot outlive it. */
  private screenHold: ChildProcess | null = null;
  private holdScreen(on: boolean): void {
    if (!on) {
      this.screenHold?.kill();
      this.screenHold = null;
      return;
    }
    if (this.screenHold && this.screenHold.exitCode === null) return;
    const child = spawn("/usr/bin/caffeinate", ["-d", "-w", String(process.pid)], { stdio: "ignore" });
    child.on("error", () => {
      if (this.screenHold === child) this.screenHold = null;
    });
    child.unref();
    this.screenHold = child;
  }

  private async applyAwake(request: unknown) {
    // What a closed lid does: { action: "lid-actions", settings: { mute: false, ... } }.
    // Lid open's: { action: "lid-actions", mode: "open", settings: { screenOn: true } }.
    if ((request as { action?: unknown } | null)?.action === "lid-actions") {
      const { settings, mode } = request as { settings?: unknown; mode?: unknown };
      if (typeof settings !== "object" || settings === null) {
        return { ok: false as const, reason: "Expected settings." };
      }
      if (mode !== undefined && mode !== "open" && mode !== "closed") {
        return { ok: false as const, reason: "Mode must be open or closed." };
      }
      if (mode === "open") {
        this.lidActions.updateOpenSettings(readOpenSettings({ ...this.lidActions.openSettings, ...settings }));
      } else {
        this.lidActions.updateSettings(readLidActionSettings({ ...this.lidActions.settings, ...settings }));
      }
      return { ok: true as const, state: this.awake.state };
    }
    // The Mac app asks after installing fan control.
    if ((request as { action?: unknown } | null)?.action === "recheck-fans") {
      this.heat.recheckFanControl();
      await this.checkHeat(true);
      return { ok: true as const, state: this.awake.state };
    }
    // The Mac app asks after installing the energy mode rule.
    if ((request as { action?: unknown } | null)?.action === "recheck-power") {
      await this.energy.refresh(true);
      return { ok: true as const, state: this.awake.state };
    }
    // The Mac app asks after installing or removing the lid rule.
    if ((request as { action?: unknown } | null)?.action === "recheck-lid") {
      await this.refreshLidRule();
      return { ok: true as const, state: this.awake.state };
    }
    const action = readAwakeAction(request);
    if (!action) {
      return { ok: false as const, reason: "Not a request to change the awake session." };
    }
    if (action.kind === "start" && action.lid) {
      await this.refreshLidRule();
    }
    const outcome = applyAwakeAction(this.awake, action);
    // A session started on 8% battery should end now, not in a minute.
    if (outcome.ok && action.kind === "start") {
      await this.checkAwakeSafety();
      return { ok: true as const, state: this.awake.state };
    }
    return outcome;
  }

  /** Re-checks the sudoers rule; with it in, makes sure the backstop agent is there too. */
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

  private async refreshLidRule(): Promise<void> {
    if (!(await this.awake.refreshLidRule())) {
      return;
    }
    await ensureBackstop({
      supportDir: this.config.supportDir,
      journalPath: path.join(this.config.supportDir, "lid-journal.json"),
      actionsPath: path.join(this.config.supportDir, "lid-actions.json"),
    }).catch((error: unknown) => {
      logger.warn("awake backstop failed", { error: error instanceof Error ? error.message : String(error) });
    });
  }

  /** A session's look at heat; outside one, a look a minute only so surfaces have a reading. */
  private heatLooks = 0;
  private async checkHeat(now = false): Promise<void> {
    // The controls page shows volume and brightness live while a phone looks.
    if (this.remote?.isPhoneOpen()) void this.controls.refresh();
    const active = this.awake.active;
    if (!active && !now && this.heatLooks++ % 4 !== 0) return;
    const power = active ? await readPower() : this.power;
    await this.heat.check({ battery: power?.batteryTemp ?? null, lidClosed: power?.lidClosed ?? null }, active);
  }

  private async checkAwakeSafety(): Promise<void> {
    // Home's Mac status strip shows the current energy mode from `/state`.
    // Refresh it with the existing minute power check so a change made in
    // macOS (outside Squeak) does not leave the strip showing an old mode.
    void this.energy.refresh();
    const before = JSON.stringify(this.power && phonePower(this.power));
    this.power = await readPower();
    if (JSON.stringify(phonePower(this.power)) !== before) this.remote?.changed();
    if (!this.awake.active) {
      return;
    }
    await this.awake.checkSafety(this.power, this.config.awakeSafety);
  }

  /** A safety rule ended a session: say so wherever the owner hears from Squeak. */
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

  private announceAwakeEnd(end: AwakeEnd): void {
    if (end.reason !== "battery" && end.reason !== "heat") {
      return;
    }
    const text = `Squeak let your Mac sleep again: ${end.why ?? (end.reason === "heat" ? "it was too hot" : "the battery was low")}.`;
    for (const chatId of this.config.allowedChatIds ?? []) {
      void this.telegram?.sendMessage(chatId, text).catch(() => undefined);
    }
    void this.cliqWebhook?.post(text).catch(() => null);
  }

  private async pollLoop(telegram: TelegramClient): Promise<void> {
    while (!this.stopped) {
      try {
        const updates = await telegram.getUpdates(this.lastUpdateId + 1, this.config.pollTimeoutSeconds);
        this.telegramStatus.pollOk();
        for (const update of updates) {
          this.lastUpdateId = Math.max(this.lastUpdateId, update.update_id);
          await this.handleUpdate(update);
        }
      } catch (error) {
        this.telegramStatus.pollFailed(summarizeTelegramError(error).message);
        if (!isTransientTelegramError(error)) {
          logger.error("squeak poll failed", { error: summarizeTelegramError(error) });
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }

  /** A chat that is not allowed is remembered for the app to offer, never acted on. */
  private authorized(chat: TelegramChat): boolean {
    this.telegramStatus.noteChat(chat);
    return this.telegramStatus.isAllowed(chat.id);
  }

  private async handleUpdate(update: TelegramUpdate): Promise<void> {
    if (update.callback_query) {
      const message = update.callback_query.message;
      if (!message || !this.authorized(message.chat)) {
        return;
      }
      const location: TelegramConversationTarget = {
        chatId: message.chat.id,
        messageThreadId: message.message_thread_id ?? null,
      };
      await this.telegram?.answerCallbackQuery(update.callback_query.id).catch(() => undefined);
      const result = await this.controller.handleCallback(
        location,
        update.callback_query.data ?? "",
        message.message_id,
      );
      if (result.notice) {
        await this.send(location, result.notice);
      }
      return;
    }

    const message = update.message;
    if (message && !message.text) {
      this.authorized(message.chat);
    }
    if (!message?.text || !this.authorized(message.chat)) {
      return;
    }
    const location: TelegramConversationTarget = {
      chatId: message.chat.id,
      messageThreadId: message.message_thread_id ?? null,
    };

    // A swipe-reply to a card, or text typed into a Reply prompt, is an answer
    // for that card's chat — even if it happens to start with a slash.
    const replyTo = message.reply_to_message?.message_id;
    if (replyTo !== undefined && (await this.controller.handleReplyMessage(location, replyTo, message.text))) {
      return;
    }

    const command = normalizeTelegramCommand(message.text.trim());
    switch (command) {
      case "/start":
      case "/radar":
      case "/status":
        await this.controller.showRadar(location);
        return;
      case "/snooze":
      case "/mute":
        await this.controller.handleCallback(location, "fleet:mute:60");
        await this.send(location, "Snoozed for an hour.");
        return;
      case "/unmute":
        await this.controller.handleCallback(location, "fleet:unmute");
        await this.send(location, "Unmuted.");
        return;
      case "/usage":
        await this.send(
          location,
          renderUsage(await this.runtime.monitor.refresh(), Date.now(), this.claudeLimits.latest()),
        );
        return;
      case "/hooks":
        await this.send(location, this.hookStatus());
        return;
      case "/help":
        await this.send(location, helpText());
        return;
      default:
        // Loose text has no addressee: there may be several chats waiting, and
        // guessing which one it was for would put words in the wrong chat.
        await this.send(
          location,
          replyTo !== undefined
            ? "That message is not one I can answer through. Reply to a card, or tap its Reply button."
            : "To answer a chat, swipe left on its card and reply, or tap Reply. /radar shows what is running.",
        );
    }
  }

  private logCliqInbox(inbox: CliqRelayInbox): CliqRelayInbox {
    logger.info(`cliq inbox reads: ${inbox.describe()}`);
    return inbox;
  }

  /** The inbox's stores for this Mac's cloud (docs/cliq.md); Firebase only while the Mac is still on it. */
  private cliqInboxStores(projectId: string | null): {
    store: RelayStore;
    legacy?: RelayStore | null;
    catalyst?: true;
    firebase?: { store: RelayStore; legacy?: RelayStore | null } | null;
  } {
    if (this.cloud?.location?.provider === "catalyst") {
      // During the switch the bot's handlers may still post to the Realtime Database: read that inbox too (docs/cliq.md).
      const firebase =
        projectId && this.config.remoteDatabaseUrl ? { store: new RtdbRest(this.config.remoteDatabaseUrl) } : null;
      return { store: this.cloud, catalyst: true, firebase };
    }
    if (!this.config.remoteDatabaseUrl)
      throw new Error("Cliq's relay is in Firebase here: set SQUEAK_REMOTE_DATABASE_URL, or move to Catalyst.");
    return { store: new RtdbRest(this.config.remoteDatabaseUrl) };
  }

  /**
   * A bad URL turns Cliq off rather than failing startup: launchd would
   * restart the daemon in a loop, and Telegram and the duck with it.
   */
  private createCliq(): CliqChannel | null {
    const url = this.config.cliqWebhookUrl;
    if (!url) {
      return null;
    }
    try {
      const webhook = new CliqWebhook(url);
      this.cliqWebhook = webhook;
      const twoWay = this.config.cliqTwoWay;
      return new CliqChannel({
        webhook,
        monitor: this.runtime.monitor,
        store: this.runtime.store,
        claudeLimits: () => this.claudeLimits.latest(),
        notify: channelFilter(this.notifySettings, "cliq", Date.now, this.pushCounter),
        roomMoments: this.roomMoments,
        inbound: twoWay
          ? {
              inbox: this.logCliqInbox(
                new CliqRelayInbox({
                  // On Catalyst: the relay's `cliq` kind, watched by Data Streams. Otherwise streamed from the
                  // Realtime Database.
                  ...this.cliqInboxStores(twoWay.projectId),
                  relayId: twoWay.relayId,
                  secret: twoWay.relaySecret,
                  seen: this.runtime.store,
                }),
              ),
              replier: this.router,
              ownerId: twoWay.ownerId,
              ownerEmail: twoWay.ownerEmail,
              onOwnerRecord: () => this.cliqHandlers.recordTap(),
              hookStatus: () => this.hookStatus(),
              ask: (question) =>
                this.assistant.ask(question, {
                  snapshot: this.runtime.monitor.snapshot,
                  lastTurnText: (session) => {
                    try {
                      return this.router.lastTurnText(replyTargetFor(session));
                    } catch {
                      return null;
                    }
                  },
                  activity: (session) =>
                    session.transcriptPath ? readActivity(session.agent, session.transcriptPath) : null,
                  canAnswer: (session) => canTakeMessageNow(session, this.router),
                  claudeLimits: this.claudeLimits.latest(),
                  nowMs: Date.now(),
                }),
              sessions: () => this.runtime.monitor.snapshot.sessions,
            }
          : null,
      });
    } catch (error) {
      logger.warn("cliq disabled", { error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  private hookStatus(): string {
    const installed = fleetHooksInstalled(defaultHookInstallPaths(this.config.supportDir));
    if (installed) {
      return [
        "**Hooks: installed**",
        `Ingress: 127.0.0.1:${this.config.hookPort}`,
        "",
        "Agents report state as it happens, and permission prompts reach you within a second.",
      ].join("\n");
    }
    return [
      "**Hooks: not installed**",
      `Ingress: 127.0.0.1:${this.config.hookPort}`,
      "",
      `Without them I poll every ${Math.round(this.config.pollIntervalMs / 1000)}s and **cannot see permission prompts at all**.`,
      "",
      "Install with `squeak install-hooks` on this Mac.",
    ].join("\n");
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

  private async send(location: TelegramConversationTarget, text: string): Promise<void> {
    const telegram = this.telegram;
    if (!telegram) {
      return;
    }
    for (const chunk of splitMarkdown(text)) {
      await telegram
        .sendMessage(location.chatId, chunk, {
          ...(location.messageThreadId !== null ? { message_thread_id: location.messageThreadId } : {}),
        })
        .catch((error) => {
          logger.warn("squeak send failed", { error: summarizeTelegramError(error) });
        });
    }
  }
}

/** What the phone shows of the Mac's power: whole percent and watts, so a reading does not republish every minute. */
function phonePower(reading: PowerReading) {
  return {
    percent: reading.percent,
    onBattery: reading.onBattery,
    watts: reading.watts == null ? null : Math.round(reading.watts),
    lidClosed: reading.lidClosed ?? null,
  };
}

/** Heat as the phone shows it, while a session runs: whole degrees, rounded fan speeds. */
function phoneHeat(heat: HeatGovernor, active: boolean) {
  const state = heat.state;
  if (!active || (state.die === null && state.battery === null)) return null;
  return {
    level: state.level,
    chip: state.die,
    battery: state.battery,
    fansRpm: state.fansRpm,
    fansMax: state.fansMax,
    fanControl: state.fanControl,
  };
}
