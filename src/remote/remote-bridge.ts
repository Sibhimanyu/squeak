import { isUnclaimedHeadless } from "../fleet/active.js";
import { PHONE_CALLS_CAP } from "../voice/phone-voice.js";
import { type PinAction } from "../voice/relay-protocol.js";
import type { AwakeEnd, AwakeState } from "../fleet/awake-session.js";
import {
  LID_ACTION_KEYS,
  OPEN_ACTION_KEYS,
  type AwakeMode,
  type LidActionSettings,
  type OpenActionSettings,
} from "../fleet/lid-actions.js";
import type { AwakeRules } from "../fleet/power-monitor.js";
import type { HotspotState } from "../fleet/hotspot.js";
import { type ControlChange, type MacApp, type MacControlsState } from "../fleet/mac-controls.js";
import type { WorkSteps } from "../fleet/work-steps.js";
import type { FrontTabs } from "../fleet/window-tabs.js";
import type { StatsAgent, StatsRange, UsageStatsView } from "../fleet/usage-stats.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { logger } from "../utils/logger.js";
import type { FleetSnapshot } from "../fleet/fleet-monitor.js";
import { type NewChatWorkspace } from "../fleet/new-chat.js";
import { type NewChatAgent, type StartChatOutcome } from "../fleet/chat-starter.js";
import { chatTitle, sessionLabel } from "../fleet/radar.js";
import { resolveSendMode, type SendDefault } from "../fleet/send-default.js";
import type { QueueAction, QueueItem, ReplyMode, ReplyOptions, ReplyOutcome } from "../fleet/reply-types.js";
import type { TranscriptResult } from "../fleet/transcript.js";
import { replyTargetFor } from "../fleet/reply-router.js";
import { workFolder as sessionWorkFolder } from "../fleet/session-folder.js";
import type { ClaudeLimits } from "../fleet/claude-limits.js";
import type { Activity } from "../fleet/activity.js";
import type { DiffFile, WorkspaceDiff } from "../fleet/diff-view.js";
import type { PhoneImageResult } from "./phone-image.js";
import { HISTORY_DELTA_ACTION, HISTORY_DELTA_CAP } from "./history-delta.js";
import {
  HistoryCloudSync,
  newHistToken,
  relayHistStore,
  HIST_RETENTION_MS,
  type HistCandidate,
} from "./history-cloud.js";
import { type TranscriptMessage } from "../fleet/transcript.js";
import type { FleetSession } from "../fleet/types.js";
import type { BackgroundTask } from "../fleet/background-work.js";
import type { QuestionPrompt } from "../fleet/pending-question.js";
import type { AddonCommandHandler, AddonPhoneCall, PhoneMediaResult } from "../addons.js";
import { NonceLedger, NONCE_WINDOW_MS } from "./nonce-ledger.js";
import {
  PHONE_GENERIC_CAP,
  PHONE_RECENT_LIMIT,
  PHONE_RECENT_MAX,
  PHONE_WORKSPACE_LIMIT,
  buildPhoneView,
  recentSessions,
  type PhoneAwakeInput,
  type PhoneSessionFacts,
  type PhoneView,
  type PhoneVoiceInput,
  type PhoneWorkspace,
} from "./phone-view.js";
import { PhoneSessionReader } from "./phone-view-facts.js";
import { PHONE_PONDS2_CAP } from "./phone-view-pond.js";
import { handleStart, handleNative } from "./commands/chat-start.js";
import {
  handleQueue,
  handleStop,
  handleAttach,
  handleWorkspace,
  handleSetup,
  handleRename,
  handleClose,
  handleArchive,
} from "./commands/chat-ops.js";
import { handlePond } from "./commands/pond.js";
import { handleDiff, handleWork, handleHistory, handleSubagent, handleImage } from "./commands/reading.js";
import { handleMedia, handleVoiceSample, handleAddonCommand } from "./commands/media.js";
import {
  handleHotspot,
  handleLidActions,
  handleStats,
  handleNotify,
  handleSendDefault,
  handleClaudeAccount,
  handleChannelSetup,
  handlePresets,
  handleVoice,
  handleTelegramAvatar,
  handleControls,
  handleAwake,
  handleUsage,
  handleAnswer,
  handleAccountLink,
  handleAccountUnlink,
} from "./commands/settings.js";
import { gatePhoneCommand, type PhoneVerdict } from "./phone-gate.js";
import { AnswerRateLimit } from "../fleet/answer-command.js";
import type { AnswerCommand, Answerer } from "../fleet/answer-command.js";
import type { CloudLocation } from "../cloud/location.js";
import { movePath, sealPhoneMove } from "../cloud/move.js";
import type { ChannelDoc } from "../cloud/store.js";
import type { ChatModel } from "../fleet/chat-models.js";
import { SPLIT_WORKERS, type SplitWorker, type WorkSplit } from "../fleet/work-split.js";
import { PhoneAttachments } from "../fleet/phone-attachments.js";
import {
  NATIVE_PERMISSION_MODES,
  PHONE_NATIVE_CAP,
  type NativeProjectChoice,
  type PhoneDuckPlace,
  type PhoneHostThread,
  type PhonePond,
  type PhonePondDetail,
  type PhonePondOrder,
  type RemoteNative,
} from "../fleet/native-phone.js";
import { isNativeKey, nativeSessionId } from "../fleet/native-reply.js";
import { MainRepoFinder, matchPond } from "./pond-match.js";
import { condenseHistory, LIVE_STEP_CHARS, LIVE_STEPS, liveHistoryHandle, LiveTurnPublisher } from "./live-turn.js";
import {
  buildFlockThreadDoc,
  flockThreadDoc,
  PHONE_FLOCK_THREAD_CAP,
  reduceFlockEvents,
  type FlockReduction,
} from "./flock-thread.js";
import { flag } from "../squeak/flags.js";
import { buildPondRoom, PHONE_POND_ROOM_CAP, pondRoomDoc } from "./pond-room.js";
import { buildPondThreads, PHONE_POND_THREADS_CAP, pondThreadsDoc } from "./pond-threads.js";
import { SubagentFeedPublisher } from "./subagent-feed.js";
import { type SubagentActivity } from "../fleet/subagent-activity.js";
import {
  AccountTicketError,
  DEVREQ_MAX_AGE_MS,
  isAvatarJpeg,
  readDeviceRequest,
  type AccountRelay,
} from "../cloud/account.js";
import { sealToMember } from "../flotilla/crypto.js";
import { generateChannel, open, pairingCode, seal } from "./remote-crypto.js";
import { writeJsonAtomic } from "../utils/json-file.js";

// The view's names live in phone-view*.ts; these re-exports keep every importer of this module where it was.
export {
  PHONE_GENERIC_CAP,
  PHONE_RECENT_MAX,
  PHONE_WORKSPACE_LIMIT,
  phoneDucklings,
  phoneUsage,
  type PhoneUsage,
  type PhoneWorkspace,
} from "./phone-view.js";
export { PHONE_PONDS2_CAP, type PhoneViewPond } from "./phone-view-pond.js";

/**
 * Squeak's side of the remote channel (docs/remote-channel.md): publish an
 * encrypted snapshot for paired phones, take pairing requests, and run the
 * commands those phones send — after checking every one of them.
 *
 * The one rule everything here serves: **the Mac trusts a key, not a
 * server.** Firestore can drop, delay or invent documents; none of that can
 * make this code send a reply that a paired phone did not sign, for a turn
 * that is still current, within the last few minutes, exactly once.
 */

/** What is kept on the Mac, never in the cloud. Mode 0600. */
/** Heat as the phone shows it (fleet/heat.ts): whole °C, fan speeds rounded to 100 rpm. */
export interface PhoneHeat {
  level: "ok" | "warm" | "hot";
  chip: number | null;
  battery: number | null;
  fansRpm: number[];
  fansMax: boolean;
  fanControl: boolean;
}

export interface RemoteConfig {
  projectId: string;
  channelId: string;
  key: string;
  devices: PairedDevice[];
  /** The Catalyst owner account this Mac is linked to (web accounts); absent when unlinked. */
  account?: {
    userId: string;
    email: string;
    linkedAt: string;
    askOwnDevices?: boolean;
    /** "Keep recent chats in Squeak's cloud (encrypted)": absent = on for a hosted Mac, false = off (the copy is deleted). */
    keepHistoryInCloud?: boolean;
  };
  /** The write token of this channel's history in the cloud (relay `hist` kind): only this Mac holds it. */
  historyCloudToken?: string;
}

export interface PairedDevice {
  id: string;
  name: string;
  publicKey: string;
  pairedAt: string;
  revokedAt?: string | null;
  /** `"account"`: a web browser the Mac approved after its owner signed in; absent for a QR-paired phone. */
  via?: "account";
  /** True for a device of the linked account added without a code (the owner's choice; revocable). */
  addedAutomatically?: boolean;
}

export interface PendingPairing {
  id: string;
  name: string;
  publicKey: string;
  code: string;
  requestedAt: string;
  /** Web account requests only: who asked, and the key the pairing payload is sealed to when approved. */
  via?: "account";
  email?: string;
  boxKey?: string;
}

