// The Mac's settings pages and account: hotspot, awake, lid, controls, usage, stats, notify, send default, Claude accounts, channels, presets, voice, Telegram photo, account link, and `answer`.
// Bodies are the bridge's own methods moved verbatim (`this` is the bridge, typed as `PhoneHost`); a kind's guards
// and refusal sentences are unchanged. Must not be called except through the registry in remote-bridge.ts.
import { parsePinAction } from "../../voice/relay-protocol.js";
import { readControlChange } from "../../machine/mac-controls.js";
import { runAnswerCommand } from "../../fleet/answer-command.js";
import type { AnswerCommand } from "../../fleet/answer-command.js";
import {
  type RemoteConfig,
  type PairedDevice,
  type UsageCommand,
  type AwakeCommand,
  type LidActionsCommand,
  type ControlsCommand,
  type StatsCommand,
  readLidActionsChange,
} from "../remote-types.js";
import type { PhoneHost } from "./host.js";

/**
 * Hotspot failover from the phone: set it up (name, password, on/off),
 * switch the Mac to the hotspot now, or back to its usual Wi-Fi.
 * Signature, freshness and nonce have already held; the shape is checked
 * again in machine/hotspot.ts. The password goes to the Mac's Keychain and
 * nowhere else, never into a result or the phone's view.
 */
export async function handleHotspot(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: Record<string, unknown>,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `hotspot: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const hotspot = this.deps.hotspot;
  if (!hotspot) {
    return refuse("This Mac can't use a hotspot from a phone.");
  }
  if (command.v !== 1) {
    return refuse("Not a request this Mac understands.");
  }
  const { action, ssid, password, enabled } = command;
  const outcome = await hotspot.apply({ action, ssid, password, enabled });
  if (!outcome.ok) {
    return refuse(outcome.reason);
  }
  this.nudgePublish(0);
  this.log(device.name, "sent", `hotspot ${String(action)}`);
  return { write: true, result: { id, status: "sent" } };
}

/**
 * A change to what a closed lid does. Signature, freshness and nonce have
 * already held; the payload is checked strictly here (known keys, booleans)
 * and applied through the same awake entry the Mac app's control route uses.
 */
export async function handleLidActions(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: LidActionsCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string, log = reason) => {
    this.log(device.name, "rejected", `lid actions: ${log}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const awake = this.deps.awake;
  if (!awake?.lidActions || command.v !== 1) {
    return refuse("This Mac can't change its lid settings from a phone.", "not available");
  }
  if (command.mode !== undefined && command.mode !== "open" && command.mode !== "closed") {
    return refuse("Not a lid setting this Mac understands.", "bad mode");
  }
  const mode = command.mode ?? "closed";
  if (mode === "open" && !awake.openActions) {
    return refuse("This Mac has no lid-open settings yet. Update Squeak on it.", "no open mode");
  }
  const change = readLidActionsChange(command.settings, mode);
  if (!change) {
    return refuse("Not a lid setting this Mac understands.", "bad settings");
  }
  const outcome = await awake.apply({ action: "lid-actions", mode, settings: change });
  if (!outcome.ok) {
    return refuse(outcome.reason);
  }
  this.nudgePublish(0);
  this.log(device.name, "sent", `${mode === "open" ? "lid-open" : "lid"} actions ${Object.keys(change).join(", ")}`);
  return { write: true, result: { id, status: "sent" } };
}

