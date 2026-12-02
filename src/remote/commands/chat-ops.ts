// Acting on one chat: the `queue`, `stop`, `attach`, `workspace`, `setup`, `rename`, `close` and `archive` kinds.
// Bodies are the bridge's own methods moved verbatim (`this` is the bridge, typed as `PhoneHost`); a kind's guards
// and refusal sentences are unchanged. Must not be called except through the registry in remote-bridge.ts.
import { replyMatchesTurn } from "../../channels/chat-route.js";
import { logger } from "../../utils/logger.js";
import type { QueueItem } from "../../fleet/reply-types.js";
import { resolveSetup } from "../../fleet/chat-setup.js";
import type { ChatModel } from "../../fleet/chat-models.js";
import { workFolder } from "../../fleet/session-folder.js";
import {
  type PairedDevice,
  type StopCommand,
  type AttachCommand,
  type WorkspaceCommand,
  type SetupCommand,
  type RenameCommand,
  type CloseCommand,
  type ArchiveCommand,
  RENAME_MAX_CHARS,
  type QueueCommand,
} from "../remote-types.js";
import { MESSAGE_ID } from "../remote-types.js";
import type { PhoneHost } from "./host.js";

/** A photo is a few chunks, and a message a few photos: this many chunks a minute, per phone. */
const ATTACH_CHUNKS_PER_MINUTE = 40;

/**
 * Steer or delete a queued message. Signature, freshness and nonce have
 * already held. The chat must be one the phone is shown (looked up in the
 * Mac's own snapshot, never the phone's copy), and the message must still
 * be in Conductor's queue as the Mac reads it now.
 */
export async function handleQueue(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: QueueCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `queued message: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  if (
    command.v !== 1 ||
    typeof command.sessionId !== "string" ||
    typeof command.messageId !== "string" ||
    !MESSAGE_ID.test(command.messageId) ||
    (command.action !== "promote" && command.action !== "cancel")
  ) {
    return refuse("Not a request this Mac understands.");
  }
  if (!this.phoneShows(command.sessionId)) {
    return refuse("That chat isn't on your phone any more.");
  }
  const replier = this.deps.replier;
  if (!replier.queue || !replier.queueAction) {
    return refuse("This Mac can't change queued messages.");
  }
  let queue: QueueItem[] | null;
  try {
    queue = await replier.queue(command.sessionId);
  } catch {
    queue = null;
  }
  if (!queue) {
    return refuse("This Mac can't read that chat's queue right now.");
  }
  if (!queue.some((item) => item.id === command.messageId)) {
    return refuse("That message already went to the agent.");
  }
  let outcome: { ok: true } | { ok: false; reason: string };
  try {
    outcome = await replier.queueAction(command.sessionId, command.messageId, command.action);
  } catch (error) {
    outcome = { ok: false, reason: error instanceof Error ? error.message : "The change could not be made." };
  }
  if (!outcome.ok) {
    this.log(device.name, "refused", `queued message: ${outcome.reason}`);
    return { write: true, result: { id, status: "refused", reason: outcome.reason } };
  }
  this.log(
    device.name,
    "sent",
    `${command.action === "promote" ? "steered in" : "deleted"} a queued message in ${command.sessionId.slice(0, 8)}`,
  );
  return { write: true, result: { id, status: "sent" } };
}

/**
 * Stop a working chat. Signature, freshness and nonce have already held. The
 * chat must be one the phone is shown, and still on the turn the phone saw
 * working (the same turn rule as a reply); the replier refuses anything not
 * working by Conductor's own word.
 */
export async function handleStop(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: StopCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `stop: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  // The phone leaves out a turn it does not know, rather than sending null.
  const turn = command.answersTurn ?? null;
  if (command.v !== 1 || typeof command.sessionId !== "string" || (turn !== null && typeof turn !== "string")) {
    return refuse("Not a request this Mac understands.");
  }
  if (!this.phoneShows(command.sessionId)) {
    return refuse("That chat isn't on your phone any more.");
  }
  const replier = this.deps.replier;
  if (!replier.stopTurn) {
    return refuse("This Mac can't stop an agent from a phone.");
  }
  if (!replyMatchesTurn(replier, command.sessionId, turn, "id")) {
    return refuse("That turn already ended.");
  }
  let outcome: { ok: true } | { ok: false; reason: string };
  try {
    outcome = await replier.stopTurn(command.sessionId);
  } catch (error) {
    outcome = { ok: false, reason: error instanceof Error ? error.message : "The agent could not be stopped." };
  }
  if (!outcome.ok) {
    this.log(device.name, "refused", `stop: ${outcome.reason}`);
    return { write: true, result: { id, status: "refused", reason: outcome.reason } };
  }
  this.log(device.name, "sent", `stopped ${command.sessionId.slice(0, 8)}`);
  return { write: true, result: { id, status: "sent" } };
}