/** What a phone sends. Signed as the exact box string it arrives in. */
export interface RemoteCommand {
  v: 1;
  sessionId: string;
  /** The turn the phone was looking at; refused if the chat has moved on. */
  answersTurn: string | null;
  text: string;
  /**
   * Optional, signed with the rest. Absent means queue. Steer is still a plain
   * reply: it only changes where Conductor puts it when the agent is mid-turn.
   */
  mode?: ReplyMode;
  /**
   * Optional, signed with the rest: the phone's id for the message (a
   * lowercase UUID), passed to Conductor so the phone can find it in the
   * chat's queue (the live doc's `queue`) and steer or delete it later.
   */
  messageId?: string;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/**
 * A signed change to a message waiting in a Conductor chat's queue: steer it
 * into the running turn now (`promote`) or delete it (`cancel`). Same envelope
 * as a reply. There is no turn to match: the queued message's id is the
 * anchor, and it must still be in the queue when the Mac reads it.
 */
/**
 * A signed Stop for a working Conductor chat: the same as Conductor's own Stop
 * button. Same envelope as a reply; it names the turn the phone saw working,
 * so a Stop sent while one turn ran cannot stop the next.
 */
export interface StopCommand {
  v: 1;
  kind: "stop";
  sessionId: string;
  /** The chat's last finished turn as the phone saw it; absent when it had none. */
  answersTurn?: string | null;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/**
 * One piece of a photo for a chat (`sessionId`) or for a new chat's workspace (`workspaceId`): the phone
 * sends an image in signed chunks, the Mac saves it under that folder's `.context/attachments/` and answers
 * with the path when the last chunk lands (fleet/phone-attachments.ts).
 */
export interface AttachCommand {
  v: 1;
  kind: "attach";
  sessionId?: string;
  workspaceId?: string;
  uploadId: string;
  index: number;
  total: number;
  /** One slice of the image, base64. */
  data: string;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/**
 * A signed new name for a Conductor chat: the same as renaming it in Conductor. Same envelope as a reply;
 * only a chat the phone is shown, and only a plain one-line name.
 */
/**
 * A signed request to change what a chat runs: a model Conductor offers for the chat's own agent (so the
 * same provider), its thinking level, and fast mode. Absent level or fast: the chat keeps what it has,
 * or the model's default level when its current one does not apply.
 */
export interface RemoteWorkspaceActions {
  repos(): Array<{ id: string; name: string }>;
  archive(workspaceId: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  create(repoId: string): Promise<{ ok: true; workspaceId?: string } | { ok: false; reason: string }>;
  /** The text that asks a chat in this workspace to open a pull request; null when there is no such workspace. */
  prPrompt(workspaceId: string): string | null;
}

/** Archive a workspace, make one in a repository, or ask a chat to open a pull request. */
export interface WorkspaceCommand {
  v: 1;
  kind: "workspace";
  action: "archive" | "create" | "createPr";
  workspaceId?: string;
  repoId?: string;
  /** For createPr: the chat to ask, and the turn the phone saw. */
  sessionId?: string;
  answersTurn?: string | null;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/** One subagent or background shell, as the phone draws it. */
export interface PhoneBackgroundTask {
  id: string;
  kind: "agent" | "shell";
  label: string;
  status: "running" | "done" | "failed" | "stopped";
  background?: true;
  startedAt?: string;
  endedAt?: string;
  summary?: string;
  /** A subagent's own id, and whether its transcript can be read: the phone may then ask for its steps (`subagent` command). */
  agentId?: string;
  hasSteps?: true;
}

export interface SetupCommand {
  v: 1;
  kind: "setup";
  sessionId: string;
  model: string;
  thinking?: string;
  fast?: boolean;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

export interface RenameCommand {
  v: 1;
  kind: "rename";
  sessionId: string;
  title: string;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/**
 * A signed request to close a Conductor chat's tab: the same as closing it in Conductor. Same envelope as a
 * rename; only a chat the phone is shown, and never one that is running or waiting on an answer.
 */
export interface CloseCommand {
  v: 1;
  kind: "close";
  sessionId: string;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/**
 * A signed request to archive (or unarchive) a chat in Squeak: hidden in Squeak only, never touching the host app's
 * database or the agent's files. `sessionId` is the handle the phone's view gives the chat; `archived` is strict.
 */
export interface ArchiveCommand {
  v: 1;
  kind: "archive";
  sessionId: string;
  archived: boolean;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/** What a phone may archive: a thread, by fleet key, through the same path as the Mac's menu. */
export interface RemoteArchiver {
  archive(key: string, archived: boolean): Promise<{ ok: true } | { ok: false; reason: string }>;
}

/** What a phone may close: a Conductor chat's tab, nothing else. */
export interface RemoteCloser {
  close(sessionId: string): Promise<"closed" | "busy" | "missing"> | "closed" | "busy" | "missing";
}

/** A chat's name is one short line. */
export const RENAME_MAX_CHARS = 120;

/** What a phone may rename: Conductor's chat title, nothing else. */
export interface RemoteRenamer {
  rename(sessionId: string, title: string): boolean;
}

/**
 * A signed request to see what a chat changed: its file list against the
 * base branch, and one file's patch when `file` names its index in that list.
 * Read-only, but it reveals code, so it is signed like everything else and
 * answered only for a chat the phone is shown.
 */
export interface DiffCommand {
  v: 1;
  kind: "diff";
  sessionId: string;
  file?: number;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/**
 * A signed request for the work between two messages of a chat: the steps behind a "Worked · N steps" row.
 * `messageId` is the rowid, as a string, of the message the row sits before (the history entry's `id`). Read-only; answered
 * only for a chat the phone is shown, and only while verbose is allowed on this Mac.
 */
export interface WorkCommand {
  v: 1;
  kind: "work";
  sessionId: string;
  messageId: string;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/**
 * A signed request for an image the chat's agent put in its answer
 * (`![alt](source)`), which the phone cannot open itself. Read-only; answered
 * only for a source the chat's own messages name, inside its workspace
 * (phone-image.ts).
 */
export interface ImageCommand {
  v: 1;
  kind: "image";
  sessionId: string;
  /**
   * Other keys (a film's id, a workflow session's key) make the command an add-on's: it names the picture's owner
   * and `sessionId` is ignored (`AddonPhoneImages.fields`).
   */
  [addonField: string]: unknown;
  source: string;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/**
 * Fetch media an add-on's card plays (a film, a soundtrack): the Mac makes a phone copy and leaves it in the channel
 * as sealed chunks (`media/<id>-<i>`), named in the result. Other keys name its owner (`AddonPhoneMedia.fields`).
 */
export interface MediaCommand {
  v: 1;
  kind: "media";
  [addonField: string]: unknown;
  source: string;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/** Raw bytes per sealed chunk: base64 twice over stays under the rules' 900,000-character box. */
/** Own-account devices added without a code per minute; the relay holds the same limit per account. */
const AUTO_ADD_PER_MINUTE = 5;
const PONDS_REFRESH_MS = 30_000;
const NATIVE_ICONS_REFRESH_MS = 60_000;
/** A bare Squeak chat for a host-listed thread the snapshot lacks: enough to open it for history and queue, nothing more. */
function hostThreadSession(thread: PhoneHostThread, pond: PhonePond): FleetSession {
  return {
    key: thread.key,
    source: "squeak-native",
    agent: "claude",
    origin: "squeak",
    sourceId: thread.key.replace(/^squeak-native:/, ""),
    agentSessionId: null,
    hostSessionId: null,
    cwd: thread.cwd,
    repoName: pond.name,
    ...(pond.projectId ? { projectId: pond.projectId } : {}),
    branch: thread.branch ?? null,
    ...(thread.duckId ? { duckId: thread.duckId } : {}),
    title: thread.title || null,
    state: thread.state as FleetSession["state"],
    detail: null,
    lastActivityAt: thread.at,
    transcriptPath: null,
    contextPercent: null,
    retired: false,
    baseRef: null,
    costUsd: null,
    pid: null,
    alive: false,
    git: null,
    stateSource: "squeak",
  } as FleetSession;
}

/** The pond a phone has open is read at most this often, and never for longer than 3 s. */
const POND_DETAIL_REFRESH_MS = 10_000;
/**
 * A signed change to the pond list: hide or show one (`hide`, the Mac's Hide/Unhide), or set the order (`order`: the
 * keys of ponds this Mac shows, in the person's order, or `mode: "newest"` to go back to newest first). A pond's key
 * is its `projectId`, else its `id` (what the Mac's pond order keeps). Strict shape; ids come from the phone's view
 * and are checked against the Mac's own ponds.
 */
export interface PondCommand {
  v: 1;
  kind: "pond";
  op: "hide" | "order" | "leave" | "duck-place" | "message" | "room-post" | "room-task" | "room-drop";
  pondId?: string;
  /** `duck-place`: the duck (a `duckId` of a chat in the phone's view), where it goes, and an optional first message. */
  duckId?: string;
  place?: PhoneDuckPlace;
  message?: string;
  /** `room-task`: the Room message to make a Task of. `room-drop`: the Task to drop. `room-post` carries `text`. */
  messageId?: string;
  taskId?: string;
  text?: string;
  threadId?: string;
  hidden?: boolean;
  ids?: string[];
  mode?: "newest";
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

export const MEDIA_CHUNK_BYTES = 384 * 1024;
/** One chunk's write: ~700 KB, which a slow uplink (measured 28 KB/s behind a proxy) needs ~25 s for. */
export const MEDIA_CHUNK_TIMEOUT_MS = 90_000;
/** How long chunks stay in the channel before the Mac deletes them. */
/** The newest user message a phone session row carries. */
export const MEDIA_TTL_MS = 30 * 60_000;
/** One voice sample per device in this long. */
export const VOICE_SAMPLE_GAP_MS = 5_000;

/** What the bridge asks the add-on host for; every answer comes only from enabled add-ons (src/addon-host.ts). */
export interface RemoteAddonPhone {
  viewFields(snapshot: FleetSnapshot, caps: readonly string[]): Record<string, unknown>;
  sessionFields(session: FleetSession): Record<string, unknown>;
  /** The handler for a command kind; `disabled` when its add-on is loaded but off; null when no add-on has it. */
  command(kind: string): { handler: AddonCommandHandler } | { disabled: true } | null;
  image(command: Record<string, unknown>, call: AddonPhoneCall): { projectDir: string } | { refuse: string } | null;
  media(
    command: Record<string, unknown>,
    call: AddonPhoneCall,
  ):
    | { source: string; projectDir: string; prepare: (source: string, projectDir: string) => Promise<PhoneMediaResult> }
    | { refuse: string }
    | null;
}

/** What reads a workspace's diff (fleet/diff-view.ts). */
export interface RemoteDiffReader {
  readSummary(dir: string, baseRef: string | null): Promise<WorkspaceDiff | null>;
  readFilePatch(dir: string, baseRef: string | null, file: DiffFile): Promise<string | null>;
}

/**
 * A signed, read-only request for one page of a chat's earlier messages. Same envelope as every command
 * (device signature, expiry, nonce), but no turn to match: it changes nothing. The Mac answers in a `live`
 * document (`historyPageDoc`) the phone reads, and the result names it.
 */
export interface HistoryCommand {
  v: 1;
  kind: "history";
  /** A session key the phone is shown. */
  key: string;
  /** A cursor from an earlier page (`nextBefore`, or an entry's `id`): digits only. Absent: the newest page. */
  before?: string;
  /**
   * History cache: instead of `before`, the cursor of the newest message the phone holds; the Mac answers with what
   * came after it (history-delta.ts). Only for a phone whose caps name `histdelta`. Digits only.
   */
  after?: string;
  /** Entries wanted, 1 to HISTORY_PAGE_MAX; more is clamped. */
  n?: number;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/**
 * A signed request for the steps of one Claude subagent of the chat the phone has open (docs/remote-channel.md,
 * "Subagent feed"). Exactly these keys. `taskId` is the tool-use id of the subagent's Agent call, as the view's
 * `background` lists it; `null` stops the feed. Changes nothing; the Mac answers in `live/<handle>-s`.
 */
export interface SubagentCommand {
  v: 1;
  kind: "subagent";
  /** The session the phone has open (its presence names the same one). */
  key: string;
  taskId: string | null;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/** The most entries one history page holds. */
export const HISTORY_PAGE_MAX = 12;

export interface QueueCommand {
  v: 1;
  kind: "queue";
  sessionId: string;
  messageId: string;
  action: QueueAction;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/**
 * A signed request to start a new chat in an existing workspace. Same
 * envelope as a reply (nonce, expiry, device signature over the sealed box);
 * the `kind` is what tells them apart. A reply carries no `kind` at all, so
 * replies stay byte-identical to before.
 */
export interface StartCommand {
  v: 1;
  kind: "start";
  workspaceId: string;
  agent: NewChatAgent;
  text: string;
  /** A model alias the Mac offered (`chatModels`), and a thinking level it takes. Absent: the workspace's usual. */
  model?: string;
  thinking?: string;
  /** Which models code and run, and whether to plan first (fleet/work-split.ts). Absent: one model does it all. */
  split?: WorkSplit;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/**
 * A signed answer to a Squeak (native) chat's open request, or a new native chat (docs/remote-channel.md,
 * "Squeak's own chats from the phone"). `respond` names the chat by its fleet key, the request by id, and is
 * matched on the Mac against the session host's current open request; `start` names a project the Mac lists.
 */
export type NativeCommand = {
  v: 1;
  kind: "native";
  nonce: string;
  expiresAt: number;
} & (
  | {
      action: "respond";
      sessionKey: string;
      requestId: string;
      decision: "allow" | "deny";
      message?: string;
      scope?: "session";
      /** A question's picks: `[{question: index, picked: option label}]`. */
      answers?: Array<{ question: number; picked: string }>;
    }
  | {
      action: "start";
      projectId: string;
      where: "newWorkspace" | "workspace" | "folder";
      workspaceId?: string;
      agent: NewChatAgent;
      model: string;
      effort?: string;
      permissionMode: string;
      text: string;
    }
);

/**
 * A signed request to take a fresh Claude usage reading (the Mac's Refresh,
 * from the phone). It carries nothing but the envelope: no text, no target.
 * The reading is one usage fetch that spends no tokens; the Mac's refresher
 * still runs it at most once a minute whoever asks, and the phone gets the
 * cached one inside that minute.
 */
export interface UsageCommand {
  v: 1;
  kind: "usage";
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/**
 * A signed change to the Mac's awake session (fleet/awake-session.ts): `on`
 * false ends it; true starts one for `minutes` (absent: until ended), or with
 * `extend` adds that many minutes to the running one. It reaches no agent and
 * carries no text. The first phones sent only `on`.
 */
export interface AwakeCommand {
  v: 1;
  kind: "awake";
  on: boolean;
  minutes?: number;
  extend?: number;
  /** Stay awake with the lid closed too; needs `minutes` and the Mac's sudoers rule. */
  lid?: boolean;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/**
 * A signed change to what the Mac does during an awake session (fleet/lid-actions.ts): with `mode`
 * "closed" (or absent, as the first phones sent it) when its lid closes during a lid-closed session,
 * with "open" while a session runs with the lid open. `settings` holds one to four of that mode's four
 * switches, booleans only. It reaches no agent and carries no text.
 */
export interface LidActionsCommand {
  v: 1;
  kind: "lidActions";
  mode?: AwakeMode;
  settings: Partial<LidActionSettings> | Partial<OpenActionSettings>;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/**
 * A signed live control of the Mac from the phone's Mac controls page
 * (fleet/mac-controls.ts): volume, mute, brightness, fans, screen off.
 * `change` holds exactly one of them, checked by `readControlChange`. It
 * reaches no agent and carries no text.
 */
export interface ControlsCommand {
  v: 1;
  kind: "controls";
  change: Record<string, unknown>;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/**
 * A signed ask for detailed usage (fleet/usage-stats.ts) over one range. It
 * reads only the Mac's own totals and reaches no agent; the answer travels in
 * the command's result, never in the published view.
 */
export interface StatsCommand {
  v: 1;
  kind: "stats";
  range: unknown;
  /** "claude" or "codex"; absent (an older phone): both together. */
  agent?: unknown;
  nonce: string;
  /** Epoch ms. */
  expiresAt: number;
}

/** The settings of a lidActions command if every key is known and every value a boolean; else null. */
export function readLidActionsChange(
  value: unknown,
  mode: AwakeMode = "closed",
): Partial<LidActionSettings> | Partial<OpenActionSettings> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const allowed: readonly string[] = mode === "open" ? OPEN_ACTION_KEYS : LID_ACTION_KEYS;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 0 || keys.some((key) => !allowed.includes(key))) {
    return null;
  }
  const change: Record<string, boolean> = {};
  for (const key of allowed) {
    if (record[key] === undefined) continue;
    if (typeof record[key] !== "boolean") {
      return null;
    }
    change[key] = record[key] as boolean;
  }
  return change;
}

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
   * Hotspot failover (fleet/hotspot.ts): its state for the phone, and the
   * way to set it up, switch now, or switch back. Absent: phones hide it.
   */
  /** Detailed usage over a range (fleet/usage-stats.ts). Absent: phones hide Usage › Details. */
  stats?: (range: StatsRange, agent?: StatsAgent) => Promise<UsageStatsView>;
  /** Live controls (fleet/mac-controls.ts): their state for the phone, and one change at a time. Absent: phones hide the page. */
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
    /** Temperatures and fans while a session runs (fleet/heat.ts); null otherwise. */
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

/** A command older than this is refused even if nothing else is wrong. */
const RESULT_WRITE_ATTEMPTS = 3;
const RESULT_WRITE_RETRY_MS = 400;

export const MAX_COMMAND_LIFETIME_MS = NONCE_WINDOW_MS;
/** How long a phone counts as "open" after its last presence ping. */
const PRESENCE_WINDOW_MS = 60_000;
/**
 * The Mac answers a phone's presence with `state/alive`, at most this often,
 * so the phone can tell a quiet Mac from one that is asleep or off: the view
 * itself is only rewritten when something changes.
 */
const ALIVE_MIN_GAP_MS = 10_000;
const ACTIVE_POLL_MS = 2_000;
const IDLE_POLL_MS = 15_000;
const ACTIVE_PUBLISH_MS = 3_000;
const IDLE_PUBLISH_MS = 60_000;
/** A change publishes after this long, so a burst of snapshots becomes one write. */
const CHANGE_PUBLISH_DELAY_MS = 300;
/** Even change-driven publishes keep this gap, to bound Firestore writes. */
const CHANGE_PUBLISH_MIN_GAP_MS = 1_500;
/**
 * A working chat's newest steps ride in the whole view, so each one used to re-seal and rewrite it (about one write per
 * 3 s per working chat while a phone looks). A step-only change now waits this long and coalesces into one trailing
 * write; the chat the phone has open gets every step through its own live/turn document, and a state change (working to
 * done, a question) still publishes on the 300 ms path.
 */
const STEP_PUBLISH_MS = 10_000;
/** Waits before retrying a failed change publish; after these the 60 s pass is the retry. */
const PUBLISH_RETRY_MS = [5_000, 15_000];
/** With a streaming store a pass runs on every change; this is only the safety net. */
const STREAM_FALLBACK_MS = 60_000;
/** The same safety net while the store says its stream is up and subscribed: a drop wakes a pass at once. */
const HEALTHY_STREAM_FALLBACK_MS = 5 * 60_000;
/** A burst of changes (a command, then its deletion) becomes one pass. */
const WATCH_DEBOUNCE_MS = 50;
/**
 * Results are read by the phone within seconds; older ones are swept. Without
 * this they piled up forever, and every phone that connected a stream to
 * `results` downloaded all of them (an image result is up to 700 KB).
 */
export const RESULT_RETENTION_MS = 15 * 60_000;
const RESULT_SWEEP_EVERY_MS = 5 * 60_000;

/** One start per device in this window: a stolen phone cannot fan out agents. */
export const START_MIN_GAP_MS = 15_000;
const ACTIVITY_LIMIT = 50;
/** A phone-chosen message id: what Conductor accepts, in the one spelling the phone sends. */
export const MESSAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** How often the linked owner's photo is looked up again. */
const AVATAR_REFRESH_MS = 10 * 60_000;

/** What a kind's handler is given once the gate has passed a message. */
interface PhoneCall {
  config: RemoteConfig;
  device: PairedDevice;
  id: string;
  kind: string;
  command: Record<string, unknown>;
  now: number;
}
type PhoneHandler = (call: PhoneCall) => Promise<PhoneVerdict> | PhoneVerdict;

export class RemoteBridge {
  readonly deps: RemoteBridgeDependencies;
  readonly now: () => number;
  config: RemoteConfig | null;
  private readonly pending = new Map<string, PendingPairing>();
  private readonly nonces: NonceLedger;
  /**
   * Core phone kinds by name (`CORE_COMMAND_KINDS` minus "reply"; `command-kinds.test.ts` reads this list). A plain
   * reply stays in `handleCommand`: it has no kind, and its guards share locals with the rest of that method (04.11).
   */
  private readonly handlers: ReadonlyMap<string, PhoneHandler> = new Map<string, PhoneHandler>([
    ["start", (c) => handleStart.call(this, c.device, c.id, c.command as unknown as StartCommand, c.now)],
    ["native", (c) => handleNative.call(this, c.device, c.id, c.command as unknown as Record<string, unknown>, c.now)],
    ["hotspot", (c) => handleHotspot.call(this, c.device, c.id, c.command as unknown as Record<string, unknown>)],
    ["awake", (c) => handleAwake.call(this, c.device, c.id, c.command as unknown as AwakeCommand)],
    ["stats", (c) => handleStats.call(this, c.device, c.id, c.command as unknown as StatsCommand)],
    ["controls", (c) => handleControls.call(this, c.device, c.id, c.command as unknown as ControlsCommand)],
    ["notify", (c) => handleNotify.call(this, c.device, c.id, c.command as unknown as Record<string, unknown>)],
    [
      "sendDefault",
      (c) => handleSendDefault.call(this, c.device, c.id, c.command as unknown as Record<string, unknown>),
    ],
    [
      "claudeAccount",
      (c) => handleClaudeAccount.call(this, c.device, c.id, c.command as unknown as Record<string, unknown>),
    ],
    [
      "telegram",
      (c) =>
        handleChannelSetup.call(
          this,
          c.device,
          c.id,
          c.kind as "telegram" | "cliq",
          c.command as unknown as Record<string, unknown>,
        ),
    ],
    [
      "cliq",
      (c) =>
        handleChannelSetup.call(
          this,
          c.device,
          c.id,
          c.kind as "telegram" | "cliq",
          c.command as unknown as Record<string, unknown>,
        ),
    ],
    ["presets", (c) => handlePresets.call(this, c.device, c.id, c.command as unknown as Record<string, unknown>)],
    ["voice", (c) => handleVoice.call(this, c.device, c.id, c.command as unknown as Record<string, unknown>)],
    [
      "voiceSample",
      (c) => handleVoiceSample.call(this, c.config, c.device, c.id, c.command as unknown as Record<string, unknown>),
    ],
    [
      "accountLink",
      (c) => handleAccountLink.call(this, c.config, c.device, c.id, c.command as unknown as Record<string, unknown>),
    ],
    [
      "accountUnlink",
      (c) => handleAccountUnlink.call(this, c.config, c.device, c.id, c.command as unknown as Record<string, unknown>),
    ],
    [
      "telegramAvatar",
      (c) => handleTelegramAvatar.call(this, c.device, c.id, c.command as unknown as Record<string, unknown>),
    ],
    ["lidActions", (c) => handleLidActions.call(this, c.device, c.id, c.command as unknown as LidActionsCommand)],
    ["usage", (c) => handleUsage.call(this, c.device, c.id, c.command as unknown as UsageCommand)],
    [
      "history",
      (c) => handleHistory.call(this, c.config, c.device, c.id, c.command as unknown as HistoryCommand, c.now),
    ],
    ["subagent", (c) => handleSubagent.call(this, c.device, c.id, c.command as unknown as SubagentCommand)],
    ["queue", (c) => handleQueue.call(this, c.device, c.id, c.command as unknown as QueueCommand)],
    ["image", (c) => handleImage.call(this, c.device, c.id, c.command as unknown as ImageCommand)],
    ["diff", (c) => handleDiff.call(this, c.device, c.id, c.command as unknown as DiffCommand)],
    ["work", (c) => handleWork.call(this, c.device, c.id, c.command as unknown as WorkCommand)],
    ["stop", (c) => handleStop.call(this, c.device, c.id, c.command as unknown as StopCommand)],
    ["attach", (c) => handleAttach.call(this, c.device, c.id, c.command as unknown as AttachCommand)],
    ["workspace", (c) => handleWorkspace.call(this, c.device, c.id, c.command as unknown as WorkspaceCommand)],
    ["setup", (c) => handleSetup.call(this, c.device, c.id, c.command as unknown as SetupCommand)],
    ["rename", (c) => handleRename.call(this, c.device, c.id, c.command as unknown as RenameCommand)],
    ["close", (c) => handleClose.call(this, c.device, c.id, c.command as unknown as CloseCommand)],
    ["archive", (c) => handleArchive.call(this, c.device, c.id, c.command as unknown as ArchiveCommand)],
    ["pond", (c) => handlePond.call(this, c.device, c.id, c.command as unknown as Record<string, unknown>)],
    ["media", (c) => handleMedia.call(this, c.config, c.device, c.id, c.command as unknown as MediaCommand)],
    ["answer", (c) => handleAnswer.call(this, c.device, c.id, c.command as unknown as AnswerCommand, c.now)],
  ]);
  readonly lastStartAt = new Map<string, number>();
  /** The host's ponds, refreshed in the pass (the view is built synchronously); null = unknown, so the fields are absent. */
  private nativeIconsCache: { at: number; value: Record<string, string> | null } = { at: 0, value: null };
  private readonly mainRepos = new MainRepoFinder();
  pondsCache: { at: number; value: PhonePond[] | null } = { at: 0, value: null };
  /** The sidebar's pond order and the open pond's page, read with the ponds; null = unknown (field absent). */
  private pondOrderCache: PhonePondOrder | null = null;
  private pondDetailCache: { at: number; id: string; value: PhonePondDetail | null } | null = null;
  /** The pond the phone's last presence said is open (its page), or null. */
  private presencePond: string | null = null;

