// The deps the phone channel's RemoteBridge is built with, as a builder function (05.12c): `SqueakApp` gathers its parts
// into one explicit input and calls this. Moved out of the constructor unchanged; nothing here starts or owns anything.
import path from "node:path";
import process from "node:process";
import { HttpAccountRelay } from "../cloud/account.js";
import { readCloudConfig } from "../cloud/config.js";
import type { CloudLocation } from "../cloud/location.js";
import type { SwitchableStore } from "../cloud/switchable-store.js";
import type { AddonHost } from "../addon-host.js";
import { readActivity } from "../fleet/activity.js";
import type { ClaudeLimits } from "../fleet/claude-limits.js";
import { defaultHookInstallPaths } from "../fleet/hook-install.js";
import { NativePhone } from "../remote/native-phone.js";
import { newChatControl } from "../fleet/new-chat.js";
import { readPendingAsk } from "../fleet/question.js";
import type { FleetRuntime } from "../fleet/runtime.js";
import type { FleetReplyRouter } from "../fleet/reply-router.js";
import type { SubagentActivityReader } from "../fleet/subagent-activity.js";
import type { UsageStats } from "../usage/usage-stats.js";
import { DEFAULT_HOST_PORT } from "../native/server.js";
import type { LocalChannelServer } from "../remote/local-channel.js";
import { readPhoneImage } from "../remote/phone-image.js";
import type { RemoteBridgeDependencies } from "../remote/remote-bridge.js";
import type { TelegramAvatar } from "../telegram/avatar.js";
import type { SqueakConfig } from "./config.js";
import type { ChannelsSetup } from "./channels-setup.js";
import type { MachineHost } from "./machine-host.js";

/** What the bridge's deps are made from: the app's live parts, and the settings it already builds as `{ state, apply }`. */
export interface RemoteDepsInput {
  config: SqueakConfig;
  projectId: string;
  store: RemoteBridgeDependencies["store"];
  cloudLocation: CloudLocation | null;
  /** The switchable store the channel runs on; null when none is set up. */
  cloud: SwitchableStore | null;
  localChannel: () => LocalChannelServer | null;
  addons: AddonHost;
  router: FleetReplyRouter;
  runtime: FleetRuntime;
  subagents: SubagentActivityReader;
  claudeLimits: () => ClaudeLimits | null;
  refreshUsage: NonNullable<RemoteBridgeDependencies["refreshUsage"]>;
  usageStats: UsageStats;
  machine: MachineHost;
  telegramAvatar: TelegramAvatar;
  channelsSetup: ChannelsSetup;
  voice: NonNullable<RemoteBridgeDependencies["voice"]>;
  notify: NonNullable<RemoteBridgeDependencies["notify"]>;
  sendDefault: NonNullable<RemoteBridgeDependencies["sendDefault"]>;
  claudeAccounts: NonNullable<RemoteBridgeDependencies["claudeAccounts"]>;
  presets: NonNullable<RemoteBridgeDependencies["presets"]>;
  answers: NonNullable<RemoteBridgeDependencies["answerer"]>;
  archiveThread: (
    key: string,
    archived: boolean,
  ) => ReturnType<NonNullable<RemoteBridgeDependencies["archiver"]>["archive"]>;
  newChatHost: () => ReturnType<AddonHost["newChat"]>;
  announce: (text: string) => void;
  /** What a surface hears when it asks for a host app's feature and no add-on offers it. */
  hostOff: string;
}