/** One chunk of a photo. Signature, freshness and nonce have already held. */
export async function handleAttach(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: AttachCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `photo: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const forSession = typeof command.sessionId === "string";
  const forWorkspace = typeof command.workspaceId === "string";
  if (command.v !== 1 || forSession === forWorkspace || typeof command.uploadId !== "string") {
    return refuse("Not a photo this Mac understands.");
  }
  // A phone cannot flood the disk or the line: a few photos a minute.
  const now = this.now();
  const recent = (this.attachTimes.get(device.id) ?? []).filter((at) => now - at < 60_000);
  if (recent.length >= ATTACH_CHUNKS_PER_MINUTE) {
    return refuse("Too many photos at once. Wait a moment and try again.");
  }
  this.attachTimes.set(device.id, [...recent, now]);
  // Where it goes is the Mac's own record of the chat's or workspace's folder, never anything the phone said.
  let dir: string | null;
  if (forSession) {
    const session = this.shownSession(command.sessionId as string);
    // The workspace's top, where Conductor puts its own attachments and their relative path points: under a subfolder
    // the agent cd'd into, `.context/` is not ignored by git, and the photo could be committed.
    dir = session && session.closed !== true ? workFolder(session) : null;
  } else {
    try {
      dir = this.deps.newChat?.workspaces().find((candidate) => candidate.id === command.workspaceId)?.path ?? null;
    } catch {
      dir = null;
    }
  }
  if (!dir) {
    return refuse("This Mac can't put a photo in that chat's folder.");
  }
  const outcome = this.attachments.accept(dir, {
    uploadId: command.uploadId,
    index: command.index,
    total: command.total,
    data: command.data,
  });
  if (!outcome.ok) {
    return refuse(outcome.reason);
  }
  if (outcome.done) {
    this.log(device.name, "sent", "saved a photo");
    return { write: true, result: { id, status: "sent", ref: outcome.ref } };
  }
  return { write: true, result: { id, status: "sent" } };
}

/**
 * A workspace action. Signature, freshness and nonce have already held. Archive names a workspace the phone is
 * shown (in its New chat list, or holding a chat it shows); create names a repository the Mac lists; a PR
 * prompt goes to a resting Conductor chat the phone shows, on the turn it saw, through the same replier as a
 * reply. The checks on the workspace itself (no chat working, nothing uncommitted) are the action's own.
 */
export async function handleWorkspace(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: WorkspaceCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `workspace: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const actions = this.deps.workspaceActions;
  if (command.v !== 1 || !["archive", "create", "createPr"].includes(command.action)) {
    return refuse("Not a request this Mac understands.");
  }
  if (!actions) return refuse("This Mac can't do that from a phone.");
  if (command.action === "create") {
    if (typeof command.repoId !== "string") return refuse("Not a request this Mac understands.");
    if (!actions.repos().some((repo) => repo.id === command.repoId)) {
      return refuse("That repository isn't in Conductor any more.");
    }
    const outcome = await actions.create(command.repoId).catch((error: unknown) => ({
      ok: false as const,
      reason: error instanceof Error ? error.message : "Conductor didn't make the workspace.",
    }));
    if (!outcome.ok) return refuse(outcome.reason);
    this.log(device.name, "sent", "made a workspace");
    this.nudgePublish(500);
    return {
      write: true,
      result: { id, status: "sent", ...(outcome.workspaceId ? { workspaceId: outcome.workspaceId } : {}) },
    };
  }
  if (command.action === "archive") {
    const workspaceId = command.workspaceId;
    if (typeof workspaceId !== "string") return refuse("Not a request this Mac understands.");
    const snapshot = this.deps.snapshot();
    const shown =
      this.phoneWorkspaces().some((workspace) => workspace.id === workspaceId) ||
      snapshot.active.some((session) => session.hostWorkspaceId === workspaceId);
    if (!shown) return refuse("That workspace isn't on your phone any more.");
    const outcome = await actions.archive(workspaceId).catch((error: unknown) => ({
      ok: false as const,
      reason: error instanceof Error ? error.message : "Conductor didn't archive it.",
    }));
    if (!outcome.ok) return refuse(outcome.reason);
    this.log(device.name, "sent", `archived ${workspaceId.slice(0, 8)}`);
    this.nudgePublish(500);
    return { write: true, result: { id, status: "sent" } };
  }
  // createPr
  const turn = command.answersTurn ?? null;
  if (typeof command.sessionId !== "string" || (turn !== null && typeof turn !== "string")) {
    return refuse("Not a request this Mac understands.");
  }
  const session = this.shownSession(command.sessionId);
  if (!session || session.closed === true || !session.hostWorkspaceId) {
    return refuse("That chat isn't on your phone any more.");
  }
  if (["working", "awaiting_approval", "awaiting_input"].includes(session.state)) {
    return refuse("The agent is mid-turn. Ask for the PR once it has finished.");
  }
  if (!replyMatchesTurn(this.deps.replier, command.sessionId, turn, "id")) {
    return refuse("That chat has moved on since your phone last looked. Check it and try again.");
  }
  const text = actions.prPrompt(session.hostWorkspaceId);
  if (!text) return refuse("That workspace isn't in Conductor any more.");
  const outcome = await this.deps.replier.send(command.sessionId, text, (message) => {
    this.log(device.name, "refused", `the PR request failed: ${message}`);
  });
  if (outcome.status === "refused") return refuse(outcome.reason);
  if (outcome.status === "unconfirmed") {
    this.log(device.name, "refused", `unconfirmed: ${outcome.reason}`);
    return { write: true, result: { id, status: "unconfirmed", reason: outcome.reason } };
  }
  this.log(device.name, "sent", `asked ${command.sessionId.slice(0, 8)} for a PR`);
  return { write: true, result: { id, status: "sent", via: outcome.via } };
}

