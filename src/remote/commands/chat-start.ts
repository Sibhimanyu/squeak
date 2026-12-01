// Starting a chat and a Squeak chat's own requests: the `start` and `native` kinds.
// Bodies are the bridge's own methods moved verbatim (`this` is the bridge, typed as `PhoneHost`); a kind's guards
// and refusal sentences are unchanged. Must not be called except through the registry in remote-bridge.ts.
import { NEW_CHAT_MAX_TEXT, checkChatModel, type NewChatWorkspace } from "../../fleet/new-chat.js";
import { type StartChatOutcome } from "../../fleet/chat-starter.js";
import { PHONE_WORKSPACE_LIMIT } from "../phone-view.js";
import type { ChatModel } from "../../fleet/chat-models.js";
import { checkWorkSplit, describeSplit } from "../../fleet/work-split.js";
import { checkAnswers, NATIVE_PERMISSION_MODES, type RemoteNative } from "../../fleet/native-phone.js";
import { NativeHostError } from "../../native/client.js";
import { type PairedDevice, type StartCommand, START_MIN_GAP_MS } from "../remote-bridge.js";
import type { PhoneHost } from "./host.js";

/** The longest note a phone may send with a No to a Squeak chat's request. */
const NATIVE_MESSAGE_MAX = 500;

/**
 * A new chat. Everything above (signature, freshness, nonce) has already
 * held. There is no turn to match, so the guards are the workspace (looked up
 * again in the registry, never taken from the phone's copy), the text, the
 * agent and a per-device rate limit.
 */
