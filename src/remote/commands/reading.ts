// Reading a chat for the phone: the `diff`, `work`, `history`, `subagent` and `image` kinds.
// Bodies are the bridge's own methods moved verbatim (`this` is the bridge, typed as `PhoneHost`); a kind's guards
// and refusal sentences are unchanged. Must not be called except through the registry in remote-bridge.ts.
import type { WorkSteps } from "../../fleet/work-steps.js";
import { logger } from "../../utils/logger.js";
import type { WorkspaceDiff } from "../../fleet/diff-view.js";
import type { PhoneImageResult } from "../phone-image.js";
import { HISTORY_DELTA_CAP, HISTORY_DELTA_PAGE_MAX, historyDeltaDoc, readHistoryAfter } from "../history-delta.js";
import { parseCursor } from "../../fleet/transcript.js";
import { condenseHistoryPage, historyPageDoc } from "../live-turn.js";
import { subagentFeedDoc } from "../subagent-feed.js";
import { TASK_ID_PATTERN } from "../../fleet/subagent-activity.js";
import { workFolder } from "../../fleet/session-folder.js";
import {
  type RemoteConfig,
  type PairedDevice,
  type DiffCommand,
  type WorkCommand,
  type ImageCommand,
  MEDIA_TTL_MS,
  type HistoryCommand,
  type SubagentCommand,
  HISTORY_PAGE_MAX,
} from "../remote-bridge.js";
import { addonCall } from "./media.js";
import type { PhoneHost } from "./host.js";

const WORK_COMMAND_KEYS = new Set(["v", "kind", "sessionId", "messageId", "nonce", "expiresAt"]);
const SUBAGENT_COMMAND_KEYS = new Set(["v", "kind", "key", "taskId", "nonce", "expiresAt"]);

/**
 * What a chat changed, for the phone's diff view. Signature, freshness and
 * nonce have already held. The folder and base branch come from the Mac's
 * own snapshot of a chat the phone is shown, never from the phone.
 */
export async function handleDiff(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: DiffCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `diff: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  if (
    command.v !== 1 ||
    typeof command.sessionId !== "string" ||
    (command.file !== undefined && (!Number.isInteger(command.file) || command.file < 0))
  ) {
    return refuse("Not a request this Mac understands.");
  }
  const reader = this.deps.diff;
  if (!reader) {
    return refuse("This Mac can't show changes on a phone.");
  }
  const session = this.shownSession(command.sessionId);
  if (!session) {
    return refuse("That chat isn't on your phone any more.");
  }
  const folder = workFolder(session);
  if (!folder) {
    return refuse("This chat has no folder on the Mac to read.");
  }
  let summary: WorkspaceDiff | null;
  try {
    summary = await reader.readSummary(folder, session.baseRef);
  } catch {
    summary = null;
  }
  if (!summary) {
    return refuse("This Mac couldn't read that chat's changes.");
  }
  const result: Record<string, unknown> = { id, status: "sent", diff: summary };
  if (command.file !== undefined) {
    const file = summary.files[command.file];
    if (!file) {
      return refuse("That file isn't in the changes any more.");
    }
    let patch: string | null;
    try {
      patch = await reader.readFilePatch(folder, session.baseRef, file);
    } catch {
      patch = null;
    }
    result.patch = { index: command.file, path: file.path, text: patch ?? "" };
  }
  this.log(device.name, "sent", `changes of ${command.sessionId.slice(0, 8)}`);
  return { write: true, result };
}

/**
 * The steps behind a "Worked" row. Signature, freshness and nonce have already held. Exact keys; the chat
 * must be one the phone is shown (the Mac's own snapshot); verbose must be allowed on this Mac, since steps
 * are the same session content "Show thinking live" gates. The answer rides in the result, like a diff.
 */
export async function handleWork(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: WorkCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `work: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  if (
    !Object.keys(command).every((name) => WORK_COMMAND_KEYS.has(name)) ||
    command.v !== 1 ||
    typeof command.sessionId !== "string" ||
    typeof command.messageId !== "string" ||
    typeof parseCursor(command.messageId) !== "number"
  ) {
    return refuse("Not a request this Mac understands.");
  }
  const read = this.deps.replier.workBetween;
  if (!read || this.deps.verbose === false) {
    return refuse("This Mac isn't showing a chat's steps on a phone.");
  }
  if (!this.shownSession(command.sessionId)) {
    return refuse("That chat isn't on your phone any more.");
  }
  let work: WorkSteps | null;
  try {
    work = read.call(this.deps.replier, command.sessionId, command.messageId);
  } catch {
    return refuse("This Mac couldn't read that chat.");
  }
  if (!work) {
    return refuse("This Mac couldn't find that part of the chat.");
  }
  this.log(device.name, "sent", `steps in ${command.sessionId.slice(0, 8)}`);
  return { write: true, result: { id, status: "sent", work } };
}