/** Detailed usage for one range, answered in the result. Signature, freshness and nonce have already held. */
export async function handleStats(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: StatsCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string, log = reason) => {
    this.log(device.name, "rejected", `stats: ${log}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  if (!this.deps.stats || command.v !== 1) return refuse("This Mac can't show detailed usage.", "not available");
  const range = command.range;
  if (range !== "7d" && range !== "30d" && range !== "all")
    return refuse("Not a range this Mac understands.", "bad range");
  const agent = command.agent;
  if (agent !== undefined && agent !== "claude" && agent !== "codex") {
    return refuse("Not an agent this Mac understands.", "bad agent");
  }
  try {
    const stats = await this.deps.stats(range, agent);
    this.log(device.name, "sent", `stats ${range}`);
    return { write: true, result: { id, status: "sent", stats } };
  } catch {
    return refuse("Your Mac couldn't read its usage just now.", "failed");
  }
}

/**
 * A change to what Telegram or Cliq may push: `{ v: 1, kind: "notify", channel, change: { <one key>: value } }`.
 * Signature, freshness and nonce have already held; the exact keys and types are read again in
 * fleet/notify-settings.ts, and it ends in the same function as the Mac app's route.
 */
export function handleNotify(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: Record<string, unknown>,
): { write: boolean; result: Record<string, unknown> } {
  const refuse = (reason: string, log = reason) => {
    this.log(device.name, "rejected", `notify: ${log}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const notify = this.deps.notify;
  if (!notify || command.v !== 1) {
    return refuse("This Mac can't change notifications from a phone.", "not available");
  }
  // Exactly these keys: the envelope's own (kind, nonce, expiresAt) plus the request's.
  const keys = Object.keys(command).sort().join(",");
  if (keys !== "change,channel,expiresAt,kind,nonce,v") {
    return refuse("Not a notification setting this Mac understands.", "bad keys");
  }
  const outcome = notify.apply({ channel: command.channel, change: command.change });
  if (!outcome.ok) {
    return refuse(outcome.reason);
  }
  this.nudgePublish(0);
  this.log(device.name, "sent", `notify ${String(command.channel)}`);
  return { write: true, result: { id, status: "sent" } };
}

/**
 * The shared "send while working" default: `{ v: 1, kind: "sendDefault", mode: "queue" | "steer", nonce, expiresAt }`,
 * exactly these keys. Signature, freshness and nonce have already held; it ends in the same function as the Mac
 * app's `POST /control/send-default`.
 */
export function handleSendDefault(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: Record<string, unknown>,
): { write: boolean; result: Record<string, unknown> } {
  const refuse = (reason: string, log = reason) => {
    this.log(device.name, "rejected", `send default: ${log}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const sendDefault = this.deps.sendDefault;
  if (!sendDefault || command.v !== 1) {
    return refuse("This Mac can't change that from a phone.", "not available");
  }
  if (Object.keys(command).sort().join(",") !== "expiresAt,kind,mode,nonce,v") {
    return refuse("Not a send setting this Mac understands.", "bad keys");
  }
  const outcome = sendDefault.apply({ mode: command.mode });
  if (!outcome.ok) {
    return refuse(outcome.reason);
  }
  this.nudgePublish(0);
  this.log(device.name, "sent", `send default ${outcome.state}`);
  return { write: true, result: { id, status: "sent" } };
}

/**
 * Switch the Claude account: `{ v: 1, kind: "claudeAccount", use: name, nonce, expiresAt }`, exactly these keys.
 * Signature, freshness and nonce have already held; the name is checked against the saved list again in
 * fleet/claude-accounts.ts, and it ends in the same function as the Mac app's route.
 * The result names the account now in use; a refusal is one of the switcher's fixed sentences.
 */
export async function handleClaudeAccount(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: Record<string, unknown>,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string, log = reason) => {
    this.log(device.name, "rejected", `claude account: ${log}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const accounts = this.deps.claudeAccounts;
  if (!accounts || command.v !== 1 || accounts.state() === null) {
    return refuse("This Mac can't switch Claude accounts from a phone.", "not available");
  }
  const keys = Object.keys(command).sort().join(",");
  if (keys !== "expiresAt,kind,nonce,use,v") {
    return refuse("Not a Claude account request this Mac understands.", "bad keys");
  }
  const outcome = await accounts.apply({ use: command.use });
  if (!outcome.ok) {
    return refuse(outcome.reason);
  }
  this.nudgePublish(0);
  this.log(device.name, "sent", "claude account switched");
  return { write: true, result: { id, status: "sent", current: outcome.current } };
}

/**
 * Telegram or Cliq setup: `{ v: 1, kind: "telegram" | "cliq", change: { <one key>: value }, nonce, expiresAt }`,
 * exactly these keys. Signature, freshness and nonce have already held; the change is read again strictly in
 * squeak/channels-setup.ts and ends in the daemon's own writer. A token or webhook in `change` is never logged,
 * echoed or put in the result: the log names the key only, and a refusal is one of the writer's fixed sentences.
 * The phone asks Face ID before sending anything but a test (the key's signature is all this Mac can check).
 */
export async function handleChannelSetup(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  kind: "telegram" | "cliq",
  command: Record<string, unknown>,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string, log = reason) => {
    this.log(device.name, "rejected", `${kind}: ${log}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const setup = this.deps.channelsSetup;
  if (!setup || command.v !== 1) {
    return refuse(`This Mac can't set up ${kind === "cliq" ? "Cliq" : "Telegram"} from a phone.`, "not available");
  }
  if (Object.keys(command).sort().join(",") !== "change,expiresAt,kind,nonce,v") {
    return refuse("Not a setting this Mac understands.", "bad keys");
  }
  const change = command.change;
  // Only the key's name is ever logged, never its value.
  const name =
    typeof change === "object" && change !== null && !Array.isArray(change) && Object.keys(change).length === 1
      ? Object.keys(change)[0]!.slice(0, 24)
      : "?";
  let outcome: { ok: true; message: string } | { ok: false; reason: string };
  try {
    outcome = kind === "telegram" ? await setup.telegram(change) : setup.cliq(change);
  } catch {
    return refuse("This Mac couldn't make that change.", `${name} failed`);
  }
  if (!outcome.ok) {
    return refuse(outcome.reason, `${name} refused`);
  }
  this.nudgePublish(0);
  this.log(device.name, "sent", `${kind} ${name}`);
  return { write: true, result: { id, status: "sent" } };
}

/**
 * A change to the new chat presets: `{ v: 1, kind: "presets", agent?, preset, change, nonce, expiresAt }`, with
 * `change` one of `{ setup }`, `{ reset: true }` (both with `agent`) or `{ name: string | null }` (no `agent`).
 * Signature, freshness and nonce have already held; the keys and values are read again strictly in
 * fleet/chat-presets.ts, which ends in the same function as the Mac app's route. It touches no chat, so no Face ID.
 */
export function handlePresets(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: Record<string, unknown>,
): { write: boolean; result: Record<string, unknown> } {
  const refuse = (reason: string, log = reason) => {
    this.log(device.name, "rejected", `presets: ${log}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const presets = this.deps.presets;
  if (!presets || command.v !== 1) {
    return refuse("This Mac can't change presets from a phone.", "not available");
  }
  // The envelope's own keys come off; whatever is left must be exactly one request, read strictly by the store.
  const request = Object.fromEntries(
    Object.entries(command).filter(([key]) => !["v", "kind", "nonce", "expiresAt"].includes(key)),
  );
  const outcome = presets.apply(request);
  if (!outcome.ok) {
    return refuse(outcome.reason);
  }
  this.nudgePublish(0);
  this.log(device.name, "sent", "presets");
  return { write: true, result: { id, status: "sent" } };
}

/**
 * Phone-call settings: `{ v: 1, kind: "voice", change: { callee: "101" | null } | { test: true }, nonce, expiresAt }`,
 * exactly these keys. Signature, freshness and nonce have already held. A callee is read again strictly in
 * voice/settings.ts (an internal extension or null) and ends in the same function as the Mac app's route; a test
 * starts the made-up call and answers at once. Neither reaches an agent. `{ natural }` and `{ favorites }` end in the
 * Mac app route's stores too (voice/phone-voice.ts).
 */
export async function handleVoice(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: Record<string, unknown>,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string, log = reason) => {
    this.log(device.name, "rejected", `voice: ${log}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const voice = this.deps.voice;
  if (!voice || command.v !== 1) {
    return refuse("This Mac can't change phone calls from a phone.", "not available");
  }
  if (Object.keys(command).sort().join(",") !== "change,expiresAt,kind,nonce,v") {
    return refuse("Not a phone-call setting this Mac understands.", "bad keys");
  }
  const change = command.change;
  // `{ pinAction: PinAction }`: exactly that one key, and exactly the keys its action takes (voice/relay-protocol.ts).
  // A reset needs no current pin: the device-key signature is what this Mac trusts, and the phone asks Face ID first.
  // Its values are never logged.
  if (
    typeof change === "object" &&
    change !== null &&
    !Array.isArray(change) &&
    Object.keys(change).join(",") === "pinAction"
  ) {
    const action = parsePinAction((change as Record<string, unknown>).pinAction);
    if (!action) return refuse("A pin is 4 to 12 digits.", "bad pin action");
    const outcome = await voice.pinAction(action);
    // The reason is a fixed sentence (the keeper's or the add-on's), never a pin, so it is safe to log.
    if (!outcome.ok) return refuse(outcome.reason, `pin ${action.action} refused: ${outcome.reason}`);
    this.nudgePublish(0);
    this.log(device.name, "sent", `voice pin ${action.action}`);
    return { write: true, result: { id, status: "sent" } };
  }
  // Update the add-on: `{ gatewayUpdate: true }`, exactly that key and the boolean true. Nothing else travels.
  if (
    typeof change === "object" &&
    change !== null &&
    !Array.isArray(change) &&
    Object.keys(change).join(",") === "gatewayUpdate"
  ) {
    if ((change as Record<string, unknown>).gatewayUpdate !== true || !voice.gatewayUpdate) {
      return refuse("This Mac can't update the add-on from a phone.", "bad gateway update");
    }
    const outcome = await voice.gatewayUpdate();
    if (!outcome.ok) return refuse(outcome.reason, `gateway update refused: ${outcome.reason}`);
    this.nudgePublish(0);
    this.log(device.name, "sent", "voice add-on update");
    return { write: true, result: { id, status: "sent" } };
  }
  // A pin change: `{ pin: { current, next } }`, digits only. Its values are never logged.
  if (
    typeof change === "object" &&
    change !== null &&
    !Array.isArray(change) &&
    Object.keys(change).join(",") === "pin"
  ) {
    const pin = (change as Record<string, unknown>).pin;
    const fields =
      typeof pin === "object" && pin !== null && !Array.isArray(pin) ? (pin as Record<string, unknown>) : null;
    const digits = /^\d{4,12}$/;
    if (
      !fields ||
      Object.keys(fields).sort().join(",") !== "current,next" ||
      typeof fields.current !== "string" ||
      typeof fields.next !== "string" ||
      !digits.test(fields.current) ||
      !digits.test(fields.next)
    ) {
      return refuse("A pin is 4 to 12 digits.", "bad pin");
    }
    const outcome = await voice.changePin(fields.current, fields.next);
    if (!outcome.ok) return refuse(outcome.reason, "pin change refused");
    this.log(device.name, "sent", "voice pin changed");
    return { write: true, result: { id, status: "sent" } };
  }
  const isTest =
    typeof change === "object" &&
    change !== null &&
    !Array.isArray(change) &&
    Object.keys(change).join(",") === "test" &&
    (change as Record<string, unknown>).test === true;
  const outcome = isTest ? voice.test() : voice.apply(change);
  if (!outcome.ok) {
    return refuse(outcome.reason);
  }
  this.nudgePublish(0);
  this.log(device.name, "sent", isTest ? "voice test" : "voice settings");
  return { write: true, result: { id, status: "sent" } };
}

/**
 * Set the bot's Telegram photo to Squeak's logo: `{ v: 1, kind: "telegramAvatar", nonce, expiresAt }`, exactly
 * these keys. Signature, freshness and nonce have already held; it ends in the Mac app route's function, with
 * its one-try-per-30-s limit. Success is `sent`; a refusal carries one of its fixed sentences.
 */
export async function handleTelegramAvatar(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: Record<string, unknown>,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string, log = reason) => {
    this.log(device.name, "rejected", `telegramAvatar: ${log}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const avatar = this.deps.telegramAvatar;
  if (!avatar || command.v !== 1) {
    return refuse("This Mac can't set the Telegram photo from a phone.", "not available");
  }
  if (Object.keys(command).sort().join(",") !== "expiresAt,kind,nonce,v") {
    return refuse("Not a request this Mac understands.", "bad keys");
  }
  const outcome = await avatar.apply({});
  if (!outcome.ok) {
    return refuse(outcome.reason);
  }
  this.log(device.name, "sent", "telegramAvatar");
  return { write: true, result: { id, status: "sent" } };
}

/** One live control. Signature, freshness and nonce have already held; the change is read strictly here. */
export async function handleControls(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: ControlsCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string, log = reason) => {
    this.log(device.name, "rejected", `controls: ${log}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const controls = this.deps.controls;
  if (!controls || command.v !== 1) {
    return refuse("This Mac can't be controlled from a phone.", "not available");
  }
  const change = readControlChange(command.change);
  if (!change) {
    return refuse("Not a control this Mac understands.", "bad change");
  }
  const outcome = await controls.apply(change);
  if (!outcome.ok) {
    return refuse(outcome.reason);
  }
  this.nudgePublish(0);
  this.log(device.name, "sent", `controls ${Object.keys(change)[0]}`);
  // The installed apps travel only in the answer to the phone that asked.
  return {
    write: true,
    result: {
      id,
      status: "sent",
      ...(outcome.apps ? { apps: outcome.apps } : {}),
      ...(outcome.tabs ? { tabs: this.tabsForPhone(outcome.tabs) } : {}),
      ...(outcome.icons ? { icons: outcome.icons } : {}),
    },
  };
}

/** A keep-awake flip. Signature, freshness and nonce have already held. */
export async function handleAwake(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: AwakeCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const awake = this.deps.awake;
  if (!awake || command.v !== 1) {
    this.log(device.name, "rejected", "keep awake: not available");
    return { write: true, result: { id, status: "refused", reason: "This Mac can't be kept awake from a phone." } };
  }
  // Only the fields an awake command has: the phone cannot reach the action shape's names.
  const outcome = await awake.apply({
    on: command.on,
    minutes: command.minutes,
    extend: command.extend,
    lid: command.lid,
  });
  if (!outcome.ok) {
    this.log(device.name, "rejected", `keep awake: ${outcome.reason}`);
    return { write: true, result: { id, status: "refused", reason: outcome.reason } };
  }
  this.nudgePublish(0);
  this.log(device.name, "sent", outcome.state ? "keep the Mac awake" : "let the Mac sleep");
  return { write: true, result: { id, status: "sent" } };
}

/** A usage refresh. Signature, freshness and nonce have already held. */
export async function handleUsage(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: UsageCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refresh = this.deps.refreshUsage;
  if (!refresh || command.v !== 1) {
    this.log(device.name, "rejected", "usage refresh: not available");
    return { write: true, result: { id, status: "refused", reason: "This Mac can't refresh usage from a phone." } };
  }
  let outcome: { refreshed: boolean; throttled: boolean; error?: string };
  try {
    outcome = await refresh();
  } catch {
    // Fixed text: a thrown message can quote what it choked on.
    outcome = {
      refreshed: false,
      throttled: false,
      error: "Claude didn't answer this time; showing the last reading.",
    };
  }
  // The reading travels in the snapshot; send it now rather than on the next pass.
  this.nudgePublish(0);
  this.log(
    device.name,
    "sent",
    outcome.error ? "usage refresh failed" : outcome.throttled ? "usage (read in the last minute)" : "usage refreshed",
  );
  return {
    write: true,
    result: {
      id,
      status: "sent",
      refreshed: outcome.refreshed,
      throttled: outcome.throttled,
      // The refresher's errors are fixed, secret-free sentences.
      ...(outcome.error ? { note: outcome.error } : {}),
    },
  };
}

export async function handleAnswer(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  command: AnswerCommand,
  now: number,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const result = await runAnswerCommand(command, {
    answerer: this.deps.answerer ?? null,
    limit: this.answerLimit,
    deviceId: device.id,
    now,
  });
  this.log(device.name, result.status === "answered" ? "sent" : "refused", "answer to a question");
  return { write: true, result: { id, ...result } };
}

/**
 * Link this Mac to the signed-in owner: `{ v: 1, kind: "accountLink", ticket, nonce, expiresAt }`, exactly these
 * keys, the ticket a string of at most 512 characters. Signature, freshness and nonce have already held.
 */
export async function handleAccountLink(
  this: PhoneHost,
  config: RemoteConfig,
  device: PairedDevice,
  id: string,
  command: Record<string, unknown>,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string, log = reason) => {
    this.log(device.name, "rejected", `accountLink: ${log}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const relay = this.accountRelay();
  if (!relay || command.v !== 1) {
    return refuse("This Mac can't link an account here.", "not available");
  }
  if (Object.keys(command).sort().join(",") !== "expiresAt,kind,nonce,ticket,v") {
    return refuse("Not a request this Mac understands.", "bad keys");
  }
  config = this.config ?? config;
  const ticket = command.ticket;
  if (typeof ticket !== "string" || ticket.length === 0 || ticket.length > 512) {
    return refuse("Not a request this Mac understands.", "bad ticket");
  }
  const linked = await this.linkTicket(config, relay, ticket);
  if (!linked.ok) return refuse(linked.reason, linked.log);
  this.log(device.name, "sent", "accountLink");
  return { write: true, result: { id, status: "sent" } };
}

/** `{ v: 1, kind: "accountUnlink", nonce, expiresAt }`, exactly these keys. */
export async function handleAccountUnlink(
  this: PhoneHost,
  config: RemoteConfig,
  device: PairedDevice,
  id: string,
  command: Record<string, unknown>,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string, log = reason) => {
    this.log(device.name, "rejected", `accountUnlink: ${log}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  if (command.v !== 1 || Object.keys(command).sort().join(",") !== "expiresAt,kind,nonce,v") {
    return refuse("Not a request this Mac understands.", "bad keys");
  }
  config = this.config ?? config;
  if (!config.account) return refuse("No account is linked.", "not linked");
  const outcome = await this.unlinkAccount();
  if (!outcome.ok) return refuse(outcome.reason);
  this.log(device.name, "sent", "accountUnlink");
  return { write: true, result: { id, status: "sent" } };
}
