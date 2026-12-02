// The phone command shapes (what a signed message may carry, per kind), the config on disk and the small readers
// the bridge is given. Types and constants only: nothing here reads, writes or sends.
import {
  LID_ACTION_KEYS,
  OPEN_ACTION_KEYS,
  type AwakeMode,
  type LidActionSettings,
  type OpenActionSettings,
} from "../machine/lid-actions.js";
import type { FleetSnapshot } from "../fleet/fleet-monitor.js";
import { type NewChatAgent } from "../fleet/chat-starter.js";
import type { QueueAction, ReplyMode } from "../fleet/reply-types.js";
import type { DiffFile, WorkspaceDiff } from "../fleet/diff-view.js";
import type { FleetSession } from "../fleet/types.js";
import type { AddonCommandHandler, AddonPhoneCall, PhoneMediaResult } from "../addons.js";
import { type WorkSplit } from "../fleet/work-split.js";
import { type PhoneDuckPlace } from "./native-phone.js";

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
 * A signed change to the Mac's awake session (machine/awake-session.ts): `on`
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
 * A signed change to what the Mac does during an awake session (machine/lid-actions.ts): with `mode`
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
 * (machine/mac-controls.ts): volume, mute, brightness, fans, screen off.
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
 * A signed ask for detailed usage (usage/usage-stats.ts) over one range. It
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

/** One start per device in this window: a stolen phone cannot fan out agents. */
export const START_MIN_GAP_MS = 15_000;
/** A phone-chosen message id: what Conductor accepts, in the one spelling the phone sends. */
export const MESSAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