/**
 * One page of a chat's earlier messages, written to a `live` document. Signature, freshness and nonce have
 * already held. Read-only, so no turn is matched; the key must be a Conductor chat the phone is shown
 * (the Mac's own snapshot, never the phone's copy). One page at a time per chat.
 */
export async function handleHistory(
  this: PhoneHost,
  config: RemoteConfig,
  device: PairedDevice,
  id: string,
  command: HistoryCommand,
  now: number,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `history: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  if (command.v !== 1 || typeof command.key !== "string" || command.key.length > 200) {
    return refuse("Not a request this Mac understands.");
  }
  if (command.before !== undefined && typeof command.before !== "string") {
    return refuse("Not a request this Mac understands.");
  }
  const before = parseCursor(command.before);
  if (before === "invalid") {
    return refuse("Not a request this Mac understands.");
  }
  if (command.after !== undefined) {
    const after = typeof command.after === "string" ? parseCursor(command.after) : "invalid";
    if (
      typeof after !== "number" ||
      command.before !== undefined ||
      !this.phoneCaps.includes(HISTORY_DELTA_CAP) ||
      (command.n !== undefined && (typeof command.n !== "number" || !Number.isFinite(command.n)))
    ) {
      return refuse("Not a request this Mac understands.");
    }
    return handleHistoryAfter.call(this, config, device, id, command.key, command.after, after, command.n, now);
  }
  if (command.n !== undefined && (typeof command.n !== "number" || !Number.isFinite(command.n))) {
    return refuse("Not a request this Mac understands.");
  }
  const wanted = Math.min(HISTORY_PAGE_MAX, Math.max(1, Math.floor(command.n ?? HISTORY_PAGE_MAX)));
  if (!this.deps.store.watch) {
    return refuse("This Mac can't send earlier messages to a phone.");
  }
  const watched = this.watchableSession(command.key)?.session;
  const readHistory = watched ? this.historyReader(watched) : null;
  if (!watched || !readHistory) {
    return refuse("That chat isn't on your phone any more.");
  }
  const conductorSessionId = this.handleOf(watched) ?? command.key;
  if (this.historyBusy.has(command.key)) {
    return refuse("Still reading this chat's earlier messages. Try again in a moment.");
  }
  this.historyBusy.add(command.key);
  try {
    // More raw messages than entries: a run of agent messages condenses to one entry.
    const page = readHistory(wanted * 5, before);
    const condensed = condenseHistoryPage(page.messages, wanted);
    const nextBefore = condensed.hasMore ? condensed.oldestCursor : (page.nextBefore ?? null);
    const doc = historyPageDoc(command.key, command.before ?? null);
    const path = this.channel(config, "live", doc);
    await this.deps.store.set(path, {
      box: this.sealForPhone(config, {
        v: 1,
        key: command.key,
        before: command.before ?? null,
        entries: condensed.entries,
        nextBefore,
        complete: nextBefore === null,
        seq: this.nextSeq(),
      }),
      at: this.now(),
    });
    this.rememberMedia([path], now + MEDIA_TTL_MS);
    this.log(device.name, "sent", `earlier messages of ${conductorSessionId.slice(0, 8)}`);
    return { write: true, result: { id, status: "sent", doc } };
  } catch (error) {
    logger.warn("history page failed", { error: error instanceof Error ? error.message : String(error) });
    return refuse("This Mac couldn't read that chat.");
  } finally {
    this.historyBusy.delete(command.key);
  }
}

/**
 * The delta of the history cache: what came after the cursor the phone holds, in `live/<handle>-ha<cursor>`.
 * Same guards as `handleHistory` (a chat the phone is shown, from the Mac's own snapshot; one read at a time).
 */
export async function handleHistoryAfter(
  this: PhoneHost,
  config: RemoteConfig,
  device: PairedDevice,
  id: string,
  key: string,
  afterRaw: string,
  after: number,
  n: number | undefined,
  now: number,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `history delta: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  if (!this.deps.store.watch) {
    return refuse("This Mac can't send earlier messages to a phone.");
  }
  const watched = this.watchableSession(key)?.session;
  const readHistory = watched ? this.historyReader(watched) : null;
  const handle = watched ? this.handleOf(watched) : null;
  if (!readHistory || !handle) {
    return refuse("That chat isn't on your phone any more.");
  }
  if (this.historyBusy.has(key)) {
    return refuse("Still reading this chat's messages. Try again in a moment.");
  }
  this.historyBusy.add(key);
  try {
    const delta = readHistoryAfter((limit, before) => readHistory(limit, before), after, n ?? HISTORY_DELTA_PAGE_MAX);
    const doc = historyDeltaDoc(key, afterRaw);
    const path = this.channel(config, "live", doc);
    await this.deps.store.set(path, {
      box: this.sealForPhone(config, {
        v: 1,
        key,
        after: afterRaw,
        entries: delta.entries,
        nextAfter: delta.nextAfter,
        reset: delta.reset,
        seq: this.nextSeq(),
      }),
      at: this.now(),
    });
    this.rememberMedia([path], now + MEDIA_TTL_MS);
    this.log(device.name, "sent", `new messages of ${handle.slice(0, 8)}`);
    return { write: true, result: { id, status: "sent", doc } };
  } catch (error) {
    logger.warn("history delta failed", { error: error instanceof Error ? error.message : String(error) });
    return refuse("This Mac couldn't read that chat.");
  } finally {
    this.historyBusy.delete(key);
  }
}