  private readonly activity: RemoteActivity[] = [];
  private readonly reader: PhoneSessionReader;
  readonly answerLimit = new AnswerRateLimit();
  /** Media in the channel now, by phone copy, so watching again reuses the upload. */
  /** Chats whose earlier-messages page is being read now: one at a time each. */
  readonly historyBusy = new Set<string>();
  /** The cloud copy of recent history (history-cloud.ts); made when the setting is on, on Squeak's hosted relay. */
  private historyCloud: { sync: HistoryCloudSync; channel: string; token: string } | null = null;
  private historyCloudAt = 0;
  private historyCloudBusy = false;
  readonly mediaUploads = new Map<string, { media: Record<string, unknown>; expiresAt: number }>();
  /** Devices with an upload under way: one at a time each. */
  readonly mediaBusy = new Set<string>();
  /** The keys of the last phone view that came from add-ons, for the publish hash. */
  private addonViewKeys: string[] = [];
  /** Voice samples: devices making one now, and when each last asked. */
  readonly sampleBusy = new Set<string>();
  readonly sampleAt = new Map<string, number>();
  /** The first pass deletes every chunk an earlier run left; later ones only expired ones. */
  private mediaSwept = false;
  private phoneSeenAt = 0;
  /** The phone's own stamp on the last presence read, so a new ping is told apart from a re-read. */
  private lastPresenceStamp: number | null = null;
  private resultsSweptAt = 0;
  /** The last presence answered with `state/alive`, by the phone's own stamp, and when. */
  private answeredPresence = 0;
  private aliveWrittenAt = 0;
  /** When own-account devices were last added without a code (`AUTO_ADD_PER_MINUTE`). */
  private autoAddTimes: number[] = [];
  private lastPublishedAt = 0;
  private lastPublished = "";
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private publishing = false;
  private stopped = false;
  private unsubscribe: (() => void) | null = null;
  private watching: { channelId: string; stops: Array<() => void> } | null = null;
  /** A change arrived during a pass; run another as soon as it ends. */
  private dirty = false;
  /** The session the phone's last presence said it is watching in verbose mode. */
  presenceWatching: string | null = null;
  /** The pond whose thread list is published for the phone (`pond-threads.ts`), with what was last written. */
  private pondThreadsOut: { pond: string; last: string } | null = null;
  /** The keys in that list: chats a phone may open from it though they are not active or Recent. */
  private pondThreadKeys = new Set<string>();
  /** The member's thread the phone has open (`flock` in its presence), and the rows reduced from the pond's events. */
  private presenceFlock: string | null = null;
  /** The pond whose Room the phone has open (`room` in its presence), and what was last written for it. */
  private presenceRoom: string | null = null;
  roomOut: { pond: string; readAt: number; last: string } | null = null;
  flockOut: { pond: string; thread: string; reduced: FlockReduction; readAt: number; last: string } | null = null;
  /** Host-listed chats the fleet snapshot lacks (older than its newest 100), so they can be opened from the pond page. */
  private pondHostSessions = new Map<string, FleetSession>();
  /** How many recent chats the phone asked for ("Show more"); a view preference, not a command. */
  private recentWanted = PHONE_RECENT_LIMIT;
  readonly attachments = new PhoneAttachments();
  readonly attachTimes = new Map<string, number[]>();
  private readonly live: LiveTurnPublisher | null;
  readonly subagentFeed: SubagentFeedPublisher | null;
  private lastSignature: string | null = null;
  private lastStepsSignature: string | null = null;
  private lastRecentSignature: string | null = null;
  /** Change publishes that failed in a row; drives the retry backoff. */
  private publishFailures = 0;
  /** What the phone in front of this Mac said it can read (its presence `caps`). */
  phoneCaps: string[] = [];
  /** The counter every published document carries as `seq`, so a phone keeps only the newest. */
  private seq = 0;
  private lastRecentPublished = "";
  /** A history document may exist, so clearing the live turn deletes it too. */
  private historyWritten = false;
  private changeTimer: NodeJS.Timeout | null = null;
  private avatarTimer: NodeJS.Timeout | null = null;
  private changeDueAt = 0;

  constructor(deps: RemoteBridgeDependencies) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.config = readConfig(deps.configPath);
    this.nonces = new NonceLedger(path.dirname(deps.configPath), this.now);
    this.reader = new PhoneSessionReader(deps);
    // Verbose needs the Realtime Database: a write a second is what it is
    // cheap at, and Firestore's rules have no `live` collection.
    const liveActivity = deps.store.watch ? deps.liveActivity : null;
    this.live = liveActivity
      ? new LiveTurnPublisher({
          read: (key) => {
            const found = this.watchableSession(key);
            if (!found) {
              return null;
            }
            const { session, active } = found;
            const handle = this.handleOf(session);
            return {
              // A recent chat is not running: its history and queue are what the phone opened it for.
              activity: active ? liveActivity(session, LIVE_STEPS, LIVE_STEP_CHARS) : null,
              working: active && session.state === "working",
              state: session.state,
              turnId: handle ? this.deps.replier.lastTurnId(handle) : null,
            };
          },
          split: () => this.format().split,
          seq: () => this.nextSeq(),
          writeHistory: async (handle, history) => {
            const config = this.config;
            if (config) {
              this.historyWritten = true;
              await this.deps.store.set(this.channel(config, "live", liveHistoryHandle(handle)), {
                box: this.sealForPhone(config, history),
                at: this.now(),
              });
            }
          },
          history:
            deps.replier.transcript || deps.native?.history
              ? (key) => {
                  const found = this.watchableSession(key)?.session;
                  const reader = found ? this.historyReader(found) : null;
                  const read = reader ? reader(40) : null;
                  return read ? condenseHistory(read.messages) : null;
                }
              : null,
          queue:
            deps.replier.queue || deps.native?.queue
              ? async (key) => {
                  const found = this.watchableSession(key)?.session;
                  const reader = found ? this.queueReader(found) : null;
                  return reader ? ((await reader()) ?? null) : null;
                }
              : null,
          write: async (handle, turn) => {
            const config = this.config;
            if (config) {
              await this.deps.store.set(this.channel(config, "live", handle), {
                box: this.sealForPhone(config, turn),
                at: this.now(),
              });
            }
          },
          clear: async (handle) => {
            const config = this.config;
            if (config) {
              await this.deps.store.delete(this.channel(config, "live", handle));
              if (this.historyWritten) {
                await this.deps.store.delete(this.channel(config, "live", liveHistoryHandle(handle)));
              }
            }
          },
        })
      : null;
    const subagentActivity = deps.store.watch ? deps.subagentActivity : null;
    this.subagentFeed = subagentActivity
      ? new SubagentFeedPublisher({
          read: (key, taskId) => {
            const found = this.watchableSession(key);
            return found?.active ? subagentActivity(found.session, taskId, LIVE_STEPS, LIVE_STEP_CHARS) : null;
          },
          seq: () => this.nextSeq(),
          write: async (doc, feed) => {
            const config = this.config;
            if (config) {
              await this.deps.store.set(this.channel(config, "live", doc), {
                box: this.sealForPhone(config, feed),
                at: this.now(),
              });
            }
          },
          clear: async (doc) => {
            const config = this.config;
            if (config) {
              await this.deps.store.delete(this.channel(config, "live", doc));
            }
          },
        })
      : null;
    // A reply or queue change reaches the phone's live doc at once, not at the next one-second tick.
    deps.replier.setOnQueueChange?.(() => this.live?.nudge());
  }

  start(): void {
    this.stopped = false;
    this.schedule(0);
    this.startAvatarRefresh();
    this.ensureWatches();
    this.unsubscribe?.();
    this.unsubscribe =
      this.deps.onSnapshot?.((snapshot) => {
        const signature = snapshotSignature(snapshot);
        const recentSignature = this.recentSignature(snapshot);
        const recentChanged = this.lastRecentSignature !== null && recentSignature !== this.lastRecentSignature;
        this.lastRecentSignature = recentSignature;
        const changed = (this.lastSignature !== null && signature !== this.lastSignature) || recentChanged;
        this.lastSignature = signature;
        // A working chat's newest steps are on the phone's Home row too. They
        // change constantly, so while a phone looks they publish on the
        // active cadence rather than waiting for its next presence ping.
        const steps = stepsSignature(snapshot);
        const stepped = this.lastStepsSignature !== null && steps !== this.lastStepsSignature;
        this.lastStepsSignature = steps;
        if (changed) {
          this.nudgePublish(CHANGE_PUBLISH_DELAY_MS);
        } else if (stepped && this.phoneOpen()) {
          this.nudgePublish(Math.max(STEP_PUBLISH_MS, ACTIVE_PUBLISH_MS));
        }
      }) ?? null;
  }

  /** Publish soon because what the phone shows just changed. */
  /** Something the phone shows changed outside the fleet (the awake session): publish it soon. */
  changed(): void {
    this.nudgePublish(0);
  }

  nudgePublish(delayMs: number): void {
    if (this.stopped || !this.config?.devices.some((device) => !device.revokedAt)) {
      return;
    }
    const due = this.now() + delayMs;
    // One pending publish; a sooner reason (a state change behind a step) moves it up.
    if (this.changeTimer) {
      if (due >= this.changeDueAt) {
        return;
      }
      clearTimeout(this.changeTimer);
    }
    this.changeDueAt = due;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      void this.publishForChange();
    }, delayMs);
    this.changeTimer.unref?.();
  }

  private async publishForChange(): Promise<void> {
    const config = this.config;
    if (this.stopped || !config || !config.devices.some((device) => !device.revokedAt)) {
      return;
    }
    const wait = this.lastPublishedAt + CHANGE_PUBLISH_MIN_GAP_MS - this.now();
    if (wait > 0 || this.publishing) {
      this.nudgePublish(Math.max(wait, CHANGE_PUBLISH_DELAY_MS));
      return;
    }
    try {
      await this.publish(config, true);
      if (this.publishFailures > 0) {
        logger.info("remote change publish recovered", { after: this.publishFailures });
        this.publishFailures = 0;
      }
    } catch (error) {
      this.publishFailures += 1;
      logger.warn("remote change publish failed", { error: error instanceof Error ? error.message : String(error) });
      // Retry soon rather than leaving the phone stale until the 60 s pass: 5 s, 15 s, then that pass.
      const retry = PUBLISH_RETRY_MS[this.publishFailures - 1];
      if (retry !== undefined) {
        this.nudgePublish(retry);
      }
    }
  }