export async function handleStart(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: StartCommand,
  now: number,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `new chat: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const starter = this.deps.newChat;
  if (!starter) {
    return refuse("This Mac can't start chats from a phone.");
  }
  if (
    command.v !== 1 ||
    typeof command.workspaceId !== "string" ||
    typeof command.text !== "string" ||
    (command.agent !== "claude" && command.agent !== "codex")
  ) {
    return refuse("Not a request this Mac understands.");
  }
  const text = command.text.trim();
  if (!text) {
    return refuse("Write a first message.");
  }
  if (text.length > NEW_CHAT_MAX_TEXT) {
    return refuse(`That message is too long (limit ${NEW_CHAT_MAX_TEXT} characters).`);
  }
  let offered: NewChatWorkspace[];
  try {
    offered = starter.workspaces().slice(0, PHONE_WORKSPACE_LIMIT);
  } catch {
    return refuse("This Mac couldn't read its workspaces.");
  }
  const workspace = offered.find((candidate) => candidate.id === command.workspaceId);
  if (!workspace) {
    return refuse("That workspace isn't available any more. Pick another.");
  }
  // A model and level the phone chose must be ones this Mac offers for that agent, checked again here.
  let chosenModel: { model?: string; thinking?: string } = {};
  if (command.model !== undefined || command.thinking !== undefined) {
    let models: ChatModel[];
    try {
      models = starter.models?.() ?? [];
    } catch {
      models = [];
    }
    const checked = checkChatModel(models, command.agent, command.model, command.thinking);
    if (!checked.ok) {
      return refuse(checked.reason);
    }
    chosenModel = {
      ...(checked.model ? { model: checked.model } : {}),
      ...(checked.thinking ? { thinking: checked.thinking } : {}),
    };
  }
  const checkedSplit = checkWorkSplit(command.agent, command.split);
  if (!checkedSplit.ok) {
    return refuse(checkedSplit.reason);
  }
  const split = checkedSplit.split;
  const last = this.lastStartAt.get(device.id);
  if (last !== undefined && now - last < START_MIN_GAP_MS) {
    return refuse("You just started a chat. Wait a few seconds and try again.");
  }
  this.lastStartAt.set(device.id, now);
  let outcome: StartChatOutcome;
  try {
    outcome = await starter.start({
      workspaceId: workspace.id,
      agent: command.agent,
      text,
      ...chosenModel,
      ...(split ? { split } : {}),
    });
  } catch (error) {
    outcome = { ok: false, reason: error instanceof Error ? error.message : "The chat could not be started." };
  }
  if (!outcome.ok) {
    this.log(device.name, "refused", `new chat in ${workspace.repoName} failed: ${outcome.reason}`);
    return { write: true, result: { id, status: "refused", reason: outcome.reason } };
  }
  const how = describeSplit(split);
  this.log(
    device.name,
    "sent",
    `new ${command.agent} chat in ${workspace.repoName} · ${workspace.branch}${how ? ` (${how})` : ""}`,
  );
  return { write: true, result: { id, status: "sent", sessionId: outcome.sessionId } };
}

/**
 * Squeak's own chats from the phone. Signature, freshness and nonce have already held. `respond` is matched
 * against the session host's CURRENT open request for a chat the phone is shown (the Mac's snapshot names the
 * chat, never the phone's copy), so a stale tap never answers a newer request. `start` needs a project and
 * workspace this Mac lists, a model it offers, and no bypassPermissions unless the Mac allows it.
 */
export async function handleNative(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: Record<string, unknown>,
  now: number,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `native chat: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const native = this.deps.native;
  if (!native) {
    return refuse("This Mac can't take Squeak chat actions from a phone.");
  }
  const text = (value: unknown, max: number): string | null =>
    typeof value === "string" && value.trim().length > 0 && value.length <= max ? value : null;
  if (command.v !== 1) {
    return refuse("Not a request this Mac understands.");
  }
  if (command.action === "respond") {
    const sessionKey = text(command.sessionKey, 200);
    const requestId = text(command.requestId, 100);
    if (
      !sessionKey ||
      !requestId ||
      (command.decision !== "allow" && command.decision !== "deny") ||
      (command.scope !== undefined && command.scope !== "session") ||
      (command.message !== undefined && text(command.message, NATIVE_MESSAGE_MAX) === null)
    ) {
      return refuse("Not a request this Mac understands.");
    }
    const shown = this.deps.snapshot().active.find((candidate) => candidate.key === sessionKey);
    if (!shown || shown.origin !== "squeak" || !shown.sourceId) {
      return refuse("That chat isn't on your phone any more.");
    }
    let open: Awaited<ReturnType<RemoteNative["currentRequest"]>>;
    try {
      open = await native.currentRequest(shown.sourceId);
    } catch (error) {
      return refuse(
        error instanceof NativeHostError ? error.message : "This Mac couldn't reach Squeak's session host.",
      );
    }
    if (!open || open.id !== requestId) {
      return refuse("That request was already answered.");
    }
    const body: Parameters<RemoteNative["respond"]>[1] = { decision: command.decision };
    if (command.scope === "session") {
      if (command.decision !== "allow" || open.kind === "plan" || open.kind === "question") {
        return refuse("Only a tool, command or file approval can be allowed for the chat.");
      }
      body.scope = "session";
    }
    if (command.message !== undefined) {
      if (command.decision !== "deny") {
        return refuse("A note goes only with a No.");
      }
      body.message = command.message as string;
    }
    if (command.answers !== undefined) {
      if (open.kind !== "question" || command.decision !== "allow") {
        return refuse("Not a request this Mac understands.");
      }
      const checked = checkAnswers(open.payload, command.answers);
      if (!checked.ok) {
        return refuse("That isn't one of the options the agent offered.");
      }
      body.answers = checked.answers;
    } else if (open.kind === "question" && command.decision === "allow") {
      return refuse("Pick one of the agent's options.");
    }
    try {
      await native.respond(requestId, body);
    } catch (error) {
      if (error instanceof NativeHostError && error.kind === "http" && (error.status === 404 || error.status === 409)) {
        return refuse("That request was already answered.");
      }
      return refuse(error instanceof NativeHostError ? error.message : "The answer could not be sent.");
    }
    this.log(device.name, "sent", `${command.decision} for a ${open.kind} request`);
    this.nudgePublish(1_000);
    return { write: true, result: { id, status: "sent" } };
  }
  if (command.action === "start") {
    const prompt = typeof command.text === "string" ? command.text.trim() : "";
    if (
      typeof command.projectId !== "string" ||
      (command.agent !== "claude" && command.agent !== "codex") ||
      (command.where !== "newWorkspace" && command.where !== "workspace" && command.where !== "folder") ||
      (command.workspaceId !== undefined && typeof command.workspaceId !== "string") ||
      typeof command.model !== "string" ||
      (command.effort !== undefined && typeof command.effort !== "string") ||
      typeof command.permissionMode !== "string" ||
      typeof command.text !== "string"
    ) {
      return refuse("Not a request this Mac understands.");
    }
    if (!prompt) {
      return refuse("Write a first message.");
    }
    if (prompt.length > NEW_CHAT_MAX_TEXT) {
      return refuse(`That message is too long (limit ${NEW_CHAT_MAX_TEXT} characters).`);
    }
    let projects: ReturnType<RemoteNative["projects"]>;
    try {
      projects = native.projects();
    } catch {
      projects = [];
    }
    const project = projects.find((candidate) => candidate.id === command.projectId);
    if (!project) {
      return refuse("That project isn't available any more. Pick another.");
    }
    let cwd = project.rootPath;
    if (command.where === "workspace") {
      const folder = typeof command.workspaceId === "string" ? project.paths.get(command.workspaceId) : undefined;
      if (!folder) {
        return refuse("That workspace isn't available any more. Pick another.");
      }
      cwd = folder;
    } else if (command.workspaceId !== undefined) {
      return refuse("Not a request this Mac understands.");
    }
    const mode = command.permissionMode;
    if (mode === "bypassPermissions") {
      if (!native.allowBypass()) {
        return refuse("This Mac doesn't let a phone start a chat that skips approvals.");
      }
    } else if (!(NATIVE_PERMISSION_MODES as readonly string[]).includes(mode)) {
      return refuse("That isn't a permission mode this Mac offers.");
    }
    let models: ChatModel[];
    try {
      models = native.models();
    } catch {
      models = [];
    }
    const checked = checkChatModel(models, command.agent, command.model, command.effort);
    if (!checked.ok) {
      return refuse(checked.reason);
    }
    const last = this.lastStartAt.get(device.id);
    if (last !== undefined && now - last < START_MIN_GAP_MS) {
      return refuse("You just started a chat. Wait a few seconds and try again.");
    }
    this.lastStartAt.set(device.id, now);
    let started: { id: string };
    try {
      started = await native.start({
        projectId: project.id,
        where: command.where,
        ...(command.where === "workspace" ? { workspaceId: command.workspaceId as string } : {}),
        agent: command.agent,
        model: command.model,
        ...(checked.thinking ? { effort: checked.thinking } : {}),
        permissionMode: mode,
        text: prompt,
        cwd,
      });
    } catch (error) {
      const reason = error instanceof NativeHostError ? error.message : "The chat could not be started.";
      this.log(device.name, "refused", `new Squeak chat in ${project.name} failed: ${reason}`);
      return { write: true, result: { id, status: "refused", reason } };
    }
    this.log(device.name, "sent", `new Squeak ${command.agent} chat in ${project.name}`);
    this.nudgePublish(1_000);
    return { write: true, result: { id, status: "sent", sessionKey: `squeak-native:${started.id}` } };
  }
  return refuse("Not a request this Mac understands.");
}