export function remoteBridgeDeps(d: RemoteDepsInput): RemoteBridgeDependencies {
  const { config } = d;
  return {
    configPath: path.join(config.supportDir, "remote.json"),
    projectId: d.projectId,
    // The Realtime Database when configured: streamed, billed by bytes not reads.
    store: d.store,
    localEndpoint: () => d.localChannel()?.endpoint() ?? null,
    onDevicesChanged: () => void d.localChannel()?.refresh(),
    databaseUrl: d.cloudLocation?.provider === "catalyst" ? null : config.remoteDatabaseUrl,
    location: () => d.cloud?.location ?? null,
    preferredChannelId: () => readCloudConfig(config.supportDir)?.hosted?.macId ?? null,
    accountRelay: () => {
      const location = d.cloud?.location;
      return location?.provider === "catalyst"
        ? new HttpAccountRelay(location.relayUrl, location.relayKey, undefined, location.hosted === true)
        : null;
    },
    // A device of the linked account added without a code: always told (a security event, not muted).
    onOwnDeviceAdded: ({ text }) => d.announce(text),
    replier: d.router,
    // Squeak's own chats: the open request in full, answering it, starting a chat (src/remote/native-phone.ts).
    native: new NativePhone({
      dbPath: path.join(config.supportDir, "native.db"),
      baseUrl: `http://127.0.0.1:${Number.parseInt(process.env.SQUEAK_HOST_PORT ?? "", 10) || DEFAULT_HOST_PORT}`,
      tokenPath: defaultHookInstallPaths(config.supportDir).tokenPath,
      models: () => d.addons.chatModels(),
    }),
    snapshot: () => d.runtime.monitor.snapshot,
    onSnapshot: (listener) => d.runtime.monitor.onSnapshot(listener),
    activity: (session) => (session.transcriptPath ? readActivity(session.agent, session.transcriptPath) : null),
    background: (session) =>
      session.transcriptPath ? d.subagents.tasks(session.transcriptPath, Date.now(), session.agent) : [],
    subagentActivity: (session, taskId, limit, stepChars) =>
      session.transcriptPath
        ? d.subagents.read(session.transcriptPath, taskId, Date.now(), { limit, stepChars }, session.agent)
        : null,
    // A question's prompts, or a plan waiting on approval with its text (the phone's plan card).
    question: (session) =>
      session.agent === "claude" && session.transcriptPath ? readPendingAsk(session.transcriptPath) : null,
    liveActivity: (session, limit, stepChars) =>
      session.transcriptPath ? readActivity(session.agent, session.transcriptPath, limit, { stepChars }) : null,
    verbose: config.remoteVerbose,
    // The phone's "what changed": the same reader Telegram's diff pages use.
    diff: d.runtime.diff,
    // An image a chat's agent showed, for the phone: only inside that chat's workspace.
    image: (source, cwd, root) => readPhoneImage(source, cwd, {}, root),
    // What enabled add-ons add to the phone: view fields, command kinds, pictures and media (RasanAI).
    addonPhone: d.addons.remotePhone(),
    claudeLimits: d.claudeLimits,
    // The phone's Refresh on Usage: the same once-a-minute refresher as the Mac's button.
    refreshUsage: d.refreshUsage,
    stats: (range, agent) => d.usageStats.view(range, agent),
    controls: d.machine.phoneControls(),
    hotspot: d.machine.phoneHotspot(),
    telegramAvatar: { apply: (request) => d.telegramAvatar.apply(request) },
    channelsSetup: {
      state: () => d.channelsSetup.state(),
      telegram: (change) => d.channelsSetup.telegram(change),
      cliq: (change) => d.channelsSetup.cliq(change),
    },
    voice: d.voice,
    notify: d.notify,
    sendDefault: d.sendDefault,
    claudeAccounts: d.claudeAccounts,
    presets: d.presets,
    awake: d.machine.phoneAwake(),
    // A signed phone may start a chat in a listed workspace; the bridge re-reads the list per command.
    answerer: d.answers,
    projectIcons: () => d.addons.projectIcons()?.current() ?? {},
    renamer: { rename: (sessionId, title) => d.router.rename(sessionId, title) },
    archiver: { archive: (key, archived) => d.archiveThread(key, archived) },
    closer: { close: (sessionId) => d.router.close(sessionId) },
    addons: () => d.addons.enabledIds(),
    workspaceActions: {
      repos: () => d.addons.workspaceActions()?.repos() ?? [],
      archive: async (workspaceId) =>
        d.addons.workspaceActions()?.archive(workspaceId) ?? { ok: false, reason: d.hostOff },
      create: async (repoId) => d.addons.workspaceActions()?.create(repoId) ?? { ok: false, reason: d.hostOff },
      prPrompt: (workspaceId) => d.addons.workspaceActions()?.prPrompt(workspaceId) ?? null,
    },
    newChat: {
      workspaces: () => d.newChatHost()?.workspaces(20) ?? [],
      models: () => d.addons.chatModels(),
      start: async (args) =>
        d.newChatHost() ? newChatControl(d.newChatHost()!).startChat(args) : { ok: false, reason: d.hostOff },
    },
  };
}
