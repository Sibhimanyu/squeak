// Publishing: the phone view and its split documents written sealed into the channel, and the change-driven
// publish timing. Bodies are the bridge's own methods moved verbatim (`this` is the bridge, typed as `PublishHost`).
// Must not decide anything the view builders (phone-view*.ts) decide; reads the daemon's snapshot, never mutates it.
import { PHONE_CALLS_CAP } from "../voice/phone-voice.js";
import type { FrontTabs } from "../fleet/window-tabs.js";
import { logger } from "../utils/logger.js";
import type { FleetSnapshot } from "../fleet/fleet-monitor.js";
import { turnStamp } from "../channels/chat-route.js";
import type { FleetSession } from "../fleet/types.js";
import {
  PHONE_GENERIC_CAP,
  PHONE_RECENT_LIMIT,
  PHONE_WORKSPACE_LIMIT,
  buildPhoneView,
  recentSessions,
  type PhoneAwakeInput,
  type PhoneSessionFacts,
  type PhoneView,
  type PhoneVoiceInput,
  type PhoneWorkspace,
} from "./phone-view.js";
import type { ChatModel } from "../fleet/chat-models.js";
import { SPLIT_WORKERS, type SplitWorker } from "../fleet/work-split.js";
import { NATIVE_PERMISSION_MODES, PHONE_NATIVE_CAP, type NativeProjectChoice } from "../fleet/native-phone.js";
import { flag } from "../squeak/flags.js";
import { seal } from "./remote-crypto.js";
import { type RemoteConfig } from "./remote-types.js";
import { type RemoteBridgeDependencies } from "./remote-deps.js";
import type { RemoteBridge } from "./remote-bridge.js";

export const ACTIVE_PUBLISH_MS = 3_000;
export const IDLE_PUBLISH_MS = 60_000;
/** A change publishes after this long, so a burst of snapshots becomes one write. */
export const CHANGE_PUBLISH_DELAY_MS = 300;
/** Even change-driven publishes keep this gap, to bound Firestore writes. */
export const CHANGE_PUBLISH_MIN_GAP_MS = 1_500;
/** Waits before retrying a failed change publish; after these the 60 s pass is the retry. */
export const PUBLISH_RETRY_MS = [5_000, 15_000];

/** What the moved code reads of the bridge: each member below is the bridge's own (not a copy). */
export type PublishHost = Pick<
  RemoteBridge,
  | "actionsFor"
  | "addonViewKeys"
  | "awakeInput"
  | "changeDueAt"
  | "changeTimer"
  | "channel"
  | "config"
  | "deps"
  | "format"
  | "handleOf"
  | "lastPublished"
  | "lastPublishedAt"
  | "lastRecentPublished"
  | "macName"
  | "nativeIconsCache"
  | "nextSeq"
  | "now"
  | "nudgePublish"
  | "phoneCaps"
  | "phoneChatModels"
  | "phoneNative"
  | "phoneOpen"
  | "phoneProjectIcons"
  | "phoneRepos"
  | "phoneView"
  | "phoneWorkspaces"
  | "pondDetailCache"
  | "pondOf"
  | "pondOrderCache"
  | "pondsCache"
  | "presencePond"
  | "publish"
  | "publishFailures"
  | "publishForChange"
  | "publishView"
  | "publishing"
  | "reader"
  | "recentWanted"
  | "sealForPhone"
  | "sealTrimmed"
  | "seq"
  | "sessionFacts"
  | "sourceOf"
  | "stopped"
  | "voiceInput"
>;