  /** What the phone's Recent list shows, cheaply: a change here publishes promptly like an active one. */
  private recentSignature(snapshot: FleetSnapshot): string {
    const { recent } = recentSessions(snapshot, this.phoneOpen() ? this.recentWanted : PHONE_RECENT_LIMIT, this.now());
    return JSON.stringify(
      recent.map((session) => [
        session.key,
        session.lastActivityAt,
        session.state,
        session.title,
        session.closed ?? null,
        session.detail,
      ]),
    );
  }

  stop(): void {
    this.stopped = true;
    this.nonces.flush();
    if (this.avatarTimer) clearInterval(this.avatarTimer);
    this.avatarTimer = null;
    this.live?.stop();
    this.subagentFeed?.stop();
    this.dropPondThreads(this.config);
    this.dropFlockThread(this.config);
    this.dropPondRoom(this.config);
    this.stopWatches();
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.changeTimer) {
      clearTimeout(this.changeTimer);
      this.changeTimer = null;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * What the direct path needs to serve this channel: its id and key, only
   * while a paired phone exists. Null otherwise, and the local server then
   * serves and advertises nothing.
   */
  localAccess(): { channelId: string; key: string } | null {
    const config = this.config;
    return config && config.devices.some((device) => !device.revokedAt)
      ? { channelId: config.channelId, key: config.key }
      : null;
  }

  /** Whether any phone could act on a link to one of its sessions right now. */
  hasPairedPhone(): boolean {
    return Boolean(this.config?.devices.some((device) => !device.revokedAt));
  }

  /* ---------- what the Mac app shows and does ---------- */

  status(): unknown {
    const config = this.config;
    return {
      configured: Boolean(config),
      projectId: this.deps.projectId,
      phoneOpen: this.phoneOpen(),
      devices: (config?.devices ?? []).map(({ id, name, pairedAt, revokedAt, via, addedAutomatically }) => ({
        id,
        name,
        pairedAt,
        revokedAt,
        ...(via ? { via } : {}),
        ...(addedAutomatically ? { addedAutomatically: true } : {}),
      })),
      pending: [...this.pending.values()].map(({ id, name, code, requestedAt, via, email }) => ({
        id,
        name,
        code,
        requestedAt,
        ...(via ? { via, email } : {}),
      })),
      ...(config?.account ? { account: { email: config.account.email } } : {}),
      activity: this.activity.slice(-20).reverse(),
    };
  }

  /** What a QR code carries, and what a web account's approved device gets sealed to its own key. */
  private pairingPayload(config: RemoteConfig): Record<string, unknown> {
    return {
      v: 1,
      // No Firebase on a Catalyst Mac: `p` (and `r`) are then absent.
      ...(this.deps.location?.()?.provider === "catalyst" ? {} : { p: config.projectId }),
      c: config.channelId,
      k: config.key,
      n: this.macName(),
      ...this.locationFields(),
    };
  }

  /**
   * The pairing code's store fields: Firebase `r` = database URL (unchanged); Catalyst `cu` = relay base URL and
   * `ck` = relay key (the code's `c` is already the channel id).
   */
  private locationFields(): Record<string, string> {
    const location = this.deps.location?.() ?? null;
    if (location?.provider === "catalyst") return { cu: location.relayUrl, ck: location.relayKey };
    if (location?.provider === "firebase") return { r: location.databaseUrl };
    return this.deps.databaseUrl ? { r: this.deps.databaseUrl } : {};
  }

  /**
   * Tells the paired phones where the channel moves to (docs/cloud-layer.md, "Moving"): one sealed `state/move`
   * document on the store they are on now. Throws if it cannot be written, so nothing moves without it.
   */
  async announceMove(target: CloudLocation): Promise<void> {
    const config = this.config;
    if (!config) return;
    await this.deps.store.set(movePath(config.channelId), sealPhoneMove(config.key, target, this.now()));
  }

  async approve(deviceId: string): Promise<boolean> {
    const request = this.pending.get(deviceId);
    const config = this.config;
    if (!request || !config) {
      return false;
    }
    config.devices = config.devices.filter((device) => device.id !== deviceId);
    config.devices.push({
      id: request.id,
      name: request.name,
      publicKey: request.publicKey,
      pairedAt: new Date(this.now()).toISOString(),
      ...(request.via ? { via: request.via } : {}),
    });
    this.save();
    this.pending.delete(deviceId);
    this.deps.onDevicesChanged?.();
    if (request.via === "account") {
      await this.answerDeviceRequest(config, request, true);
    }
    this.log(request.name, "sent", "paired");
    return true;
  }

  /**
   * A device of the account this Mac is linked to is added without the code (the owner's choice, unless "Ask before
   * adding my own devices"): the exact approve path, then told at once (activity, Telegram/Cliq) so it can be revoked.
   */
  private async autoAddOwnDevice(config: RemoteConfig, request: PendingPairing): Promise<void> {
    // A second wall behind the relay's per-account limit: a stolen token cannot add more than a few keys a minute. A
    // request over the cap stays on the relay (it expires in 10 min) and is looked at again on a later pass.
    const now = this.now();
    this.autoAddTimes = this.autoAddTimes.filter((at) => now - at < 60_000 && at <= now);
    if (this.autoAddTimes.length >= AUTO_ADD_PER_MINUTE) return;
    this.autoAddTimes.push(now);
    this.pending.set(request.id, request);
    await this.approve(request.id);
    const device = config.devices.find((d) => d.id === request.id);
    if (device) device.addedAutomatically = true;
    this.save();
    const email = request.email ?? config.account?.email ?? "";
    this.log(request.name, "sent", `added without a code (signed in as ${email})`);
    const text = `New device added: ${request.name} (signed in as ${email}). Not you? Revoke it in Squeak › Settings › Channels.`;
    try {
      this.deps.onOwnDeviceAdded?.({ name: request.name, email, text });
    } catch {
      // A failed card never undoes the pairing.
    }
  }

  async reject(deviceId: string): Promise<boolean> {
    const request = this.pending.get(deviceId);
    if (!request || !this.pending.delete(deviceId)) {
      return false;
    }
    if (request.via === "account" && this.config) {
      await this.answerDeviceRequest(this.config, request, false);
    }
    return true;
  }

  revoke(deviceId: string): boolean {
    const device = this.config?.devices.find((candidate) => candidate.id === deviceId);
    if (!device) {
      return false;
    }
    device.revokedAt = new Date(this.now()).toISOString();
    this.save();
    this.log(device.name, "rejected", "revoked on this Mac");
    this.deps.onDevicesChanged?.();
    return true;
  }

  /**
   * Forget every phone and start a new channel. The old QR code, and any
   * copy of the old key, can no longer read anything new.
   */
  reset(): void {
    // Before the config goes, so the live document can still be deleted.
    this.live?.stop();
    this.subagentFeed?.stop();
    this.dropPondThreads(this.config);
    this.dropFlockThread(this.config);
    this.dropPondRoom(this.config);
    void this.purgeHistoryCloud();
    // The old channel id must not stay linked on the relay.
    if (this.config?.account)
      void this.accountRelay()
        ?.unlink(this.config.channelId)
        .catch(() => undefined);
    this.removeAvatar();
    this.config = null;
    this.pending.clear();
    this.stopWatches();
    try {
      fs.rmSync(this.deps.configPath, { force: true });
    } catch {
      // Nothing to remove.
    }
    this.deps.onDevicesChanged?.();
  }

  /* ---------- the loop ---------- */

  private schedule(delayMs: number): void {
    if (this.stopped) {
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => void this.tick(), delayMs);
  }

  /** One pass: presence, pairing, commands, snapshot. Never throws. */
  async tick(): Promise<void> {
    if (this.busy) {
      this.dirty = true;
      return;
    }
    this.busy = true;
    this.dirty = false;
    try {
      const config = this.config;
      this.ensureWatches();
      if (config) {
        await this.readPresence(config);
        this.updateLive();
        await this.updatePondThreads(config).catch((error: unknown) =>
          logger.debug("pond threads failed", { error: error instanceof Error ? error.message : String(error) }),
        );
        await this.updateFlockThread(config).catch((error: unknown) =>
          logger.debug("flock thread failed", { error: error instanceof Error ? error.message : String(error) }),
        );
        await this.updatePondRoom(config).catch((error: unknown) =>
          logger.debug("pond room failed", { error: error instanceof Error ? error.message : String(error) }),
        );
        // Its own task: a first upload takes seconds and must never hold up a pass (it never throws).
        void this.syncHistoryCloud(config);
        await this.readDeviceRequests(config).catch((error: unknown) =>
          logger.debug("remote device requests read failed", {
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        if (config.devices.some((device) => !device.revokedAt)) {
          await this.readCommands(config);
          await this.publish(config);
          await this.sweepResults(config);
        }
        await this.refreshPonds();
        await this.refreshNativeIcons();
        await this.refreshPondDetail();
        await this.sweepMedia(!this.mediaSwept);
        this.mediaSwept = true;
      }
    } catch (error) {
      logger.warn("remote channel pass failed", { error: error instanceof Error ? error.message : String(error) });
    } finally {
      this.busy = false;
      if (this.dirty) {
        this.dirty = false;
        this.schedule(0);
      } else if (this.watching) {
        this.schedule(this.deps.store.streamHealthy?.() ? HEALTHY_STREAM_FALLBACK_MS : STREAM_FALLBACK_MS);
      } else {
        const active = this.phoneOpen();
        this.schedule(active ? ACTIVE_POLL_MS : IDLE_POLL_MS);
      }
    }
  }

  /**
   * Verbose: publish the turn of the session the phone is watching, only
   * while it is open, a phone is paired, the owner has not switched verbose
   * off, and that session is one the phone can see: active, or in its Recent
   * list (an older chat opened from there gets its history and queue, never
   * steps). Anything else stops it, which deletes the document.
   */
  private updateLive(): void {
    const key = this.presenceWatching;
    const allowed =
      this.deps.verbose !== false &&
      key !== null &&
      this.phoneOpen() &&
      this.hasPairedPhone() &&
      this.watchableSession(key) !== null;
    this.live?.watch(allowed ? key : null);
    // The subagent feed lives only as long as the chat it was asked from stays open and watchable.
    const sub = this.subagentFeed?.current();
    if (sub && (!allowed || sub.key !== key)) {
      this.subagentFeed?.watch(null);
    }
  }

  /**
   * The session the phone may watch in verbose mode: any active one, or a
   * Conductor chat in the phone's Recent list. Never an arbitrary key.
   */
  watchableSession(key: string): { session: FleetSession; active: boolean } | null {
    const snapshot = this.deps.snapshot();
    const active = snapshot.active.find((session) => session.key === key);
    if (active) {
      return { session: active, active: true };
    }
    const { recent } = recentSessions(snapshot, this.phoneOpen() ? this.recentWanted : PHONE_RECENT_LIMIT, this.now());
    const session = recent.find((candidate) => candidate.key === key);
    if (session && this.handleOf(session)) return { session, active: false };
    // An older thread listed on the pond page the phone has open: opened like a Recent chat (history and queue).
    if (this.pondThreadKeys.has(key)) {
      const listed = snapshot.sessions.find((candidate) => candidate.key === key) ?? this.pondHostSessions.get(key);
      if (listed && this.handleOf(listed)) return { session: listed, active: false };
    }
    return null;
  }

  /**
   * A pond's whole thread list, only while a phone that reads it has that pond open and this Mac knows the pond:
   * written when it changes, deleted the moment the phone leaves, closes, or the Mac stops.
   */
  private async updatePondThreads(config: RemoteConfig): Promise<void> {
    const pondId = this.presencePond;
    const pond = pondId ? this.pondsCache.value?.find((candidate) => candidate.id === pondId) : undefined;
    const allowed =
      Boolean(this.deps.store.watch) &&
      pond !== undefined &&
      this.phoneCaps.includes(PHONE_POND_THREADS_CAP) &&
      this.phoneOpen() &&
      this.hasPairedPhone();
    const out = this.pondThreadsOut;
    if (!allowed || !pond) {
      // The document goes at once; the keys stay while the phone is open, since opening a thread from the page
      // leaves the pond page (an older thread opens through history, which needs its key to be known).
      if (!this.phoneOpen()) {
        this.pondThreadKeys = new Set();
        this.pondHostSessions = new Map();
      }
      if (out) {
        this.pondThreadsOut = null;
        await this.deps.store.delete(this.channel(config, "live", pondThreadsDoc(out.pond)));
      }
      return;
    }
    if (out && out.pond !== pond.id) {
      await this.deps.store.delete(this.channel(config, "live", pondThreadsDoc(out.pond)));
    }
    // The host's own list of the project's chats (bounded like every host read); a down host adds nothing.
    const hostThreads = pond.projectId
      ? ((await Promise.race([
          this.deps.native?.projectThreads?.(pond.projectId).catch(() => null) ?? Promise.resolve(null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000).unref()),
        ])) ?? [])
      : [];
    const doc = buildPondThreads(
      pond,
      this.deps.snapshot().sessions,
      (session) => this.pondOf(session)?.id === pond.id,
      (session) => chatTitle(session) ?? sessionLabel(session),
      (session) => isUnclaimedHeadless(session),
      hostThreads,
      flag("ducksOwnBranch"),
    );
    const known = new Set(this.deps.snapshot().sessions.map((candidate) => candidate.key));
    this.pondHostSessions = new Map(
      hostThreads
        .filter((thread) => !known.has(thread.key))
        .map((thread) => [thread.key, hostThreadSession(thread, pond)] as const),
    );
    this.pondThreadKeys = new Set(doc.streams.flatMap((stream) => stream.threads.map((thread) => thread.key)));
    // Other members' threads and this person's switches, from the pond itself (Flotilla), bounded like every host read.
    const flock = await Promise.race([
      this.deps.native?.pondFlock?.(pond.pondId ?? pond.id).catch(() => null) ?? Promise.resolve(null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000).unref()),
    ]);
    if (flock) {
      if (flock.threads.length) doc.flock = flock.threads;
      doc.access = { canMessage: flock.canMessage, ...(flock.reason ? { reason: flock.reason } : {}) };
    }
    const body = JSON.stringify(doc);
    if (out?.pond === pond.id && out.last === body) return;
    this.pondThreadsOut = { pond: pond.id, last: body };
    await this.deps.store.set(this.channel(config, "live", pondThreadsDoc(pond.id)), {
      box: this.sealForPhone(config, { ...doc, seq: this.nextSeq() }),
      at: this.now(),
    });
  }

  /** The Room is read from the host at most this often while a phone has it open. */
  private static readonly ROOM_READ_MS = 2_000;

  /**
   * The Room of the pond a phone has open (`pond-room.ts`): read from the host (an Owner's own) or from what the
   * Owner's Mac published (a Member's), reduced to the rows the phone draws, written sealed into `live` when it
   * changes and deleted the moment the phone leaves. Posting and Tasks are signed `pond` commands; nothing here writes.
   */
  private async updatePondRoom(config: RemoteConfig): Promise<void> {
    const pond = this.presenceRoom
      ? this.pondsCache.value?.find((candidate) => candidate.id === this.presenceRoom)
      : undefined;
    const native = this.deps.native;
    const allowed =
      Boolean(this.deps.store.watch) &&
      pond !== undefined &&
      Boolean(native?.roomPage) &&
      this.phoneCaps.includes(PHONE_POND_ROOM_CAP) &&
      this.phoneOpen() &&
      this.hasPairedPhone();
    const out = this.roomOut;
    if (!allowed || !pond || !native?.roomPage) {
      if (out) {
        this.roomOut = null;
        await this.deps.store.delete(this.channel(config, "live", pondRoomDoc(out.pond)));
      }
      return;
    }
    if (out && out.pond !== pond.id) {
      await this.deps.store.delete(this.channel(config, "live", pondRoomDoc(out.pond)));
    }
    const current = out && out.pond === pond.id ? out : null;
    if (current && this.now() - current.readAt < RemoteBridge.ROOM_READ_MS) return;
    const read = await Promise.race([
      native.roomPage(pond).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_000).unref()),
    ]);
    if (!read) {
      // The host cannot say: keep what the phone has, and look again later.
      if (current) this.roomOut = { ...current, readAt: this.now() };
      return;
    }
    const doc = buildPondRoom(pond.id, read);
    const body = JSON.stringify(doc);
    this.roomOut = { pond: pond.id, readAt: this.now(), last: body };
    if (current && current.last === body) return;
    await this.deps.store.set(this.channel(config, "live", pondRoomDoc(pond.id)), {
      box: this.sealForPhone(config, { ...doc, seq: this.nextSeq() }),
      at: this.now(),
    });
  }