/**
 * Start, switch or stop the subagent feed. Signature, freshness and nonce have already held. Exact keys; the
 * key must be the chat this phone's presence says is open and one it may watch (an active Claude chat, from
 * the Mac's own snapshot); the task must be one of that chat's subagents as the Mac reads them now. Verbose
 * must be allowed on this Mac. Read-only: nothing is changed on the Mac, and the document is deleted when
 * the phone leaves.
 */
export function handleSubagent(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: SubagentCommand,
): { write: boolean; result: Record<string, unknown> } {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `subagent: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const understood =
    Object.keys(command).every((name) => SUBAGENT_COMMAND_KEYS.has(name)) &&
    command.v === 1 &&
    typeof command.key === "string" &&
    command.key.length <= 200 &&
    (command.taskId === null || (typeof command.taskId === "string" && TASK_ID_PATTERN.test(command.taskId)));
  if (!understood) {
    return refuse("Not a request this Mac understands.");
  }
  const feed = this.subagentFeed;
  if (!feed || this.deps.verbose === false) {
    return refuse("This Mac isn't showing duckling steps on a phone.");
  }
  if (command.taskId === null) {
    // Stopping is always allowed for the chat that started it, and harmless otherwise.
    if (feed.current()?.key === command.key) feed.watch(null);
    this.log(device.name, "sent", "subagent feed stopped");
    return { write: true, result: { id, status: "sent" } };
  }
  const found = this.watchableSession(command.key);
  if (!found?.active || command.key !== this.presenceWatching || !this.phoneOpen()) {
    return refuse("Open that chat first.");
  }
  if (!this.deps.subagentActivity?.(found.session, command.taskId, 1, 1)) {
    return refuse("That duckling isn't there any more.");
  }
  feed.watch({ key: command.key, taskId: command.taskId });
  this.log(device.name, "sent", `steps of a subagent of ${command.key.slice(-8)}`);
  return { write: true, result: { id, status: "sent", doc: subagentFeedDoc(command.key) } };
}

/**
 * An image the chat's agent showed. Signature, freshness and nonce have
 * already held. The source must be named in the chat's own messages (so a
 * phone cannot ask for any path it likes), and phone-image.ts then keeps it
 * inside the chat's workspace, an image, and shrunk.
 */
export async function handleImage(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: ImageCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `image: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  if (
    command.v !== 1 ||
    typeof command.source !== "string" ||
    !command.source.trim() ||
    command.source.length > 2_000
  ) {
    return refuse("Not a request this Mac understands.");
  }
  const read = this.deps.image;
  if (!read) {
    return refuse("This Mac can't send images to a phone.");
  }
  // A command carrying an add-on's own keys (a film's id) is the add-on's to name the folder for.
  const claimed = this.deps.addonPhone?.image(
    command as unknown as Record<string, unknown>,
    addonCall.call(this, device, this.now()),
  );
  if (claimed) {
    return handleAddonImage.call(this, device, id, command, claimed, read);
  }
  if (typeof command.sessionId !== "string") {
    return refuse("Not a request this Mac understands.");
  }
  const session = this.shownSession(command.sessionId);
  if (!session) {
    return refuse("That chat isn't on your phone any more.");
  }
  // Kept inside the workspace, not where the agent is now: an agent that `cd`s into a subfolder still shows images
  // from elsewhere in its workspace (`.context/…` at the top, most often). A relative path is the agent's own, so it
  // resolves from its current folder.
  const cwd = session.cwd ?? session.workspaceRoot;
  const root = workFolder(session);
  if (!cwd || !root) {
    return refuse("This chat has no folder on the Mac to read.");
  }
  const replier = this.deps.replier;
  const texts = [
    replier.lastTurnText(command.sessionId) ?? "",
    ...(replier.transcript?.(command.sessionId, 200).messages.map((message) => message.text) ?? []),
  ];
  // Conductor writes its own attachments url-encoded (`@⟦name⟧(.context%2Fattachments%2F…)`).
  const encodedSource = encodeURIComponent(command.source);
  if (!texts.some((text) => text.includes(command.source) || text.includes(encodedSource))) {
    return refuse("That image isn't in this chat.");
  }
  let outcome: PhoneImageResult;
  try {
    outcome = await read(command.source, cwd, root);
  } catch {
    outcome = { ok: false, reason: "Your Mac couldn't read that image." };
  }
  if (!outcome.ok) {
    return refuse(outcome.reason);
  }
  this.log(device.name, "sent", `an image from ${command.sessionId.slice(0, 8)}`);
  return { write: true, result: { id, status: "sent", image: outcome.image } };
}

/** A picture an add-on's card names: the add-on says which folder it may be read from, core reads it inside. */
export async function handleAddonImage(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: ImageCommand,
  claimed: { projectDir: string } | { refuse: string },
  read: (source: string, cwd: string) => Promise<PhoneImageResult>,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `image: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  if ("refuse" in claimed) {
    return refuse(claimed.refuse);
  }
  let outcome: PhoneImageResult;
  try {
    outcome = await read(command.source, claimed.projectDir);
  } catch {
    outcome = { ok: false, reason: "Your Mac couldn't read that image." };
  }
  if (!outcome.ok) {
    return refuse(outcome.reason);
  }
  this.log(device.name, "sent", "a picture from an add-on's card");
  return { write: true, result: { id, status: "sent", image: outcome.image } };
}