export function nudgePublish(this: PublishHost, delayMs: number): void {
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

export async function publishForChange(this: PublishHost): Promise<void> {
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
export function recentSignature(this: PublishHost, snapshot: FleetSnapshot): string {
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

export function claudeAccountsView(this: PublishHost): { claudeAccounts?: unknown } {
  if (!this.deps.claudeAccounts) return {};
  const state = this.deps.claudeAccounts.state();
  return state ? { claudeAccounts: state } : {};
}

/** The phone's whole view, encrypted. Written only when it changed. */
export async function publish(this: PublishHost, config: RemoteConfig, force = false): Promise<void> {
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

export async function publishView(this: PublishHost, config: RemoteConfig): Promise<void> {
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
export function format(this: PublishHost): { compress: boolean; split: boolean } {
  const streaming = Boolean(this.deps.store.watch);
  return {
    compress: streaming && this.phoneCaps.includes("z"),
    split: streaming && this.phoneCaps.includes("split"),
  };
}

/**
 * Seals a document built for the whole list of `total` recent chats.
 */
export function sealTrimmed(
  this: PublishHost,
  config: RemoteConfig,
  build: (keep: number) => unknown,
  total: number,
): string {
  return this.sealForPhone(config, build(total));
}

export function sealForPhone(this: PublishHost, config: RemoteConfig, value: unknown): string {
  return seal(config.key, value, { compress: this.format().compress });
}

/** Increasing across restarts too: never below the clock. */
export function nextSeq(this: PublishHost): number {
  this.seq = Math.max(this.seq + 1, this.now());
  return this.seq;
}

/** The phone's view in the split format: the snapshot and the recent document, each as published. */
export function phoneViewParts(this: PublishHost) {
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

export function phoneView(this: PublishHost): PhoneView {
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
export function sessionFacts(this: PublishHost, session: FleetSession): PhoneSessionFacts {
  const conductorSessionId = session.hostSessionId;
  const handle = this.handleOf(session);
  return {
    handle,
    message: handle ? this.reader.message(handle, session.lastActivityAt) : null,
    source: this.sourceOf(session),
    actions: handle ? this.actionsFor(session) : null,
    pond: this.pondOf(session),
    turnId: handle ? turnStamp(this.deps.replier, handle, "id") : null,
    lastUser: conductorSessionId ? this.reader.lastUserFor(conductorSessionId, session.lastActivityAt) : {},
    activity: session.state === "working" ? this.reader.activityFor(session) : null,
    background: this.reader.backgroundFor(session),
    compacting: Boolean(
      session.state === "working" && conductorSessionId && this.deps.replier.isCompacting?.(conductorSessionId),
    ),
    question: session.state === "awaiting_input" ? this.reader.questionFor(session) : null,
    nativeRequest:
      session.nativeRequest && this.phoneCaps.includes(PHONE_NATIVE_CAP) ? this.reader.nativeRequestView(session) : {},
    failure:
      session.state === "error" && conductorSessionId
        ? this.reader.failure(conductorSessionId, session.lastActivityAt)
        : null,
    addonFields: this.deps.addonPhone?.sessionFields(session) ?? {},
  };
}

/** The awake session's readings; null when this Mac has none (phones then hide it). */
export function awakeInput(this: PublishHost): PhoneAwakeInput | null {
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
export function voiceInput(this: PublishHost, voice: NonNullable<RemoteBridgeDependencies["voice"]>): PhoneVoiceInput {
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
export function tabsForPhone(this: PublishHost, tabs: FrontTabs): FrontTabs {
  if (!this.phoneCaps.includes(PHONE_GENERIC_CAP) || tabs.kind === "tabs" || tabs.kind === "none") return tabs;
  return { ...tabs, kind: "groups" };
}

/** Projects and workspaces a Squeak chat can start in, and the models; only for a phone that names `native`. */
export function phoneNative(this: PublishHost): {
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
export function phoneProjectIcons(this: PublishHost): { projectIcons?: Record<string, string> } {
  try {
    // Squeak's own icon wins over Conductor's for the same key: it is the one the person chose.
    const icons = { ...(this.deps.projectIcons?.() ?? {}), ...(this.nativeIconsCache.value ?? {}) };
    return Object.keys(icons).length > 0 ? { projectIcons: icons } : {};
  } catch {
    return {};
  }
}

/** The models a new chat can start with, as Conductor's picker lists them; absent when this Mac cannot choose one. */
export function phoneChatModels(this: PublishHost): { chatModels?: ChatModel[]; chatWorkers?: SplitWorker[] } {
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

export function phoneRepos(this: PublishHost): { repos?: Array<{ id: string; name: string }> } {
  const actions = this.deps.workspaceActions;
  if (!actions) return {};
  try {
    return { repos: actions.repos().slice(0, 30) };
  } catch {
    return {};
  }
}

export function phoneWorkspaces(this: PublishHost): PhoneWorkspace[] {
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