  /** Delete a published Room (stop, reset); best effort. */
  private dropPondRoom(config: RemoteConfig | null): void {
    const out = this.roomOut;
    this.roomOut = null;
    if (out && config)
      void this.deps.store.delete(this.channel(config, "live", pondRoomDoc(out.pond))).catch(() => undefined);
  }

  /** Events of an open member thread are read at most this often. */
  private static readonly FLOCK_READ_MS = 2_000;

  /**
   * A pond member's thread the phone has open: its events read through the pond (never from the starter's files),
   * reduced to rows and written sealed into `live` when they change, deleted the moment the phone leaves, closes or
   * loses `see`. Messaging is a separate signed `pond` command; nothing here can write to the thread.
   */
  private async updateFlockThread(config: RemoteConfig): Promise<void> {
    const pondId = this.presencePond;
    const pond = pondId ? this.pondsCache.value?.find((candidate) => candidate.id === pondId) : undefined;
    const thread = this.presenceFlock;
    const native = this.deps.native;
    const allowed =
      Boolean(this.deps.store.watch) &&
      pond !== undefined &&
      thread !== null &&
      Boolean(native?.flockThread && native.flockEvents) &&
      this.phoneCaps.includes(PHONE_FLOCK_THREAD_CAP) &&
      this.phoneOpen() &&
      this.hasPairedPhone();
    const out = this.flockOut;
    if (!allowed || !pond || !thread || !native?.flockThread || !native.flockEvents) {
      if (out) {
        this.flockOut = null;
        await this.deps.store.delete(this.channel(config, "live", flockThreadDoc(out.thread)));
      }
      return;
    }
    const hostId = pond.pondId ?? pond.id;
    if (out && out.thread !== thread) {
      await this.deps.store.delete(this.channel(config, "live", flockThreadDoc(out.thread)));
    }
    const current = out && out.thread === thread && out.pond === pond.id ? out : null;
    if (current && this.now() - current.readAt < RemoteBridge.FLOCK_READ_MS) return;
    const bounded = <T>(promise: Promise<T | null>): Promise<T | null> =>
      Promise.race([
        promise.catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_000).unref()),
      ]);
    const found = await bounded(native.flockThread(hostId, thread));
    if (!found) {
      // Not theirs to see (any more): nothing is published, and what was is taken back.
      if (out) {
        this.flockOut = null;
        await this.deps.store.delete(this.channel(config, "live", flockThreadDoc(out.thread)));
      }
      return;
    }
    const before: FlockReduction = current?.reduced ?? { entries: [], state: null, lastSeq: 0 };
    const read = await bounded(native.flockEvents(hostId, thread, before.lastSeq));
    const reduced = read ? reduceFlockEvents(before, read.events) : before;
    const doc = buildFlockThreadDoc(pond.id, found.thread, found.access, reduced);
    const body = JSON.stringify(doc);
    const unchanged = current !== null && current.last === body;
    this.flockOut = { pond: pond.id, thread, reduced, readAt: this.now(), last: body };
    if (unchanged) return;
    await this.deps.store.set(this.channel(config, "live", flockThreadDoc(thread)), {
      box: this.sealForPhone(config, { ...doc, seq: this.nextSeq() }),
      at: this.now(),
    });
  }

  private dropFlockThread(config: RemoteConfig | null): void {
    const out = this.flockOut;
    this.flockOut = null;
    if (out && config)
      void this.deps.store.delete(this.channel(config, "live", flockThreadDoc(out.thread))).catch(() => undefined);
  }

  /** Delete a published pond thread list (stop, reset); best effort. */
  private dropPondThreads(config: RemoteConfig | null): void {
    const out = this.pondThreadsOut;
    this.pondThreadsOut = null;
    this.pondThreadKeys = new Set();
    this.pondHostSessions = new Map();
    if (out && config)
      void this.deps.store.delete(this.channel(config, "live", pondThreadsDoc(out.pond))).catch(() => undefined);
  }

  /* ---------- streaming (Realtime Database) ---------- */

  /** Watch what phones write: presence and commands (and device requests on Catalyst). One stream each. */
  private ensureWatches(): void {
    const watch = this.deps.store.watch?.bind(this.deps.store);
    const config = this.config;
    if (!watch || this.stopped || !config) {
      if (!config) this.stopWatches();
      return;
    }
    if (this.watching?.channelId === config.channelId) {
      return;
    }
    this.stopWatches();
    const onError = (error: Error) => {
      logger.debug("remote watch dropped; reconnecting", { error: error.message });
      // The safety pass may be minutes away while the stream was healthy: run one now, and it re-arms the 60 s net.
      this.wake();
    };
    this.watching = {
      channelId: config.channelId,
      stops: [
        this.channel(config, "state", "presence"),
        this.channel(config, "commands"),
        ...(this.deps.location?.()?.provider === "catalyst" ? [this.channel(config, "devreqs")] : []),
      ].map((path) => watch(path, () => this.wake(), { onError })),
    };
  }

  private stopWatches(): void {
    for (const stop of this.watching?.stops ?? []) {
      stop();
    }
    this.watching = null;
  }

  /** At most every 30 s, and never longer than 3 s: a down host or Ponds off leaves the fields absent. */
  async refreshPonds(): Promise<void> {
    const native = this.deps.native;
    if (!native?.ponds || this.now() - this.pondsCache.at < PONDS_REFRESH_MS) return;
    this.pondsCache.at = this.now();
    try {
      const value = await Promise.race([
        native.ponds(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_000).unref()),
      ]);
      // A host that is down or slow (null) keeps the last good directory, so chats stay in their ponds instead of
      // dropping to Other and regrouping when it answers again.
      this.pondsCache = { at: this.now(), value: value ?? this.pondsCache.value };
    } catch {
      this.pondsCache = { at: this.now(), value: this.pondsCache.value };
    }
    if (!this.phoneCaps.includes(PHONE_PONDS2_CAP)) return;
    const bounded = async <T>(read: Promise<T | null> | undefined): Promise<T | null> => {
      if (!read) return null;
      try {
        return await Promise.race([
          read,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_000).unref()),
        ]);
      } catch {
        return null;
      }
    };
    this.pondOrderCache = await bounded(native.pondOrder?.());
  }

  /** Squeak's own project icons: at most every 60 s, never longer than 3 s; a failure keeps the last good set. */
  private async refreshNativeIcons(): Promise<void> {
    const native = this.deps.native;
    if (!native?.projectIcons || this.now() - this.nativeIconsCache.at < NATIVE_ICONS_REFRESH_MS) {
      return;
    }
    this.nativeIconsCache.at = this.now();
    try {
      const value = await Promise.race([
        native.projectIcons(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_000).unref()),
      ]);
      if (value) this.nativeIconsCache = { at: this.nativeIconsCache.at, value };
    } catch {
      // keep what was there
    }
  }

  /** The open pond's page: read when the phone opens one, then at most every 10 s; absent for an unknown pond. */
  private async refreshPondDetail(force = false): Promise<void> {
    const native = this.deps.native;
    const id = this.presencePond;
    if (!native?.pondDetail || !id || !this.phoneCaps.includes(PHONE_PONDS2_CAP)) {
      this.pondDetailCache = null;
      return;
    }
    const known = this.pondsCache.value?.find((pond) => pond.id === id);
    if (!known) {
      this.pondDetailCache = null;
      return;
    }
    // A project with no pond record yet has no invites, joins or Ripples to read.
    const recordId = known.pondId;
    const cached = this.pondDetailCache;
    if (!force && cached && cached.id === id && this.now() - cached.at < POND_DETAIL_REFRESH_MS) return;
    let value: PhonePondDetail | null;
    try {
      value = recordId
        ? await Promise.race([
            native.pondDetail(recordId),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_000).unref()),
          ])
        : null;
      // The phone knows the pond by its directory id, whatever record the page was read from.
      if (value) value = { ...value, id };
    } catch {
      value = null;
    }
    this.pondDetailCache = { at: this.now(), id, value };
  }

  /** The directory id of a chat's pond, for `/state`: the same placement as the phone view. Null = Other or not known yet. */
  pondIdOf(session: FleetSession): string | null {
    return this.pondOf(session)?.id ?? null;
  }

  /** The pond a chat belongs to (`matchPond`: project id, folder, worktree's main repository; never a name). */
  pondOf(session: FleetSession): PhonePond | null {
    const ponds = this.pondsCache.value;
    if (!ponds) return null;
    return matchPond(ponds, session, this.mainRepos);
  }

  /** A phone wrote something: run a pass now (or right after the one running). */
  private wake(): void {
    if (this.stopped) {
      return;
    }
    if (this.busy) {
      this.dirty = true;
      return;
    }
    this.schedule(WATCH_DEBOUNCE_MS);
  }

  /** Whether a phone is looking now (its presence within the window), so live readings are worth taking. */
  isPhoneOpen(): boolean {
    return this.phoneOpen();
  }

  phoneOpen(): boolean {
    return this.now() - this.phoneSeenAt < PRESENCE_WINDOW_MS;
  }

  /** Whether a phone looked at this Mac in the last `ms`: someone who may want to reach it. */
  phoneSeenWithin(ms: number): boolean {
    return this.phoneSeenAt > 0 && this.now() - this.phoneSeenAt < ms;
  }

  channel(config: RemoteConfig, kind: string, id?: string): string {
    return id ? `channels/${config.channelId}/${kind}/${id}` : `channels/${config.channelId}/${kind}`;
  }

  private async readPresence(config: RemoteConfig): Promise<void> {
    const doc = await this.deps.store.get(this.channel(config, "state", "presence"));
    if (!doc) {
      return;
    }
    try {
      const presence = open<{ at: number; watching?: unknown; recent?: unknown; caps?: unknown }>(config.key, doc.box);
      // Timed by when this Mac saw a new ping, not by the phone's clock: a
      // phone a minute behind would otherwise never count as open. The first
      // read after a start may be an old ping, so that one keeps the phone's
      // stamp (never in the future).
      if (presence.at !== this.lastPresenceStamp) {
        const seen = this.lastPresenceStamp === null ? Math.min(presence.at, this.now()) : this.now();
        this.lastPresenceStamp = presence.at;
        this.phoneSeenAt = Math.max(this.phoneSeenAt, seen);
      }
      const openPond = (presence as { pond?: unknown }).pond;
      this.presencePond =
        typeof openPond === "string" && openPond.length > 0 && openPond.length <= 200 ? openPond : null;
      const openFlock = (presence as { flock?: unknown }).flock;
      this.presenceFlock =
        typeof openFlock === "string" && openFlock.length > 0 && openFlock.length <= 200 ? openFlock : null;
      const openRoom = (presence as { room?: unknown }).room;
      this.presenceRoom =
        typeof openRoom === "string" && openRoom.length > 0 && openRoom.length <= 200 ? openRoom : null;
      this.presenceWatching =
        typeof presence.watching === "string" && presence.watching.length <= 300 ? presence.watching : null;
      const wanted =
        typeof presence.recent === "number" && Number.isFinite(presence.recent)
          ? Math.min(PHONE_RECENT_MAX, Math.max(PHONE_RECENT_LIMIT, Math.trunc(presence.recent)))
          : PHONE_RECENT_LIMIT;
      if (wanted !== this.recentWanted) {
        this.recentWanted = wanted;
        this.nudgePublish(0);
      }
      const caps = Array.isArray(presence.caps)
        ? presence.caps.filter((cap): cap is string => typeof cap === "string" && cap.length <= 20).slice(0, 16)
        : [];
      if (caps.join(",") !== this.phoneCaps.join(",")) {
        // A phone that reads more (or an older one that reads less) is in front now: write everything again in its format.
        this.phoneCaps = caps;
        // The pond fields a phone newly reads are fetched on the next pass, not after the 30 s throttle.
        this.pondsCache.at = 0;
        this.live?.invalidate();
        this.nudgePublish(0);
      }
      await this.answerPresence(config, presence.at);
    } catch {
      // Not ours — ignore it.
    }
  }

