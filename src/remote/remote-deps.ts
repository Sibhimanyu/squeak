// What a RemoteBridge is given: its dependencies (every reader and actor behind a phone kind) and the channel store.
// Types only. A kind whose dependency is absent is refused, and its page hidden from the phone.
import { type PinAction } from "../voice/relay-protocol.js";
import type { AwakeEnd, AwakeState } from "../machine/awake-session.js";
import { type LidActionSettings, type OpenActionSettings } from "../machine/lid-actions.js";
import type { AwakeRules } from "../machine/power-monitor.js";
import type { HotspotState } from "../machine/hotspot.js";
import { type ControlChange, type MacApp, type MacControlsState } from "../machine/mac-controls.js";
import type { WorkSteps } from "../fleet/work-steps.js";
import type { FrontTabs } from "../fleet/window-tabs.js";
import type { StatsAgent, StatsRange, UsageStatsView } from "../usage/usage-stats.js";
import type { FleetSnapshot } from "../fleet/fleet-monitor.js";
import { type NewChatWorkspace } from "../fleet/new-chat.js";
import { type NewChatAgent, type StartChatOutcome } from "../fleet/chat-starter.js";
import { type SendDefault } from "../fleet/send-default.js";
import type { QueueAction, QueueItem, ReplyOptions, ReplyOutcome } from "../fleet/reply-types.js";
import type { ClaudeLimits } from "../fleet/claude-limits.js";
import type { Activity } from "../fleet/activity.js";
import type { PhoneImageResult } from "./phone-image.js";
import { type TranscriptMessage } from "../fleet/transcript.js";
import type { FleetSession } from "../fleet/types.js";
import type { BackgroundTask } from "../fleet/background-work.js";
import type { QuestionPrompt } from "../fleet/pending-question.js";
import type { Answerer } from "../fleet/answer-command.js";
import type { CloudLocation } from "../cloud/location.js";
import type { ChannelDoc } from "../cloud/store.js";
import type { ChatModel } from "../fleet/chat-models.js";
import { type WorkSplit } from "../fleet/work-split.js";
import { type RemoteNative } from "./native-phone.js";
import { type SubagentActivity } from "../fleet/subagent-activity.js";
import { type AccountRelay } from "../cloud/account.js";
import {
  type PhoneHeat,
  type RemoteWorkspaceActions,
  type RemoteArchiver,
  type RemoteCloser,
  type RemoteRenamer,
  type RemoteAddonPhone,
  type RemoteDiffReader,
} from "./remote-types.js";

export interface RemoteActivity {
  at: string;
  device: string;
  outcome: "sent" | "refused" | "rejected";
  detail: string;
}

export interface ChannelStore {
  get(path: string): Promise<ChannelDoc | null>;
  /** `timeoutMs`: a big write's own limit (a film's chunk); stores without one ignore it. */
  set(path: string, doc: ChannelDoc, options?: { timeoutMs?: number }): Promise<void>;
  list(collection: string): Promise<Array<{ id: string; doc: ChannelDoc }>>;
  delete(path: string): Promise<void>;
  /**
   * Present when the store can stream changes (the Realtime Database). The
   * bridge then runs a pass as soon as a phone writes, and polls only as a
   * fallback. A change only wakes the pass; every check still runs on what
   * the pass reads.
   */
  watch?(
    path: string,
    onChange: () => void,
    options?: { onOpen?: () => void; onError?: (error: Error) => void },
  ): () => void;
  /** Whether the stream is up and subscribed; then the bridge's safety pass stretches to 5 min. */
  streamHealthy?(): boolean;
}

