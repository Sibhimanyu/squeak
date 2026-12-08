// The `setControl` table (05.12c): what the daemon answers on the loopback `/control/*` routes the Mac app uses, gathered
// from the app's parts through one explicit input. Moved out of SqueakApp unchanged; the routes themselves are in
// src/fleet/control/ (token-gated, no CORS header).
import os from "node:os";
import type { AddonHost } from "../addon-host.js";
import type { CliqHandlers } from "../cliq/handlers.js";
import type { CliqMirrorSetup } from "../cliq/mirror-setup.js";
import type { LinkedAccounts } from "../cliq/linked-accounts.js";
import type { CloudControl } from "../cloud/control.js";
import type { HostedCloud } from "../cloud/hosted.js";
import type { SwitchableStore } from "../cloud/switchable-store.js";
import { answerControl } from "../fleet/answer.js";
import { parseChoices } from "../fleet/choices.js";
import { readActivity } from "../fleet/activity.js";
import { isLooping } from "../fleet/attention.js";
import type { ChangeSet } from "../fleet/diff-view.js";
import type { HooksDeps } from "../fleet/control/hooks.js";
import type { IngressDeps } from "../fleet/hook-ingress.js";
import { FANS_HELPER_PRIVILEGED, FANS_SUDOERS_PATH, fansSudoersRule } from "../machine/heat.js";
import { SUDOERS_PATH, sudoersRule } from "../machine/lid-sleep.js";
import type { HandsGrantsReader } from "../fleet/hands-grants.js";
import { loopingSteer } from "../fleet/looping.js";
import { newChatControl } from "../fleet/new-chat.js";
import { POWER_SUDOERS_PATH, isPowerChoice, powerSudoersRule } from "../machine/power-mode.js";
import { applyProjectCorrection, type ProjectInference } from "../fleet/project-inference.js";
import { replyTargetFor, type FleetReplyRouter } from "../fleet/reply-router.js";
import { resolveSendMode } from "../fleet/send-default.js";
import type { FleetRuntime } from "../fleet/runtime.js";
import { workFolder } from "../fleet/session-folder.js";
import type { FleetSession } from "../fleet/types.js";
import type { SubagentActivityReader } from "../fleet/subagent-activity.js";
import { readArchiveRequest, type ThreadArchiveResult } from "../fleet/thread-archive.js";
import type { RemoteBridge } from "../remote/remote-bridge.js";
import type { TelegramAvatar } from "../telegram/avatar.js";
import type { VoiceHost } from "../voice/voice-host.js";
import { logger } from "../utils/logger.js";
import { flags } from "./flags.js";
import type { SqueakConfig } from "./config.js";
import type { MachineHost } from "./machine-host.js";
import { channelsControl, type TelegramStatus } from "./telegram-status.js";

type Setting = NonNullable<IngressDeps["notify"]>;

/** What the control table is made from: the app's live parts, and the few things it still owns itself. */
export interface ControlTableInput {
  config: SqueakConfig;
  answers: Parameters<typeof answerControl>[0];
  cloudControl: CloudControl;
  hosted: HostedCloud;
  cloud: SwitchableStore | null;
  remote: RemoteBridge | null;
  /** Links the one-step sign-in's held ticket once this Mac's channel lives on the hosted relay. */
  linkHeldTicket: () => Promise<{ ok: true; email: string } | { ok: false; reason: string } | null>;
  addons: AddonHost;
  newChatHost: () => ReturnType<AddonHost["newChat"]>;
  /** What a surface hears when it asks for a host app's feature and no add-on offers it. */
  hostOff: string;
  telegramStatus: TelegramStatus;
  router: FleetReplyRouter;
  runtime: FleetRuntime;
  subagents: SubagentActivityReader;
  refreshClaudeUsage: () => Promise<{ refreshed: boolean; throttled: boolean; error?: string }>;
  handsGrants: HandsGrantsReader;
  machine: MachineHost;
  projectInference: ProjectInference;
  setThreadArchived: (key: string, archived: boolean) => Promise<ThreadArchiveResult>;
  notifyView: () => unknown;
  applyNotify: Setting["apply"];
  sendDefault: { readonly mode: "queue" | "steer" };
  applySendDefault: (request: unknown) => { ok: true; state: "queue" | "steer" } | { ok: false; reason: string };
  claudeAccounts: { list(): unknown };
  applyClaudeAccount: NonNullable<IngressDeps["claudeAccounts"]>["apply"];
  chatPresets: { snapshot(): unknown };
  applyPresets: Setting["apply"];
  telegramAvatar: TelegramAvatar;
  cliqHandlers: CliqHandlers;
  cliqMirror: CliqMirrorSetup;
  cliqLinked: LinkedAccounts;
  voice: ReturnType<VoiceHost["control"]>;
  hooks: NonNullable<HooksDeps["hooks"]>;
}