/**
 * A new model, thinking level or fast mode for a chat. Signature, freshness and nonce have already held.
 * The model must be one this Mac offers for the chat's own agent, read again now, never the phone's list.
 */
export async function handleSetup(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: SetupCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `setup: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  if (command.v !== 1 || typeof command.sessionId !== "string") {
    return refuse("Not a request this Mac understands.");
  }
  const replier = this.deps.replier;
  if (!replier.setSetup) {
    return refuse("This Mac can't change a chat's model from a phone.");
  }
  const session = this.shownSession(command.sessionId);
  if (!session || session.closed === true) {
    return refuse("That chat isn't on your phone any more.");
  }
  let models: ChatModel[];
  try {
    models = this.deps.newChat?.models?.() ?? [];
  } catch {
    models = [];
  }
  const setup = resolveSetup(models, session, command);
  if (!setup.ok) return refuse(setup.reason);
  let outcome: { ok: true } | { ok: false; reason: string };
  try {
    outcome = await replier.setSetup(command.sessionId, {
      model: setup.model,
      ...(setup.thinkingLevel ? { thinkingLevel: setup.thinkingLevel } : {}),
      fastMode: setup.fastMode,
    });
  } catch (error) {
    outcome = { ok: false, reason: error instanceof Error ? error.message : "Conductor didn't take that change." };
  }
  if (!outcome.ok) {
    this.log(device.name, "refused", `setup: ${outcome.reason}`);
    return { write: true, result: { id, status: "refused", reason: outcome.reason } };
  }
  this.log(device.name, "sent", `${command.sessionId.slice(0, 8)} now runs ${setup.label}`);
  this.nudgePublish(1_000);
  return { write: true, result: { id, status: "sent" } };
}

/** A new name for a chat. Signature, freshness and nonce have already held. */
export async function handleRename(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: RenameCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `rename: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  if (command.v !== 1 || typeof command.sessionId !== "string" || typeof command.title !== "string") {
    return refuse("Not a request this Mac understands.");
  }
  // One plain line: control characters become spaces, runs of space collapse, and it is not empty.
  const title = [...command.title]
    .map((char) => (char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? " " : char))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  if (title.length === 0 || title.length > RENAME_MAX_CHARS) {
    return refuse(`A name is 1 to ${RENAME_MAX_CHARS} characters.`);
  }
  const renamer = this.deps.renamer;
  if (!renamer) {
    return refuse("This Mac can't rename a chat from a phone.");
  }
  if (!this.phoneShows(command.sessionId)) {
    return refuse("That chat isn't on your phone any more.");
  }
  let renamed = false;
  try {
    renamed = renamer.rename(command.sessionId, title);
  } catch (error) {
    logger.debug("could not rename a chat", { error: error instanceof Error ? error.message : String(error) });
  }
  if (!renamed) {
    return refuse("Conductor didn't take the new name.");
  }
  this.log(device.name, "sent", `renamed ${command.sessionId.slice(0, 8)}`);
  this.nudgePublish(1_000);
  return { write: true, result: { id, status: "sent" } };
}