export interface RemoteReplier {
  lastTurnText(sessionId: string): string | null;
  lastTurnId(sessionId: string): string | null;
  /** Whether a session no host app owns can be answered at all; absent: only host chats can. */
  canReply?(session: FleetSession): boolean;
  /** Claude is compacting the chat's context now; absent on a replier that cannot tell. */
  isCompacting?(sessionId: string): boolean;
  /** Why the newest turn failed, in the agent's words; absent or null when unknown. */
  lastTurnError?(sessionId: string): string | null;
  send(
    sessionId: string,
    text: string,
    onFailed: (message: string) => void,
    options?: ReplyOptions,
  ): Promise<ReplyOutcome>;
  /** Told when a chat's queue may have changed, so the phone sees it at once. Absent: the tick catches up. */
  setOnQueueChange?(listener: ((sessionId: string) => void) | null): void;
  /** The chat's Conductor queue; null when it can't be read (relay down, not a Conductor chat). */
  queue?(sessionId: string): Promise<QueueItem[] | null>;
  queueAction?(
    sessionId: string,
    messageId: string,
    action: QueueAction,
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** The chat's readable messages, oldest first, for the phone's history above the turn. */
  transcript?(
    sessionId: string,
    limit: number,
    before?: number | null,
  ): { messages: TranscriptMessage[]; nextBefore?: string | null };
  /** The tool calls between a message and the one before it, for the phone's "Worked" row; null when not found. */
  workBetween?(sessionId: string, messageId: string): WorkSteps | null;
  /** Conductor's Stop for a working chat. Absent: a phone's Stop is refused. */
  stopTurn?(sessionId: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** A chat's model, thinking level and fast mode. Absent: a phone's change is refused. */
  setSetup?(
    sessionId: string,
    setup: { model: string; thinkingLevel?: string; fastMode: boolean },
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
}

/** Starting chats from a phone. Absent means this Mac does not offer it. */
export interface RemoteChatStarter {
  /** Re-read from the registry on every call: the phone's copy is never trusted. */
  workspaces(): NewChatWorkspace[];
  /** The models Conductor offers for a new chat; absent on a Mac that cannot choose one. */
  models?(): ChatModel[];
  start(args: {
    workspaceId: string;
    agent: NewChatAgent;
    text: string;
    model?: string;
    thinking?: string;
    split?: WorkSplit;
  }): Promise<StartChatOutcome>;
}

export interface RemoteBridgeDependencies {
  configPath: string;
  projectId: string;
  /** Built per config, since a reset changes nothing but the channel path. */
  store: ChannelStore;
  replier: RemoteReplier;
  snapshot: () => FleetSnapshot;
  /**
   * A working session's current turn (fleet/activity.ts). Without it the
   * phone shows only the last message, as before.
   */
  activity?: ((session: FleetSession) => Activity | null) | null;
  /**
   * Workspace actions (fleet/workspace-actions.ts): archive one, make one in a repository, and the prompt that
   * asks a chat to open a pull request. Absent: the phone offers none of them.
   */
  workspaceActions?: RemoteWorkspaceActions | null;
  /** A working Claude chat's subagents and background shells (fleet/background-work.ts). Absent: none shown. */
  background?: ((session: FleetSession) => BackgroundTask[]) | null;
  /** Workspaces a phone may start a chat in, and the way to start one. */
  newChat?: RemoteChatStarter | null;
  /** Squeak's own chats: the open request's fields, answering it, and starting a chat. Absent: refused, and not shown. */
  native?: RemoteNative | null;
  /** Renames a Conductor chat (its title in Conductor's own database). Absent: renames are refused. */
  renamer?: RemoteRenamer | null;
  /** Closes a Conductor chat's tab. Absent: closing is refused. */
  closer?: RemoteCloser | null;
  /** Archives a thread in Squeak (fleet/thread-archive.ts). Absent: archive commands are refused. */
  archiver?: RemoteArchiver | null;
  /** The add-ons enabled now (`/state.addons`), so a phone draws a host's own screens only when it is on. */
  addons?: (() => string[]) | null;
  /** Conductor's icon for each repository, shrunk, by repository name (fleet/project-icons.ts). */
  projectIcons?: (() => Record<string, string>) | null;
  /** Answers a chat's pending question or plan (src/fleet/answer.ts). */
  answerer?: Answerer | null;
  /**
   * Take a fresh Claude usage reading (`ClaudeLimitsRefresher.refresh`,
   * a usage fetch, no tokens spent, throttled to once a minute). Absent: a phone's Refresh is refused.
   */
  refreshUsage?: (() => Promise<{ refreshed: boolean; throttled: boolean; error?: string }>) | null;
  /**
   * Hotspot failover (machine/hotspot.ts): its state for the phone, and the
   * way to set it up, switch now, or switch back. Absent: phones hide it.
   */
  /** Detailed usage over a range (usage/usage-stats.ts). Absent: phones hide Usage › Details. */
  stats?: (range: StatsRange, agent?: StatsAgent) => Promise<UsageStatsView>;
  /** Live controls (machine/mac-controls.ts): their state for the phone, and one change at a time. Absent: phones hide the page. */
  controls?: {
    state(): MacControlsState;
    apply(
      change: ControlChange,
    ): Promise<
      | { ok: true; state: MacControlsState; apps?: MacApp[]; tabs?: FrontTabs; icons?: Record<string, string> }
      | { ok: false; reason: string }
    >;
  };
  /** Set the Telegram bot's photo to Squeak's logo (telegram/avatar.ts). Present: phones show the button (`telegramAvatar: true`). */
  telegramAvatar?: {
    apply(request: unknown): Promise<{ ok: true; message: string } | { ok: false; reason: string; retry?: boolean }>;
  };
  /**
   * Telegram and Cliq setup (squeak/channels-setup.ts). Absent: phones hide the setup, and a change is refused.
   * `state()` is non-secret by construction; a bot token and a webhook URL travel only inside a signed command and
   * end in `.env`, never in a log, a result or the view. The phone asks Face ID before it sends any change but a test.
   */
  channelsSetup?: {
    state(): unknown;
    telegram(change: unknown): Promise<{ ok: true; message: string } | { ok: false; reason: string }>;
    cliq(change: unknown): { ok: true; message: string } | { ok: false; reason: string };
  } | null;
  /**
   * What a reply to a working chat does when the phone names no mode (fleet/send-default.ts). Absent: steer, and a
   * phone's change is refused.
   */
  sendDefault?: {
    state(): SendDefault;
    apply(request: unknown): { ok: true; state: SendDefault } | { ok: false; reason: string };
  } | null;
  /** Notification settings (fleet/notify-settings.ts). Absent: phones hide the page, and a change is refused. */
  notify?: {
    state(): unknown;
    apply(request: unknown): { ok: true; state: unknown } | { ok: false; reason: string };
  } | null;
  /**
   * The saved Claude accounts (fleet/claude-accounts.ts). `state()` is null unless this Mac can switch; it never
   * carries a token. Absent or null: phones hide the section, and a switch is refused.
   */
  claudeAccounts?: {
    state(): unknown;
    apply(request: unknown): Promise<{ ok: true; current: string | null } | { ok: false; reason: string }>;
  } | null;
  /** New chat presets (fleet/chat-presets.ts). Absent: phones use their built-in defaults and cannot edit. */
  presets?: {
    state(): unknown;
    apply(request: unknown): { ok: true; state: unknown } | { ok: false; reason: string };
  } | null;
  /**
   * Phone calls (voice/): who they ring, and a test call. Absent: phones hide the page, and a change is refused.
   * `test` starts a call with a made-up question and answers at once; how it went is in `state()`'s `lastTest`.
   */
  voice?: {
    state(): unknown;
    /** The recent calls with their steps (voice/phone-voice.ts); sent only to a phone whose `caps` name `calls`. */
    calls?(): unknown;
    apply(request: unknown): { ok: true; state: unknown } | { ok: false; reason: string };
    test(): { ok: true } | { ok: false; reason: string };
    /** Change the pin the gateway asks for: it needs the current one. Answers when the gateway has. */
    changePin(current: string, next: string): Promise<{ ok: true } | { ok: false; reason: string }>;
    /** Change, turn off, turn on or reset the pin (voice/pin-keeper.ts); a reset needs no current pin. */
    pinAction(action: PinAction): Promise<{ ok: true } | { ok: false; reason: string }>;
    /** Update the Home Assistant add-on (voice/gateway-update.ts): `{ gatewayUpdate: true }`. Absent: refused. */
    gatewayUpdate?(): Promise<{ ok: true } | { ok: false; reason: string }>;
    /**
     * The sample the Mac app's "Play sample" plays (an 8 kHz mono WAV made with the call voice); null when it could
     * not be made or one is being made. Absent: the phone is not offered a sample.
     */
    preview?(voice: string, engine?: string, speed?: number): Promise<Buffer | null>;
  } | null;
  hotspot?: {
    state(): HotspotState;
    apply(request: unknown): Promise<{ ok: true; state: HotspotState } | { ok: false; reason: string }>;
  } | null;
  /** The awake session. Absent: phones hide it, and a change is refused. */
  awake?: {
    state(): AwakeState | null;
    /** Whether a lid-closed session can start (the sudoers rule is installed). */
    lidReady?(): boolean;
    /** What a closed lid does (lid-actions.ts); a phone may change it with a `lidActions` command. */
    lidActions?(): LidActionSettings;
    /** What a session does while the lid is open; its presence tells a phone this Mac has the two modes. */
    openActions?(): OpenActionSettings;
    /** The effective safety floors, for the phone to draw. */
    rules?(): AwakeRules;
    /** How the last session ended, so the phone can say a safety rule did. */
    lastEnd?(): AwakeEnd | null;
    /** Sleep left disabled outside any session; null when none. */
    sleepProblem?(): string | null;
    /** The Mac's battery, power draw and lid, as last read. */
    power?(): {
      percent: number | null;
      onBattery: boolean | null;
      watts: number | null;
      lidClosed: boolean | null;
    } | null;
    /** Temperatures and fans while a session runs (machine/heat.ts); null otherwise. */
    heat?(): PhoneHeat | null;
    apply(
      request: unknown,
    ):
      | Promise<{ ok: true; state: AwakeState | null } | { ok: false; reason: string }>
      | { ok: true; state: AwakeState | null }
      | { ok: false; reason: string };
  } | null;
  /** Claude's last plan-limit reading, for the read-only usage view on the phone. */
  claudeLimits?: (() => ClaudeLimits | null) | null;
  /**
   * The question a session waiting on you asked, whole (fleet/question.ts),
   * so the phone can show every option instead of a one-line summary.
   */
  question?:
    | ((session: FleetSession) => { toolUseId: string; questions: QuestionPrompt[]; plan?: string | null } | null)
    | null;
  /**
   * Subscribe to fresh snapshots. When one differs in what the phone shows
   * (state, title, detail — not just a newer timestamp) the bridge publishes
   * at once instead of waiting for its next pass. Optional; without it the
   * cadence alone applies.
   */
  onSnapshot?: ((listener: (snapshot: FleetSnapshot) => void) => () => void) | null;
  /**
   * The Realtime Database URL when `store` is one. It goes into the pairing code.
   */
  databaseUrl?: string | null;
  /**
   * Where the channel lives now (docs/cloud-layer.md); decides the pairing code's `r` (Firebase) or `cu` + `ck`
   * (Catalyst). Absent: `databaseUrl` as before.
   */
  location?: (() => CloudLocation | null) | null;
  /**
   * The channel id a new channel should take (the hosted relay's Mac id, which the account provisioned before the
   * bridge existed). Used only when this Mac has no channel yet and the id is 22+ url-safe characters.
   */
  preferredChannelId?: (() => string | null) | null;
  /** The relay's account routes (cloud/account.ts); null/absent or a non-Catalyst location: accounts are off. */
  accountRelay?: (() => AccountRelay | null) | null;
  /** Told once for every device of the linked account added without a code (Telegram/Cliq card; a security event). */
  onOwnDeviceAdded?: ((info: { name: string; email: string; text: string }) => void) | null;
  /**
   * A session's current turn with whole steps (`readActivity` with
   * `stepChars`), for the phone's verbose view (live-turn.ts). Used only
   * with a streaming store (the Realtime Database). Without it, on
   * Firestore, or with `verbose: false` (SQUEAK_REMOTE_VERBOSE=off), a phone
   * asking for verbose gets nothing beyond the snapshot.
   */
  liveActivity?: ((session: FleetSession, limit: number, stepChars: number) => Activity | null) | null;
  verbose?: boolean;
  /**
   * One subagent's steps (fleet/subagent-activity.ts) for the phone's subagent feed; null when the session has
   * no such task. Same gates as `liveActivity`. Absent: the `subagent` command is refused.
   */
  subagentActivity?:
    | ((session: FleetSession, taskId: string, limit: number, stepChars: number) => SubagentActivity | null)
    | null;
  /** Reads a chat's diff for the phone's "what changed". Absent: refused. */
  diff?: RemoteDiffReader | null;
  /** Reads an image a chat's agent named, for the phone (phone-image.ts). Absent: refused. */
  /** `root`, when given, is the folder the image must be inside; `cwd` only resolves a relative path. */
  image?: ((source: string, cwd: string, root?: string) => Promise<PhoneImageResult>) | null;
  /**
   * What enabled add-ons add to the phone: view and session fields, command kinds core does not know, pictures and
   * media (a workflow's card, a film). Absent: phones see core's view only, and such commands are refused.
   */
  addonPhone?: RemoteAddonPhone | null;
  /**
   * Where the direct same-Wi-Fi path listens (local-channel.ts), for the sealed
   * view: a phone that cannot find the Mac by Bonjour tries these addresses.
   * Absent or null: the view carries no `local`.
   */
  localEndpoint?: (() => { port: number; hosts: string[]; tag: string } | null) | null;
  /** Called after a phone is approved or revoked, or the channel is reset: the direct path opens or closes its port. */
  onDevicesChanged?: (() => void) | null;
  now?: () => number;
  macName?: string;
}