/** A session's change list for the Mac inspector, by fleet key (or its host / agent id); null when unknowable. */
async function readChanges(
  runtime: FleetRuntime,
  key: string,
): Promise<{ session: FleetSession; folder: string; changes: ChangeSet } | null> {
  const session = runtime.monitor.snapshot.sessions.find(
    (candidate) => candidate.key === key || candidate.hostSessionId === key || candidate.sourceId === key,
  );
  const folder = session ? workFolder(session) : null;
  if (!session || !folder) return null;
  const changes = await runtime.diff.readChanges(folder, session.baseRef);
  return changes ? { session, folder, changes } : null;
}

export function controlTable(d: ControlTableInput): IngressDeps {
  // The Mac app answers chats through the same replier as Telegram, over
  // the loopback ingress, gated by the hook token.
  return {
    ...answerControl(d.answers),
    cloud: { handle: (method, route, body) => d.cloudControl.handle(method, route, body) },
    remote: async (action, deviceId, body) => {
      // The Mac app's sign-in on Squeak's hosted cloud: `{ token }` (an account token) sets this Mac up, with or
      // without a phone channel yet. A ticket (`{ ticket }`) links the account on a channel that already exists.
      if (action === "account-link" && body && typeof body === "object" && "token" in body) {
        const unreadable = { ok: false as const, reason: "That sign-in could not be read. Sign in again." };
        const keys = Object.keys(body);
        if (keys.length === 1) return d.hosted.signIn((body as { token: unknown }).token);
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
        const current = d.cloud?.location ?? null;
        if (current && !(current.provider === "catalyst" && current.hosted)) {
          return { ok: false as const, reason: "Update Squeak, then sign in again." };
        }
        d.hosted.holdTicket(both.ticket);
        const signed = await d.hosted.signIn(both.token);
        if (!signed.ok) {
          d.hosted.dropTicket();
          return signed;
        }
        const linked = await d.linkHeldTicket();
        return linked ?? signed;
      }
      const remote = d.remote;
      if (!remote && action === "account") {
        // A brand-new Mac has no channel yet; the hosted cloud is what it signs in to.
        return { linked: false, signInUrl: d.hosted.view().signInUrl };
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
          return state.signInUrl || d.cloud?.location ? state : { ...state, signInUrl: d.hosted.view().signInUrl };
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
    workspaces: () => (d.newChatHost() ? newChatControl(d.newChatHost()!).workspaces() : { workspaces: [] }),
    startChat: async (body) =>
      d.newChatHost() ? newChatControl(d.newChatHost()!).startChat(body) : { ok: false, reason: d.hostOff },
    workspaceRepos: () => d.addons.workspaceActions()?.control.workspaceRepos() ?? { repos: [] },
    workspaceAction: async (body) =>
      d.addons.workspaceActions()?.control.workspaceAction(body) ?? { ok: false, reason: d.hostOff },
    ...channelsControl(d.telegramStatus, () => ({
      cliqOneWay: Boolean(d.config.cliqWebhookUrl),
      cliqTwoWay: Boolean(d.config.cliqTwoWay),
      phone: d.remote !== null,
    })),
    sessionMessage: (target) => {
      const text = d.router.lastTurnText(target);
      return { text, choices: parseChoices(text) };
    },
    refreshClaudeUsage: () => d.refreshClaudeUsage(),
    handsGrants: () => d.handsGrants.read(),
    awake: (request) => d.machine.applyAwake(request),
    power: (choice) =>
      isPowerChoice(choice)
        ? d.machine.energy.apply(choice)
        : Promise.resolve({ ok: false, reason: "That energy mode isn't available." }),
    // The same function the phone's signed `hotspot` command ends in.
    hotspot: (request) => d.machine.applyHotspot(request),
    notify: { read: () => d.notifyView(), apply: (request) => d.applyNotify(request) },
    projectCorrection: (key, request) => applyProjectCorrection(d.projectInference, key, request),
    archiveThread: async (key, request) => {
      const parsed = readArchiveRequest(request);
      if (!parsed) return { ok: false, reason: "Say archived or not." };
      return d.setThreadArchived(key, parsed.archived);
    },
    sendDefault: {
      read: () => ({ mode: d.sendDefault.mode }),
      apply: (request) => {
        const outcome = d.applySendDefault(request);
        return outcome.ok ? { ok: true as const, state: { mode: outcome.state } } : outcome;
      },
    },
    claudeAccounts: {
      read: () => d.claudeAccounts.list(),
      apply: (request) => d.applyClaudeAccount(request),
    },
    presets: { read: () => d.chatPresets.snapshot(), apply: (request) => d.applyPresets(request) },
    telegramAvatar: (request) => d.telegramAvatar.apply(request),
    cliqHandlers: async () => {
      await d.cliqHandlers.ensure();
      return d.cliqHandlers.view();
    },
    cliqRetry: async () => {
      await d.cliqHandlers.ensure(true);
      return d.cliqHandlers.view();
    },
    cliqRegenerate: () => d.cliqHandlers.regenerate(),
    cliqMirror: () => d.cliqMirror.view(),
    cliqMirrorCheck: () => d.cliqMirror.check(),
    cliqMirrorBind: (request) => d.cliqMirror.bind(pondIdOf(request)),
    cliqMirrorUnbind: (request) => d.cliqMirror.unbind(pondIdOf(request)),
    cliqLinks: () => d.cliqLinked.view(),
    cliqUnlink: (request) => d.cliqLinked.unlink(request),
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
    ...d.voice,
    transcript: (target, limit, before) => d.router.transcript(target, limit, before),
    activity: (key) => {
      const session = d.runtime.monitor.snapshot.sessions.find((candidate) => candidate.key === key);
      if (!session?.transcriptPath) return { steps: [], total: 0 };
      // Subagents and background shells ride along for a Claude chat (fleet/background-work.ts), and a Codex chat's
      // subagents too (fleet/codex-subagents.ts).
      const background = d.subagents.tasks(session.transcriptPath, Date.now(), session.agent);
      return { ...readActivity(session.agent, session.transcriptPath), ...(background.length ? { background } : {}) };
    },
    changes: async (key) => (await readChanges(d.runtime, key))?.changes ?? null,
    changeFile: async (key, filePath) => {
      const read = await readChanges(d.runtime, key);
      if (!read) return null;
      const patch = await d.runtime.diff.readChangePatch(read.folder, read.session.baseRef, read.changes, filePath);
      return patch ? { path: filePath, ...patch } : null;
    },
    subagentActivity: (key, taskId) => {
      const session = d.runtime.monitor.snapshot.sessions.find((candidate) => candidate.key === key);
      if (!session?.transcriptPath) return null;
      return d.subagents.read(session.transcriptPath, taskId, Date.now(), {}, session.agent);
    },
    chatModels: () => d.addons.chatModels(),
    flags: () => flags().list(),
    sessionAction: (sessionId, action, body) => d.router.action(sessionId, action, body),
    queue: (sessionId) => d.router.queue(sessionId),
    addonRoutes: [...d.addons.coreRoutes(), ...d.addons.routes()],
    hooks: d.hooks,
    queueAction: (sessionId, messageId, action) => d.router.queueAction(sessionId, messageId, action),
    stopRetrying: async (target) => {
      const session = d.runtime.monitor.snapshot.sessions.find(
        (candidate) => candidate.key === target || candidate.hostSessionId === target,
      );
      if (!session?.looping || !isLooping(session)) {
        return { status: "refused", reason: "That chat is not repeating a failing step now." };
      }
      // The steer comes from what the daemon saw, never from the caller; Squeak says it is Squeak.
      const outcome = await d.router.send(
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
      if (typeof answersTurn === "string" && d.router.lastTurnId(target) !== answersTurn) {
        return { status: "refused", reason: "That chat has moved on, so nothing was sent." };
      }
      return d.router.send(
        target,
        text,
        (message) => {
          logger.warn("reply from the Mac app failed", { target, message });
        },
        { mode: resolveSendMode(mode, d.sendDefault.mode) },
      );
    },
  };
}

/** `{ pondId }` from a mirror route's body; anything else is an empty id, which the setup refuses. */
function pondIdOf(request: unknown): string {
  const id = (request as { pondId?: unknown } | null)?.pondId;
  return typeof id === "string" ? id.slice(0, 200) : "";
}