/** Closes a chat's tab in Conductor. Signature, freshness and nonce have already held. */
export async function handleClose(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: CloseCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `close: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  if (command.v !== 1 || typeof command.sessionId !== "string") {
    return refuse("Not a request this Mac understands.");
  }
  const closer = this.deps.closer;
  if (!closer) {
    return refuse("This Mac can't close a chat from a phone.");
  }
  if (!this.phoneShows(command.sessionId)) {
    return refuse("That chat isn't on your phone any more.");
  }
  let outcome: "closed" | "busy" | "missing" = "missing";
  try {
    outcome = await closer.close(command.sessionId);
  } catch (error) {
    logger.debug("could not close a chat", { error: error instanceof Error ? error.message : String(error) });
  }
  if (outcome === "busy") {
    return refuse("That chat is running or waiting on you. Close it once it has finished.");
  }
  if (outcome !== "closed") {
    return refuse("Conductor didn't close it.");
  }
  this.log(device.name, "sent", `closed ${command.sessionId.slice(0, 8)}`);
  this.nudgePublish(1_000);
  return { write: true, result: { id, status: "sent" } };
}

/**
 * Archives or unarchives a chat in Squeak (hidden in Squeak only). Signature, freshness and nonce have already held.
 * Strict shape; the chat is resolved on the Mac from what the phone is shown (an unarchive, from the archived list),
 * never from a key the phone made up.
 */
export async function handleArchive(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: ArchiveCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `archive: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const allowed = new Set(["v", "kind", "sessionId", "archived", "nonce", "expiresAt"]);
  if (
    command.v !== 1 ||
    typeof command.sessionId !== "string" ||
    typeof command.archived !== "boolean" ||
    Object.keys(command).some((key) => !allowed.has(key))
  ) {
    return refuse("Not a request this Mac understands.");
  }
  const archiver = this.deps.archiver;
  if (!archiver) return refuse("This Mac can't archive a chat from a phone.");
  const snapshot = this.deps.snapshot();
  const target = command.archived
    ? this.phoneShows(command.sessionId)
      ? [...snapshot.active, ...snapshot.sessions].find((session) => this.namesSession(session, command.sessionId))
      : undefined
    : snapshot.sessions.find(
        (session) => session.archivedAt !== undefined && this.namesSession(session, command.sessionId),
      );
  if (!target) return refuse("That chat isn't on your phone any more.");
  let outcome: { ok: true } | { ok: false; reason: string };
  try {
    outcome = await archiver.archive(target.key, command.archived);
  } catch (error) {
    logger.debug("could not archive a chat", { error: error instanceof Error ? error.message : String(error) });
    outcome = { ok: false, reason: "The Mac didn't take that change." };
  }
  if (!outcome.ok) return refuse(outcome.reason);
  this.log(device.name, "sent", `${command.archived ? "archived" : "unarchived"} ${command.sessionId.slice(0, 8)}`);
  this.nudgePublish(500);
  return { write: true, result: { id, status: "sent" } };
}