  /**
   * Say this Mac is awake, to a phone that is looking: a new presence ping
   * inside the window gets a sealed `{ at }` back. A Mac that wakes to a ping
   * from an hour ago says nothing; the phone's next ping gets the answer.
   */
  private async answerPresence(config: RemoteConfig, phoneAt: number): Promise<void> {
    const now = this.now();
    if (phoneAt <= this.answeredPresence || !this.phoneOpen() || now - this.aliveWrittenAt < ALIVE_MIN_GAP_MS) {
      return;
    }
    try {
      await this.deps.store.set(this.channel(config, "state", "alive"), {
        box: seal(config.key, { at: now }),
        at: now,
      });
      this.answeredPresence = phoneAt;
      this.aliveWrittenAt = now;
    } catch (error) {
      // Best effort: the phone only says the Mac is not answering; retried on the next ping.
      logger.warn("remote alive answer failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async readCommands(config: RemoteConfig): Promise<void> {
    const found = await this.deps.store.list(this.channel(config, "commands"));
    for (const { id, doc } of this.repliesFirst(config, found)) {
      let verdict: { write: boolean; result: Record<string, unknown> };
      try {
        verdict = await this.handleCommand(config, id, doc);
      } catch (error) {
        // Never leave the phone waiting on a command this Mac gave up on, and never claim it was sent.
        logger.warn("remote command failed", { error: error instanceof Error ? error.message : String(error) });
        verdict = {
          write: true,
          result: {
            id,
            status: "unconfirmed",
            reason: "Your Mac hit an error handling that. Check the chat before sending again.",
          },
        };
      }
      // The phone is waiting on the result: write it first, then delete the command (best effort, whatever the
      // verdict, so nothing is looked at twice; its nonce is already remembered, so a leftover cannot run again).
      if (verdict.write) {
        await this.writeResult(config, id, verdict.result);
      }
      await this.deps.store.delete(this.channel(config, "commands", id)).catch(() => undefined);
    }
  }

  /**
   * A reply is what a person is watching, so it goes before the rest of a batch. Only the order changes: the
   * kind is read from the box for sorting alone, and `handleCommand` still verifies and opens every command.
   */
  private repliesFirst<T extends { id: string; doc: ChannelDoc }>(config: RemoteConfig, found: T[]): T[] {
    const isReply = (doc: ChannelDoc): boolean => {
      try {
        const kind = (open<{ kind?: unknown }>(config.key, doc.box) as { kind?: unknown }).kind;
        return kind === undefined || kind === "reply";
      } catch {
        return false;
      }
    };
    const replies: T[] = [];
    const rest: T[] = [];
    for (const entry of found) {
      (isReply(entry.doc) ? replies : rest).push(entry);
    }
    return [...replies, ...rest];
  }

  /**
   * The phone is waiting on this. A write that fails on a flaky network is tried again, and a failure is
   * logged: the command is already gone, so the phone can only say it could not confirm.
   */
  private async writeResult(config: RemoteConfig, id: string, result: Record<string, unknown>): Promise<void> {
    const doc = { box: seal(config.key, result), at: this.now() };
    for (let attempt = 1; attempt <= RESULT_WRITE_ATTEMPTS; attempt++) {
      try {
        await this.deps.store.set(this.channel(config, "results", id), doc);
        return;
      } catch (error) {
        if (attempt === RESULT_WRITE_ATTEMPTS) {
          logger.warn("remote result not written; the phone will not hear back", {
            status: result.status,
            error: error instanceof Error ? error.message : String(error),
          });
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, RESULT_WRITE_RETRY_MS * attempt));
      }
    }
  }

  /** Deletes results older than RESULT_RETENTION_MS, every few minutes. Best effort. */
  private async sweepResults(config: RemoteConfig): Promise<void> {
    const now = this.now();
    if (now - this.resultsSweptAt < RESULT_SWEEP_EVERY_MS) {
      return;
    }
    this.resultsSweptAt = now;
    try {
      for (const { id, doc } of await this.deps.store.list(this.channel(config, "results"))) {
        if (doc.at === undefined || now - doc.at > RESULT_RETENTION_MS) {
          await this.deps.store.delete(this.channel(config, "results", id)).catch(() => undefined);
        }
      }
    } catch (error) {
      logger.debug("remote results sweep failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Every check from docs/remote-channel.md, in order; the first failure wins. */
  async handleCommand(
    config: RemoteConfig,
    id: string,
    doc: ChannelDoc,
  ): Promise<{ write: boolean; result: Record<string, unknown> }> {
    const gate = gatePhoneCommand({
      config,
      id,
      doc,
      now: this.now,
      ledger: this.nonces,
      log: (device, outcome, detail) => this.log(device, outcome, detail),
    });
    if (!gate.pass) {
      return gate.verdict;
    }
    const { device, command, now } = gate;
    const refuse = (reason: string) => {
      this.log(device.name, "rejected", reason);
      return { write: true, result: { id, status: "refused", reason } };
    };

    // 3. The kind's handler: the registry owns every core kind but a plain reply (kept below).
    const kind = (command as { kind?: unknown }).kind;
    const handler = typeof kind === "string" ? this.handlers.get(kind) : undefined;
    if (handler) {
      return handler({
        config,
        device,
        id,
        kind: kind as string,
        command: command as unknown as Record<string, unknown>,
        now,
      });
    }
    if (kind !== undefined && kind !== "reply") {
      // Only now, once every core kind has had its turn (and an add-on cannot register one): a kind an add-on owns.
      return handleAddonCommand.call(this, device, id, kind, command as unknown as Record<string, unknown>, now);
    }
    if (command.v !== 1 || typeof command.sessionId !== "string" || typeof command.text !== "string") {
      return refuse("Not a reply this Mac understands.");
    }
    if (command.mode !== undefined && command.mode !== "queue" && command.mode !== "steer") {
      return refuse("Not a reply this Mac understands.");
    }
    if (
      command.messageId !== undefined &&
      (typeof command.messageId !== "string" || !MESSAGE_ID.test(command.messageId))
    ) {
      return refuse("Not a reply this Mac understands.");
    }
    const text = command.text.trim();
    if (!text || text.length > 20_000) {
      return refuse("There is nothing to send.");
    }

    // A fleet key (a Squeak chat, never a terminal agent) must name a chat this phone is shown and may reply to.
    if (command.sessionId.includes(":")) {
      const shown = this.shownSession(command.sessionId);
      if (!shown || !this.actionsFor(shown).includes("reply")) {
        return refuse("That chat isn't on your phone any more.");
      }
    }

    // A steer goes into a running turn; a chat holding a question open in Conductor takes no message at all.
    if (command.mode === "steer" && this.shownSession(command.sessionId)?.state === "awaiting_input") {
      return refuse("That chat is waiting on a question. Answer it there.");
    }

    // 4. Still answering the question the phone was looking at.
    const currentTurn = this.deps.replier.lastTurnId(command.sessionId);
    if ((command.answersTurn ?? null) !== currentTurn) {
      return refuse("That chat has moved on since your phone last looked. Check it and reply again.");
    }

    // 5. The same busy rules as Telegram and the Mac window.
    const outcome = await this.deps.replier.send(
      command.sessionId,
      text,
      (message) => {
        this.log(device.name, "refused", `the reply failed: ${message}`);
      },
      {
        mode: resolveSendMode(command.mode, this.deps.sendDefault?.state()),
        ...(command.messageId ? { messageId: command.messageId } : {}),
      },
    );
    if (outcome.status === "refused") {
      this.log(device.name, "refused", outcome.reason);
      return { write: true, result: { id, status: "refused", reason: outcome.reason } };
    }
    if (outcome.status === "unconfirmed") {
      // Not "sent": nothing proved the chat has it. The phone says so and does not resend by itself.
      this.log(device.name, "refused", `unconfirmed: ${outcome.reason}`);
      return { write: true, result: { id, status: "unconfirmed", reason: outcome.reason } };
    }
    this.log(device.name, "sent", `${text.length <= 3 ? text : "a reply"} to ${command.sessionId.slice(0, 8)}`);
    return {
      write: true,
      result: {
        id,
        status: "sent",
        via: outcome.via,
        ...(outcome.via === "background" ? { fallbackReason: outcome.fallbackReason } : {}),
        ...(outcome.delivery ? { delivery: outcome.delivery } : {}),
        ...(outcome.note ? { note: outcome.note } : {}),
      },
    };
  }

  /** Every media chunk written, with when it goes, kept on disk so a restart still deletes it. */
  rememberMedia(docs: string[], expiresAt: number): void {
    const list = this.readMediaLedger();
    list.push(...docs.map((doc) => ({ doc, expiresAt })));
    this.writeMediaLedger(list);
  }

  /** Delete the chunks whose time is up (every pass) or all of them (`everything`, at start). */
  private async sweepMedia(everything = false): Promise<void> {
    const list = this.readMediaLedger();
    if (list.length === 0) {
      return;
    }
    const now = this.now();
    const keep: { doc: string; expiresAt: number }[] = [];
    for (const entry of list) {
      if (!everything && entry.expiresAt > now) {
        keep.push(entry);
        continue;
      }
      try {
        await this.deps.store.delete(entry.doc);
      } catch {
        keep.push(entry);
      }
    }
    for (const [key, held] of this.mediaUploads) {
      if (everything || held.expiresAt <= now) {
        this.mediaUploads.delete(key);
      }
    }
    if (keep.length !== list.length) {
      this.writeMediaLedger(keep);
    }
  }

  private mediaLedgerPath(): string {
    return path.join(path.dirname(this.deps.configPath), "remote-media.json");
  }

  private readMediaLedger(): { doc: string; expiresAt: number }[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.mediaLedgerPath(), "utf8")) as unknown;
      return Array.isArray(parsed)
        ? parsed.filter(
            (entry): entry is { doc: string; expiresAt: number } =>
              typeof entry?.doc === "string" &&
              (entry.doc.includes("/media/") || entry.doc.includes("/live/")) &&
              typeof entry.expiresAt === "number",
          )
        : [];
    } catch {
      return [];
    }
  }

  private writeMediaLedger(list: { doc: string; expiresAt: number }[]): void {
    try {
      fs.writeFileSync(this.mediaLedgerPath(), JSON.stringify(list), { mode: 0o600 });
    } catch (error) {
      logger.debug("could not write the media ledger", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** The Mac's own record of a Conductor chat the phone is shown, or null. */
  shownSession(sessionId: string): FleetSession | null {
    if (!this.phoneShows(sessionId)) {
      return null;
    }
    const snapshot = this.deps.snapshot();
    const named = (session: FleetSession) => this.namesSession(session, sessionId);
    return snapshot.active.find(named) ?? snapshot.sessions.find(named) ?? null;
  }

  /** Whether a Conductor chat is in what the phone is shown: active, or in its Recent list. */
  phoneShows(sessionId: string): boolean {
    const snapshot = this.deps.snapshot();
    if (snapshot.active.some((session) => this.namesSession(session, sessionId))) {
      return true;
    }
    const { recent } = recentSessions(snapshot, this.phoneOpen() ? this.recentWanted : PHONE_RECENT_LIMIT, this.now());
    // A chat whose tab is closed in Conductor is listed, flagged, but never acted on from here: a
    // reply would go through the background CLI into a chat Conductor is not showing.
    return recent.some((session) => this.namesSession(session, sessionId) && session.closed !== true);
  }

  /**
   * The id a phone addresses a chat by (`sessionId` in its view): a host app's own chat id (Conductor's), or the
   * fleet key of a Squeak chat. Null for a session a phone cannot act on (terminal agents, transcripts). Whatever
   * it is, every command still passes the same checks: the Mac resolves it to a session the phone is shown.
   */
  handleOf(session: FleetSession): string | null {
    if (session.hostId || session.hostSessionId) return replyTargetFor(session);
    return session.origin === "squeak" ? session.key : null;
  }

  /**
   * How a chat's readable messages are read, or null when this Mac cannot: a host app's chat through its replier, a
   * Squeak chat through its own database (`RemoteNative.history`). Both page by `before` with the same cursors.
   */
  historyReader(
    session: FleetSession,
  ): ((limit: number, before?: number | null) => Pick<TranscriptResult, "messages" | "nextBefore">) | null {
    const handle = this.hostHandle(session);
    const transcript = this.deps.replier.transcript;
    if (handle && transcript) {
      return (limit, before) =>
        before === undefined
          ? transcript.call(this.deps.replier, handle, limit)
          : transcript.call(this.deps.replier, handle, limit, before);
    }
    const native = this.deps.native;
    if (!handle && session.origin === "squeak" && isNativeKey(session.key) && native?.history) {
      const id = nativeSessionId(session.key);
      return (limit, before) => native.history!(id, limit, before);
    }
    return null;
  }

  /** The chat's queued messages, in order: the host app's, or a Squeak chat's from the session host. */
  private queueReader(session: FleetSession): (() => Promise<QueueItem[] | null>) | null {
    const handle = this.hostHandle(session);
    const queue = this.deps.replier.queue;
    if (handle && queue) return () => queue.call(this.deps.replier, handle);
    const native = this.deps.native;
    if (!handle && session.origin === "squeak" && isNativeKey(session.key) && native?.queue) {
      const id = nativeSessionId(session.key);
      return () => native.queue!(id);
    }
    return null;
  }

  /** The handle of a host app's chat; null for a Squeak chat or a session no host owns (history and queue are the host's). */
  private hostHandle(session: FleetSession): string | null {
    return session.hostId || session.hostSessionId ? this.handleOf(session) : null;
  }

  /** Whether a command's `sessionId` names this session: its handle, or (an older phone) its Conductor id. */
  namesSession(session: FleetSession, sessionId: string): boolean {
    return (
      this.handleOf(session) === sessionId || (session.hostSessionId !== null && session.hostSessionId === sessionId)
    );
  }

  /**
   * What a phone may do with this chat, from who handles it here: a host app's chats take everything its replier
   * and the Mac's own readers offer; a Squeak chat replies and shows its changes. A phone draws exactly this.
   */
  private actionsFor(session: FleetSession): string[] {
    const handle = this.handleOf(session);
    if (!handle) return [];
    const replier = this.deps.replier;
    const actions: string[] = [];
    const hosted = Boolean(session.hostId || session.hostSessionId);
    if (hosted ? replier.canReply?.(session) !== false : replier.canReply?.(session) === true) actions.push("reply");
    if (hosted) {
      if (replier.stopTurn) actions.push("stop");
      if (this.deps.renamer) actions.push("rename");
      if (this.deps.closer) actions.push("close");
      if (replier.setSetup) actions.push("model");
      if (session.hostWorkspaceId && this.deps.workspaceActions) {
        actions.push("archive");
      }
      if (replier.queue && replier.queueAction) actions.push("queue");
      actions.push("photos");
      if (replier.transcript && this.deps.store.watch) {
        actions.push("earlier");
        if (this.phoneCaps.includes(HISTORY_DELTA_CAP)) actions.push(HISTORY_DELTA_ACTION);
      }
    }
    // A Squeak chat's history and queue come from its own database and the session host.
    if (!hosted && session.origin === "squeak") {
      if (this.deps.native?.history && this.deps.store.watch) {
        actions.push("earlier");
        if (this.phoneCaps.includes(HISTORY_DELTA_CAP)) actions.push(HISTORY_DELTA_ACTION);
      }
    }
    // Archive hides a chat in Squeak only; a working or waiting one is refused by the daemon, so it is not offered.
    if (
      this.deps.archiver &&
      session.state !== "working" &&
      session.state !== "awaiting_approval" &&
      session.state !== "awaiting_input"
    ) {
      actions.push("archiveChat");
    }
    if (this.deps.diff && sessionWorkFolder(session)) actions.push("diff");
    return actions;
  }

  /** Who the chat belongs to, for a phone's badge and words: the host's own label, or Squeak. */
  private sourceOf(session: FleetSession): { id: string; label: string } | null {
    if (session.hostId) return { id: session.hostId, label: session.rules?.label ?? session.hostId };
    if (session.hostSessionId) return { id: "conductor", label: session.rules?.label ?? "Conductor" };
    return session.origin === "squeak" ? { id: "squeak", label: "Squeak" } : null;
  }

  /* ---------- web accounts ---------- */

  /** The relay's account client, only for a channel that lives on Catalyst. */
  accountRelay(): AccountRelay | null {
    if (this.deps.location?.()?.provider !== "catalyst") return null;
    return this.deps.accountRelay?.() ?? null;
  }

  /** The linked account, for the Mac app's `GET /control/remote/account`. */
  accountState(): {
    linked: boolean;
    email?: string;
    askOwnDevices?: boolean;
    keepHistoryInCloud?: boolean;
    signInUrl?: string;
    avatarAt?: number;
  } {
    const account = this.config?.account;
    const location = this.deps.location?.() ?? null;
    // The page a native app sends the browser to (the web app): the Catalyst app's own /app/index.html.
    const signInUrl =
      location?.provider === "catalyst" ? { signInUrl: `${new URL(location.relayUrl).origin}/app/index.html` } : {};
    const avatarAt = account ? this.avatarAt() : null;
    return account
      ? {
          linked: true,
          email: account.email,
          askOwnDevices: account.askOwnDevices === true,
          ...(this.historyCloudAvailable() ? { keepHistoryInCloud: this.historyCloudOn() } : {}),
          ...signInUrl,
          ...(avatarAt ? { avatarAt } : {}),
        }
      : { linked: false, ...signInUrl };
  }

  /* The linked owner's profile photo: kept beside remote.json as account-avatar.jpg (0600), fetched with the relay key. */

  private avatarFile(): string {
    return path.join(path.dirname(this.deps.configPath), "account-avatar.jpg");
  }

  /** When the cached photo last changed (ms), or null when there is none. */
  private avatarAt(): number | null {
    try {
      return Math.floor(fs.statSync(this.avatarFile()).mtimeMs);
    } catch {
      return null;
    }
  }

  private removeAvatar(): void {
    try {
      fs.rmSync(this.avatarFile(), { force: true });
    } catch {
      // Nothing to remove.
    }
  }

  private startAvatarRefresh(): void {
    if (this.avatarTimer) clearInterval(this.avatarTimer);
    void this.refreshAvatar();
    this.avatarTimer = setInterval(() => void this.refreshAvatar(), AVATAR_REFRESH_MS);
    this.avatarTimer.unref?.();
  }

  /**
   * Fetch the linked user's photo and keep it: replaced only when the bytes changed (so its mtime is "changed at"),
   * deleted when the relay has none or no account is linked, kept as it is when the relay cannot be reached.
   */
  async refreshAvatar(): Promise<void> {
    const account = this.config?.account;
    const relay = account ? this.accountRelay() : null;
    if (!account) {
      this.removeAvatar();
      return;
    }
    if (!relay) return;
    try {
      const bytes = await relay.fetchAvatar(account.userId);
      if (this.config?.account?.userId !== account.userId) return; // unlinked or replaced while the request ran
      if (!bytes) {
        this.removeAvatar();
        return;
      }
      const file = this.avatarFile();
      try {
        if (fs.readFileSync(file).equals(bytes)) return;
      } catch {
        // No cached copy yet.
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, bytes, { mode: 0o600 });
      fs.renameSync(tmp, file);
      this.nudgePublish(0);
    } catch {
      logger.info("account avatar not refreshed");
    }
  }

  /** `GET /control/remote/account/avatar`: the cached photo (re-fetched first when asked), or null. */
  async accountAvatar(refresh: boolean): Promise<Buffer | null> {
    if (!this.config?.account) return null;
    if (refresh) await this.refreshAvatar();
    try {
      const bytes = fs.readFileSync(this.avatarFile());
      return isAvatarJpeg(bytes) ? bytes : null;
    } catch {
      return null;
    }
  }

  /**
   * `POST /control/remote/account/settings` `{ askOwnDevices }` or `{ keepHistoryInCloud }`, strict: exactly one key, a
   * boolean. Turning the cloud copy off deletes it.
   */
  setAccountSettings(body: unknown): { ok: boolean; reason?: string } {
    const keys = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body) : [];
    if (keys.length === 1 && keys[0] === "keepHistoryInCloud") {
      const on = (body as { keepHistoryInCloud?: unknown }).keepHistoryInCloud;
      const account = this.config?.account;
      if (typeof on !== "boolean") return { ok: false, reason: "Not a setting this Mac understands." };
      if (!account) return { ok: false, reason: "No account is linked." };
      if (!this.historyCloudAvailable()) return { ok: false, reason: "Squeak's cloud isn't connected on this Mac." };
      if (on) delete account.keepHistoryInCloud;
      else account.keepHistoryInCloud = false;
      this.save();
      if (!on) void this.purgeHistoryCloud();
      else this.nudgePublish(0);
      return { ok: true };
    }
    const value = (body as { askOwnDevices?: unknown } | null)?.askOwnDevices;
    if (keys.length !== 1 || keys[0] !== "askOwnDevices" || typeof value !== "boolean")
      return { ok: false, reason: "Not a setting this Mac understands." };
    const account = this.config?.account;
    if (!account) return { ok: false, reason: "No account is linked." };
    if (value) account.askOwnDevices = true;
    else delete account.askOwnDevices;
    this.save();
    void this.accountRelay()
      ?.setAsk?.(value)
      .catch(() => undefined);
    return { ok: true };
  }

  /* ---------- history in the cloud (Layer 2, history-cloud.ts) ---------- */

  /** Only on Squeak's hosted relay with a linked account: the one place a per-Mac key, an owner and a size cap exist. */
  private historyCloudAvailable(): boolean {
    const location = this.deps.location?.() ?? null;
    return location?.provider === "catalyst" && location.hosted === true && Boolean(this.config?.account);
  }

  /** The owner's choice: on unless they switched it off. */
  private historyCloudOn(): boolean {
    return this.config?.account?.keepHistoryInCloud !== false;
  }

  /** The sync for this channel, made once its write token is registered; null when unavailable or off. */
  private async historyCloudFor(config: RemoteConfig): Promise<{ sync: HistoryCloudSync } | null> {
    const location = this.deps.location?.() ?? null;
    if (!this.historyCloudAvailable() || location?.provider !== "catalyst") return null;
    const current = this.historyCloud;
    if (current && current.channel === config.channelId && current.token === config.historyCloudToken) return current;
    this.historyCloud = null;
    const first = !config.historyCloudToken;
    const token = config.historyCloudToken ?? newHistToken();
    const store = relayHistStore({
      baseUrl: location.relayUrl,
      key: location.relayKey,
      keyHeader: "x-squeak-mac-key",
      channel: config.channelId,
      token,
    });
    // The first token wins on the relay: when this Mac has one saved, the relay already holds it.
    if (first) {
      await store.register();
      config.historyCloudToken = token;
      this.save();
    }
    const sync = new HistoryCloudSync({
      store,
      seal: (value) => this.sealForPhone(config, value),
      open: <T>(box: string) => {
        try {
          return open<T>(config.key, box);
        } catch {
          return null;
        }
      },
      candidates: () => this.historyCloudCandidates(),
      now: () => this.now(),
      nextSeq: () => this.nextSeq(),
    });
    this.historyCloud = { sync, channel: config.channelId, token };
    return this.historyCloud;
  }

  /** The chats to keep: any a phone could list (host chats; not archived or retired) that moved within the retention window. */
  private historyCloudCandidates(): HistCandidate[] {
    const snapshot = this.deps.snapshot();
    const since = this.now() - HIST_RETENTION_MS;
    const seen = new Set<string>();
    const out: HistCandidate[] = [];
    for (const session of [...snapshot.active, ...snapshot.sessions]) {
      if (seen.has(session.key)) continue;
      seen.add(session.key);
      const read = this.historyReader(session);
      const activityAt = Date.parse(session.lastActivityAt);
      if (!read || !Number.isFinite(activityAt) || activityAt < since) continue;
      if (session.archivedAt !== undefined || (session.workspaceRetired ?? session.retired)) continue;
      if (isUnclaimedHeadless(session) || this.historyBusy.has(session.key)) continue;
      out.push({
        key: session.key,
        activityAt,
        read: (limit, before) => read(limit, before),
      });
    }
    return out;
  }

  /** One throttled run of the cloud copy: every 30 s at most, one at a time, and never a reason to fail a pass. */
  private async syncHistoryCloud(config: RemoteConfig): Promise<void> {
    if (this.historyCloudBusy || this.now() - this.historyCloudAt < 30_000) return;
    if (!this.historyCloudAvailable() || !this.historyCloudOn()) return;
    this.historyCloudBusy = true;
    try {
      const target = await this.historyCloudFor(config);
      const result = await target?.sync.run();
      this.historyCloudAt = this.now() - (result?.more ? 30_000 : 0);
    } catch (error) {
      this.historyCloudAt = this.now();
      logger.debug("history cloud failed", { error: error instanceof Error ? error.message : String(error) });
    } finally {
      this.historyCloudBusy = false;
    }
  }

  /** Deletes the whole cloud copy (setting off, account unlinked, channel reset). Best effort; never throws. */
  private async purgeHistoryCloud(): Promise<void> {
    const config = this.config;
    if (!config?.historyCloudToken) return;
    try {
      const location = this.deps.location?.() ?? null;
      if (location?.provider !== "catalyst" || !location.hosted) return;
      this.historyCloud = null;
      const target = await this.historyCloudFor(config);
      await target?.sync.purge();
    } catch (error) {
      logger.debug("history cloud purge failed", { error: error instanceof Error ? error.message : String(error) });
    } finally {
      this.historyCloud = null;
    }
  }

  /** Unlink (the Mac app's route and the `accountUnlink` command). The relay first: the link is only cleared if it let go. */
  async unlinkAccount(): Promise<{ ok: true } | { ok: false; reason: string }> {
    const config = this.config;
    if (!config?.account) return { ok: true };
    const relay = this.accountRelay();
    if (!relay)
      return { ok: false, reason: "This Mac's channel is not on Catalyst, so there is no account to unlink." };
    try {
      await relay.unlink(config.channelId);
    } catch {
      return { ok: false, reason: "The relay did not answer. Try again in a moment." };
    }
    await this.purgeHistoryCloud();
    delete config.historyCloudToken;
    delete config.account; // takes askOwnDevices with it
    this.removeAvatar();
    this.save();
    for (const [id, request] of this.pending) if (request.via === "account") this.pending.delete(id);
    this.nudgePublish(0);
    return { ok: true };
  }

  /**
   * The one place a ticket links this Mac (the `accountLink` command and the Mac app's `POST /control/remote/account/link`):
   * the relay confirms it, a different account replaces the old one, the link is saved and published.
   */
  async linkTicket(
    config: RemoteConfig,
    relay: AccountRelay,
    ticket: string,
  ): Promise<{ ok: true; email: string } | { ok: false; reason: string; log: string }> {
    let linked: { userId: string; email: string };
    try {
      linked = await relay.link(ticket, config.channelId, this.macName());
    } catch (error) {
      if (error instanceof AccountTicketError)
        return { ok: false, reason: "That sign-in expired. Sign in again.", log: "ticket refused" };
      return { ok: false, reason: "The relay did not answer. Try again in a moment.", log: "relay failed" };
    }
    // Linking a different account replaces the old one: its pending requests are no longer anybody's to approve.
    if (config.account && config.account.userId !== linked.userId) {
      for (const [pid, request] of this.pending) if (request.via === "account") this.pending.delete(pid);
    }
    config.account = { userId: linked.userId, email: linked.email, linkedAt: new Date(this.now()).toISOString() };
    this.save();
    this.removeAvatar(); // another account's photo must not outlive its link
    void this.refreshAvatar();
    this.stopWatches();
    this.nudgePublish(0);
    this.schedule(0);
    return { ok: true, email: linked.email };
  }

  /**
   * The Mac app's sign-in: `POST /control/remote/account/link` `{ ticket }`. Makes the channel first if this Mac has none
   * (Catalyst only: on Firebase or with no cloud there is no account to link).
   */
  async linkAccountFromTicket(ticket: unknown): Promise<{ ok: true; email: string } | { ok: false; reason: string }> {
    const relay = this.accountRelay();
    if (!relay) return { ok: false, reason: "Squeak isn't set up for the cloud yet." };
    if (typeof ticket !== "string" || ticket.length === 0 || ticket.length > 512) {
      return { ok: false, reason: "That sign-in could not be read. Sign in again." };
    }
    const config = this.config ?? this.createChannel();
    const linked = await this.linkTicket(config, relay, ticket);
    if (!linked.ok) {
      logger.info("remote account link refused", { detail: linked.log });
      return { ok: false, reason: linked.reason };
    }
    logger.info("remote account linked", { detail: "app" });
    return { ok: true, email: linked.email };
  }

  /**
   * The relay's `devreqs` (a browser signed in to the linked account asking in): each is dropped (deleted) when it
   * belongs to another user, is older than 10 minutes or is malformed; the rest are the linked account's own devices:
   * added without a code, or (askOwnDevices) held in the same pending list as a QR pairing request with its
   * six-digit code, whether or not the pairing window is open.
   */
  private async readDeviceRequests(config: RemoteConfig): Promise<void> {
    const account = config.account;
    if (!account || this.deps.location?.()?.provider !== "catalyst") return;
    const now = this.now();
    const relay = this.accountRelay();
    if (!relay) return;
    const listed = await relay.listDocs(this.channel(config, "devreqs"));
    const seen = new Set<string>();
    for (const { id, doc } of listed) {
      const request = readDeviceRequest(id, doc);
      const drop = () => relay.deleteDoc(this.channel(config, "devreqs", id)).catch(() => undefined);
      if (!request || request.userId !== account.userId || now - request.at > DEVREQ_MAX_AGE_MS) {
        await drop();
        continue;
      }
      if (config.devices.some((device) => device.id === id && !device.revokedAt)) {
        await drop();
        continue;
      }
      seen.add(id);
      if (this.pending.has(id)) continue;
      const pending: PendingPairing = {
        id,
        name: request.name,
        publicKey: request.publicKey,
        code: pairingCode(request.publicKey),
        requestedAt: new Date(now).toISOString(),
        via: "account",
        email: request.email,
        boxKey: request.boxKey,
      };
      if (account.askOwnDevices !== true) {
        // Same account (checked above): no code needed. A failed answer leaves the request on the relay to retry.
        await this.autoAddOwnDevice(config, pending).catch(() => undefined);
        continue;
      }
      this.pending.set(id, pending);
    }
    // A request the relay no longer holds (expired there, or answered) is not the Mac's to approve.
    for (const [id, request] of this.pending) if (request.via === "account" && !seen.has(id)) this.pending.delete(id);
  }

  /** Answer one device request: the pairing payload sealed to its `boxKey` when approved, `{ denied: true }` otherwise. */
  private async answerDeviceRequest(config: RemoteConfig, request: PendingPairing, approved: boolean): Promise<void> {
    const relay = this.accountRelay();
    if (!relay) return;
    const doc =
      approved && request.boxKey
        ? { box: sealToMember(request.boxKey, this.pairingPayload(config)) }
        : { denied: true };
    await relay.putDoc(this.channel(config, "devresults", request.id), doc);
    await relay.deleteDoc(this.channel(config, "devreqs", request.id)).catch(() => undefined);
  }

  private claudeAccountsView(): { claudeAccounts?: unknown } {
    if (!this.deps.claudeAccounts) return {};
    const state = this.deps.claudeAccounts.state();
    return state ? { claudeAccounts: state } : {};
  }

  /** The phone's whole view, encrypted. Written only when it changed. */
  private async publish(config: RemoteConfig, force = false): Promise<void> {
    const interval = this.phoneOpen() ? ACTIVE_PUBLISH_MS : IDLE_PUBLISH_MS;
    if (this.publishing || (!force && this.now() - this.lastPublishedAt < interval)) {
      return;
    }
    this.publishing = true;
    try {
      await this.publishView(config);
    } finally {
      this.publishing = false;
    }
  }

  private async publishView(config: RemoteConfig): Promise<void> {
    const view = this.phoneView();
    const format = this.format();
    // Readings' ages are drawn on the phone from observedAt, so an unchanged
    // reading must not republish the snapshot just because it was re-read.
    const core =
      JSON.stringify(view.sessions) +
      JSON.stringify(this.addonViewKeys.map((key) => (view as Record<string, unknown>)[key] ?? null)) +
      JSON.stringify(view.duck) +
      JSON.stringify(view.keepAwake) +
      JSON.stringify(view.awakeUntil) +
      JSON.stringify(view.awakeLid) +
      JSON.stringify(view.awakeLidReady) +
      JSON.stringify(view.awakeSafety) +
      JSON.stringify(view.macPower) +
      JSON.stringify(view.macHeat) +
      JSON.stringify(view.awakeLidActions) +
      JSON.stringify(view.awakeOpenActions) +
      JSON.stringify(view.awakeRules) +
      JSON.stringify(view.awakeLastEnd) +
      JSON.stringify(view.awakeSleepProblem) +
      JSON.stringify(view.hotspot) +
      JSON.stringify(view.notify) +
      JSON.stringify(view.sendDefault) +
      JSON.stringify(view.claudeAccounts) +
      JSON.stringify(view.presets) +
      JSON.stringify(view.voice) +
      JSON.stringify(view.telegramAvatar) +
      JSON.stringify(view.account) +
      JSON.stringify(view.channelsSetup) +
      JSON.stringify(view.macControls) +
      JSON.stringify(view.local) +
      JSON.stringify(view.usage, (key, value: unknown) => (key === "observedAt" ? undefined : value));
    const { recent, recentMore, workspaces, projectIcons, chatModels, chatWorkers, ...rest } = view;
    const lists = JSON.stringify([
      recent,
      recentMore,
      workspaces ?? null,
      projectIcons ?? null,
      chatModels ?? null,
      chatWorkers ?? null,
    ]);
    const kind = `${format.split ? "split" : "whole"}|${format.compress ? "z" : "plain"}|`;
    const serialized = kind + core + (format.split ? "" : lists);
    if (format.split) {
      // The recent list and the workspaces change rarely and are most of the
      // view's size, so a phone that reads them apart gets them only when
      // they change. Written first, so the view never names a list not there.
      if (kind + lists !== this.lastRecentPublished) {
        const box = this.sealTrimmed(
          config,
          (keep) => ({
            v: 1,
            recent: recent.slice(0, keep),
            recentMore,
            ...(workspaces ? { workspaces } : {}),
            ...(projectIcons ? { projectIcons } : {}),
            ...(chatModels ? { chatModels } : {}),
            ...(chatWorkers ? { chatWorkers } : {}),
            seq: this.nextSeq(),
          }),
          recent.length,
        );
        await this.deps.store.set(this.channel(config, "state", "recent"), { box, at: this.now() });
        logger.debug("remote recent published", { bytes: box.length });
        this.lastRecentPublished = kind + lists;
      }
    } else {
      this.lastRecentPublished = "";
    }
    if (serialized === this.lastPublished) {
      return;
    }
    // The icons go only in the recent document: the whole format has size limits and no room for them.
    const box = this.sealTrimmed(
      config,
      (keep) =>
        format.split
          ? { ...rest, split: true, seq: this.nextSeq() }
          : {
              ...rest,
              recent: recent.slice(0, keep),
              recentMore,
              ...(workspaces ? { workspaces } : {}),
              seq: this.nextSeq(),
            },
      recent.length,
    );
    await this.deps.store.set(this.channel(config, "state", "snapshot"), { box, at: this.now() });
    logger.debug("remote snapshot published", {
      bytes: box.length,
      split: format.split,
      compressed: format.compress,
      sinceLastMs: this.lastPublishedAt ? this.now() - this.lastPublishedAt : null,
      phoneOpen: this.phoneOpen(),
    });
    this.lastPublished = serialized;
    this.lastPublishedAt = this.now();
  }

  /**
   * How to write for the phone in front of this Mac: compressed ("z") and
   * with the recent list and the live turn's history apart ("split"), each
   * only when its presence says it reads them, and only on the Realtime
   * Database (Firestore's rules have no `recent`). Anything else, or an older
   * phone, gets the original format.
   */
  private format(): { compress: boolean; split: boolean } {
    const streaming = Boolean(this.deps.store.watch);
    return {
      compress: streaming && this.phoneCaps.includes("z"),
      split: streaming && this.phoneCaps.includes("split"),
    };
  }

  /**
   * Seals a document built for the whole list of `total` recent chats.
   */
  private sealTrimmed(config: RemoteConfig, build: (keep: number) => unknown, total: number): string {
    return this.sealForPhone(config, build(total));
  }

  sealForPhone(config: RemoteConfig, value: unknown): string {
    return seal(config.key, value, { compress: this.format().compress });
  }

  /** Increasing across restarts too: never below the clock. */
  nextSeq(): number {
    this.seq = Math.max(this.seq + 1, this.now());
    return this.seq;
  }

  /** The phone's view in the split format: the snapshot and the recent document, each as published. */
  phoneViewParts() {
    const { recent, recentMore, workspaces, projectIcons, chatModels, chatWorkers, ...rest } = this.phoneView();
    return {
      snapshot: { ...rest, split: true as const },
      recent: {
        v: 1 as const,
        recent,
        recentMore,
        ...(workspaces ? { workspaces } : {}),
        ...(projectIcons ? { projectIcons } : {}),
        ...(chatModels ? { chatModels } : {}),
        ...(chatWorkers ? { chatWorkers } : {}),
      },
    };
  }

  phoneView(): PhoneView {
    const snapshot = this.deps.snapshot();
    const recentLimit = this.phoneOpen() ? this.recentWanted : PHONE_RECENT_LIMIT;
    const { recent } = recentSessions(snapshot, recentLimit, this.now());
    const addonFields = this.deps.addonPhone?.viewFields(snapshot, this.phoneCaps) ?? {};
    this.addonViewKeys = Object.keys(addonFields).sort();
    const facts = new Map<string, PhoneSessionFacts>();
    for (const session of [...snapshot.active, ...recent]) {
      facts.set(session.key, this.sessionFacts(session));
    }
    const deps = this.deps;
    const detail = this.pondDetailCache;
    const claudeAccounts = deps.claudeAccounts?.state();
    return buildPhoneView({
      now: this.now(),
      macName: this.macName(),
      caps: this.phoneCaps,
      recentLimit,
      fleet: snapshot,
      claudeLimits: deps.claudeLimits?.() ?? null,
      awake: this.awakeInput(),
      hotspot: deps.hotspot ? { value: deps.hotspot.state() } : null,
      notify: deps.notify ? { value: deps.notify.state() } : null,
      addons: deps.addons ? { value: deps.addons() } : null,
      sendDefault: deps.sendDefault ? { value: deps.sendDefault.state() } : null,
      claudeAccounts: claudeAccounts ? { value: claudeAccounts } : null,
      presets: deps.presets ? { value: deps.presets.state() } : null,
      voice: deps.voice ? { value: this.voiceInput(deps.voice) } : null,
      telegramAvatar: Boolean(deps.telegramAvatar),
      account: this.config?.account ? { email: this.config.account.email } : null,
      channelsSetup: deps.channelsSetup ? { value: deps.channelsSetup.state() } : null,
      usageStats: Boolean(deps.stats),
      workSteps: Boolean(deps.replier.workBetween && deps.verbose !== false),
      macControls: deps.controls ? { value: deps.controls.state() } : null,
      local: deps.localEndpoint?.() ?? null,
      workspaces: deps.newChat ? { value: this.phoneWorkspaces() } : null,
      repos: this.phoneRepos(),
      projectIcons: this.phoneProjectIcons(),
      chatModels: this.phoneChatModels(),
      native: this.phoneNative(),
      ponds: {
        ponds: this.pondsCache.value,
        order: this.pondOrderCache,
        detail: detail?.value && detail.id === this.presencePond ? detail.value : null,
      },
      ducksOwn: flag("ducksOwnBranch"),
      addonFields,
      facts,
    });
  }

  /** What one chat's row reads from the daemon's readers; the pure builder shapes it (phone-view.ts). */
  private sessionFacts(session: FleetSession): PhoneSessionFacts {
    const conductorSessionId = session.hostSessionId;
    const handle = this.handleOf(session);
    return {
      handle,
      message: handle ? this.reader.message(handle, session.lastActivityAt) : null,
      source: this.sourceOf(session),
      actions: handle ? this.actionsFor(session) : null,
      pond: this.pondOf(session),
      turnId: handle ? this.deps.replier.lastTurnId(handle) : null,
      lastUser: conductorSessionId ? this.reader.lastUserFor(conductorSessionId, session.lastActivityAt) : {},
      activity: session.state === "working" ? this.reader.activityFor(session) : null,
      background: this.reader.backgroundFor(session),
      compacting: Boolean(
        session.state === "working" && conductorSessionId && this.deps.replier.isCompacting?.(conductorSessionId),
      ),
      question: session.state === "awaiting_input" ? this.reader.questionFor(session) : null,
      nativeRequest:
        session.nativeRequest && this.phoneCaps.includes(PHONE_NATIVE_CAP)
          ? this.reader.nativeRequestView(session)
          : {},
      failure:
        session.state === "error" && conductorSessionId
          ? this.reader.failure(conductorSessionId, session.lastActivityAt)
          : null,
      addonFields: this.deps.addonPhone?.sessionFields(session) ?? {},
    };
  }

  /** The awake session's readings; null when this Mac has none (phones then hide it). */
  private awakeInput(): PhoneAwakeInput | null {
    const awake = this.deps.awake;
    if (!awake) {
      return null;
    }
    return {
      state: awake.state(),
      lidReady: Boolean(awake.lidReady?.()),
      power: awake.power?.() ?? null,
      heat: awake.heat?.() ?? null,
      lidActions: awake.lidActions ? { value: awake.lidActions() } : null,
      openActions: awake.openActions ? { value: awake.openActions() } : null,
      rules: awake.rules ? { value: awake.rules() } : null,
      lastEnd: awake.lastEnd?.() ?? null,
      sleepProblem: awake.sleepProblem?.() ?? null,
    };
  }

  /** The voice page's readings; the calls log only for a phone that named `calls`, and it never breaks the view. */
  private voiceInput(voice: NonNullable<RemoteBridgeDependencies["voice"]>): PhoneVoiceInput {
    const state = voice.state();
    // A phone is offered the sample only when this Mac can make one and leave media in the channel.
    const canSample = Boolean(voice.preview && this.deps.store.watch);
    let calls: PhoneVoiceInput["calls"] = null;
    if (voice.calls && this.phoneCaps.includes(PHONE_CALLS_CAP) && typeof state === "object" && state !== null) {
      try {
        calls = { value: voice.calls() };
      } catch (error) {
        logger.debug("could not list calls", { error: error instanceof Error ? error.message : String(error) });
      }
    }
    return { state, calls, canSample };
  }

  /** Front-app tabs in the shape this phone reads: a host's own kind becomes `groups` for a phone that knows it. */
  tabsForPhone(tabs: FrontTabs): FrontTabs {
    if (!this.phoneCaps.includes(PHONE_GENERIC_CAP) || tabs.kind === "tabs" || tabs.kind === "none") return tabs;
    return { ...tabs, kind: "groups" };
  }

  /** Projects and workspaces a Squeak chat can start in, and the models; only for a phone that names `native`. */
  private phoneNative(): {
    nativeProjects?: NativeProjectChoice[];
    nativeModels?: ChatModel[];
    nativePermissionModes?: string[];
  } {
    const native = this.deps.native;
    if (!native || !this.phoneCaps.includes(PHONE_NATIVE_CAP)) {
      return {};
    }
    try {
      const projects = native.projects().map(({ id, name, workspaces }) => ({ id, name, workspaces }));
      const models = native.models();
      return {
        nativeProjects: projects,
        ...(models.length > 0 ? { nativeModels: models } : {}),
        nativePermissionModes: [...NATIVE_PERMISSION_MODES, ...(native.allowBypass() ? ["bypassPermissions"] : [])],
      };
    } catch {
      return {};
    }
  }

  /** The icon Conductor shows for each repository, so the phone can mark a project with it; absent when there are none. */
  private phoneProjectIcons(): { projectIcons?: Record<string, string> } {
    try {
      // Squeak's own icon wins over Conductor's for the same key: it is the one the person chose.
      const icons = { ...(this.deps.projectIcons?.() ?? {}), ...(this.nativeIconsCache.value ?? {}) };
      return Object.keys(icons).length > 0 ? { projectIcons: icons } : {};
    } catch {
      return {};
    }
  }

  /** The models a new chat can start with, as Conductor's picker lists them; absent when this Mac cannot choose one. */
  private phoneChatModels(): { chatModels?: ChatModel[]; chatWorkers?: SplitWorker[] } {
    try {
      const models = this.deps.newChat?.models?.() ?? [];
      // The workers say this Mac reads a start's `split`; a phone shows "Split the work" only with them.
      return models.length > 0
        ? { chatModels: models, ...(models.some((m) => m.agent === "claude") ? { chatWorkers: SPLIT_WORKERS } : {}) }
        : {};
    } catch {
      return {};
    }
  }

  private phoneRepos(): { repos?: Array<{ id: string; name: string }> } {
    const actions = this.deps.workspaceActions;
    if (!actions) return {};
    try {
      return { repos: actions.repos().slice(0, 30) };
    } catch {
      return {};
    }
  }

  phoneWorkspaces(): PhoneWorkspace[] {
    try {
      return (this.deps.newChat?.workspaces() ?? []).slice(0, PHONE_WORKSPACE_LIMIT).map((workspace) => ({
        id: workspace.id,
        label: `${workspace.repoName} · ${workspace.branch}`,
        defaultAgent: workspace.defaultAgent,
      }));
    } catch (error) {
      logger.debug("could not list workspaces for the phone", {
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /* ---------- bookkeeping ---------- */

  private createChannel(): RemoteConfig {
    const generated = generateChannel();
    const preferred = this.deps.preferredChannelId?.() ?? null;
    const channelId = preferred && /^[A-Za-z0-9_-]{22,64}$/.test(preferred) ? preferred : generated.channelId;
    const { key } = generated;
    this.config = { projectId: this.deps.projectId, channelId, key, devices: [] };
    this.save();
    return this.config;
  }

  private save(): void {
    if (!this.config) {
      return;
    }
    fs.mkdirSync(path.dirname(this.deps.configPath), { recursive: true });
    writeJsonAtomic(this.deps.configPath, this.config, { mode: 0o600, space: 2 });
  }

  log(device: string, outcome: RemoteActivity["outcome"], detail: string): void {
    this.activity.push({ at: new Date(this.now()).toISOString(), device, outcome, detail });
    if (this.activity.length > ACTIVITY_LIMIT) {
      this.activity.shift();
    }
    logger.info("remote command", { device, outcome, detail });
  }

  private macName(): string {
    return this.deps.macName ?? os.hostname().replace(/\.local$/, "");
  }
}

function readConfig(configPath: string): RemoteConfig | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8")) as RemoteConfig;
    return parsed.channelId && parsed.key ? { ...parsed, devices: parsed.devices ?? [] } : null;
  } catch {
    return null;
  }
}

/**
 * What differs between two snapshots *as the phone would draw them*. Not
 * lastActivityAt: a working chat bumps that constantly, and the phone redraws
 * ages from its own clock.
 */
export function snapshotSignature(snapshot: FleetSnapshot): string {
  return JSON.stringify(
    snapshot.active.map((session) => [
      session.key,
      session.state,
      session.title,
      session.detail,
      session.hostSessionId,
      session.nativeRequest?.id ?? null,
      session.workflow?.revision ?? null,
      session.workflowProgress ?? null,
    ]),
  );
}

/** When each working chat last moved: its steps on the phone's row follow it. */
export function stepsSignature(snapshot: FleetSnapshot): string {
  return JSON.stringify(
    snapshot.active
      .filter((session) => session.state === "working")
      .map((session) => [session.key, session.lastActivityAt]),
  );
}
