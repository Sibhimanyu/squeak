// The phone's view of this Mac as one pure function: `buildPhoneView(input)` shapes the daemon's state (fleet snapshot,
// settings, ponds, per-chat facts) into the document a phone reads, in the order it has always been written. It reads
// nothing and has no clock of its own; `RemoteBridge.phoneView()` gathers the input and publishes the result. Must not
// call a dependency, a cache or the host: add the read to the gatherer and a field to `PhoneViewInput`.
import { isUnclaimedHeadless } from "../fleet/active.js";
import { isLooping, isStalled, needsYouAt } from "../fleet/attention.js";
import type { ParsedChoices } from "../fleet/choices.js";
import type { ClaudeLimits } from "../fleet/claude-limits.js";
import type { CodexUsage } from "../usage/codex-usage.js";
import type { ChatModel } from "../fleet/chat-models.js";
import type { NewChatAgent } from "../fleet/chat-starter.js";
import type { FleetSnapshot } from "../fleet/fleet-monitor.js";
import { describeGitState } from "../fleet/git-state.js";
import type { AwakeEnd, AwakeState } from "../machine/awake-session.js";
import type { HotspotState } from "../machine/hotspot.js";
import type { LidActionSettings, OpenActionSettings } from "../machine/lid-actions.js";
import {
  PHONE_DUCKLINGS_CAP,
  PHONE_NATIVE_CAP,
  type NativeProjectChoice,
  type PhoneNativeRequest,
  type PhonePond,
  type PhonePondDetail,
  type PhonePondOrder,
} from "./native-phone.js";
import type { AwakeRules } from "../machine/power-monitor.js";
import { chatTitle, distinctTitles, sessionLabel } from "../fleet/radar.js";
import type { SendDefault } from "../fleet/send-default.js";
import type { SplitWorker } from "../fleet/work-split.js";
import type { FleetSession } from "../fleet/types.js";
import { onMainFolder } from "./pond-threads.js";
import { MESSAGE_MAX_CHARS, type PhoneActivity, type PhoneQuestion } from "./phone-view-facts.js";
import { buildPhonePonds, phonePondExtras } from "./phone-view-pond.js";
import type { PhoneBackgroundTask, PhoneHeat } from "./remote-bridge.js";

/**
 * A phone that names this in its presence `caps` reads the generic chat fields (`sessionId`, `actions`, `source`,
 * `addons`), `kind: "groups"` front-app tabs and `finished: "replyable"`. Older phones get the same view they
 * always had: `conductorSessionId`, `kind: "conductor"` and `finished: "conductor"`.
 */
export const PHONE_GENERIC_CAP = "generic-sessions";

/**
 * Recent chats: Conductor chats that are no longer active, so a phone can
 * pick one up again. A short list, each with a shorter message: they change
 * rarely, but every published view carries them.
 */
export const PHONE_RECENT_LIMIT = 10;
/** "Show more" on the phone asks for up to this many, and reaches back further. */
export const PHONE_RECENT_MAX = 50;
const PHONE_RECENT_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const PHONE_RECENT_MORE_AGE_MS = 30 * 24 * 60 * 60_000;
const RECENT_MESSAGE_MAX_CHARS = 2_000;
/** Past the first PHONE_RECENT_LIMIT, a preview: enough to recognise the chat, small enough to send 50. */
const RECENT_MORE_MESSAGE_MAX_CHARS = 300;
/** How many workspaces the snapshot offers a phone for a new chat. */
export const PHONE_WORKSPACE_LIMIT = 20;

/** A value that may be absent: `null` = the field is left out of the view (a Mac without that feature). */
export type Opt<T> = { value: T } | null;

/** One plan window as the phone draws it: percent used (0-100) and when it resets. */
interface PhoneUsageWindow {
  usedPercent: number;
  resetsAt: string;
}

/** Both agents' readings in one shape, each with when it was observed. */
export interface PhoneUsage {
  claude: { fiveHour: PhoneUsageWindow | null; sevenDay: PhoneUsageWindow | null; observedAt: string } | null;
  codex: { fiveHour: PhoneUsageWindow | null; weekly: PhoneUsageWindow | null; observedAt: string } | null;
}

export function phoneUsage(codex: CodexUsage | null, claude: ClaudeLimits | null): PhoneUsage {
  const claudeWindow = (window: ClaudeLimits["fiveHour"]): PhoneUsageWindow | null =>
    window ? { usedPercent: Math.round(window.utilization * 1000) / 10, resetsAt: window.resetsAt } : null;
  const codexWindow = (window: CodexUsage["primary"]): PhoneUsageWindow | null =>
    window ? { usedPercent: Math.round(window.usedPercent * 10) / 10, resetsAt: window.resetsAt } : null;
  return {
    claude: claude
      ? {
          fiveHour: claudeWindow(claude.fiveHour),
          sevenDay: claudeWindow(claude.sevenDay),
          observedAt: claude.observedAt,
        }
      : null,
    codex: codex
      ? { fiveHour: codexWindow(codex.primary), weekly: codexWindow(codex.secondary), observedAt: codex.observedAt }
      : null,
  };
}

/** A workspace as the phone lists it for a new chat. */
export interface PhoneWorkspace {
  id: string;
  /** "repo · branch" */
  label: string;
  defaultAgent: NewChatAgent;
}

/** What the awake session reads as, gathered once (`awake.*()`); each `Opt` is a reader this Mac may not have. */
export interface PhoneAwakeInput {
  state: AwakeState | null;
  lidReady: boolean;
  power: { percent: number | null; onBattery: boolean | null; watts: number | null; lidClosed: boolean | null } | null;
  heat: PhoneHeat | null;
  lidActions: Opt<LidActionSettings>;
  openActions: Opt<OpenActionSettings>;
  rules: Opt<AwakeRules>;
  lastEnd: AwakeEnd | null;
  sleepProblem: string | null;
}

/** The voice page's inputs: its state, the calls log when this phone reads it, and whether a sample may be offered. */
export interface PhoneVoiceInput {
  state: unknown;
  calls: Opt<unknown>;
  canSample: boolean;
}

/** Everything one chat's row reads from outside the chat itself, gathered by the bridge. */
export interface PhoneSessionFacts {
  handle: string | null;
  message: { text: string | null; choices: ParsedChoices | null } | null;
  source: { id: string; label: string } | null;
  /** What the phone may do in the chat; present only with a `handle`. */
  actions: string[] | null;
  /** The pond the chat belongs to (`matchPond`); null = Other or not known. */
  pond: PhonePond | null;
  turnId: string | null;
  lastUser: { lastUser?: { text: string; at: string | null } };
  activity: PhoneActivity | null;
  background: { background?: PhoneBackgroundTask[] };
  compacting: boolean;
  question: PhoneQuestion | null;
  nativeRequest: { nativeRequest?: PhoneNativeRequest };
  failure: string | null;
  addonFields: Record<string, unknown>;
}

/** Everything the view is made of. Plain values (no reads happen in the builder). */
export interface PhoneViewInput {
  now: number;
  macName: string;
  /** What the phone in front of this Mac said it can read (presence `caps`). */
  caps: string[];
  /** How many recent chats to list: the phone's "Show more" while it is open, else the first page. */
  recentLimit: number;
  fleet: FleetSnapshot;
  claudeLimits: ClaudeLimits | null;
  awake: PhoneAwakeInput | null;
  hotspot: Opt<HotspotState>;
  notify: Opt<unknown>;
  addons: Opt<string[]>;
  sendDefault: Opt<SendDefault>;
  claudeAccounts: Opt<unknown>;
  presets: Opt<unknown>;
  voice: Opt<PhoneVoiceInput>;
  telegramAvatar: boolean;
  account: { email: string } | null;
  channelsSetup: Opt<unknown>;
  usageStats: boolean;
  workSteps: boolean;
  macControls: Opt<unknown>;
  local: { port: number; hosts: string[]; tag: string } | null;
  workspaces: Opt<PhoneWorkspace[]>;
  repos: { repos?: Array<{ id: string; name: string }> };
  projectIcons: { projectIcons?: Record<string, string> };
  chatModels: { chatModels?: ChatModel[]; chatWorkers?: SplitWorker[] };
  native: { nativeProjects?: NativeProjectChoice[]; nativeModels?: ChatModel[]; nativePermissionModes?: string[] };
  /** The host's directory and the open pond; `detail` already matched to the pond the phone has open. */
  ponds: { ponds: PhonePond[] | null; order: PhonePondOrder | null; detail: PhonePondDetail | null };
  /** `ducksOwnBranch` flag. */
  ducksOwn: boolean;
  /** What enabled add-ons add to the view (their keys are what the publish hash reads). */
  addonFields: Record<string, unknown>;
  /** Per chat (by `key`), for every chat the view lists. */
  facts: ReadonlyMap<string, PhoneSessionFacts>;
}

export type PhoneView = ReturnType<typeof buildPhoneView>;

/** The phone's whole view. Pure: the same input gives the same document, key for key. */
export function buildPhoneView(input: PhoneViewInput) {
  const snapshot = input.fleet;
  const { recent, more } = recentSessions(snapshot, input.recentLimit, input.now);
  const titles = distinctTitles([...snapshot.active, ...recent]);
  // Blocked, or finished on a question put to you (`asks`): both wait on you.
  // By ChatStatus (01.3b): an unseen failure under 24 h and a stall count too.
  const nowMs = input.now;
  const blocked = snapshot.active.filter((session) => needsYouAt(session, nowMs)).length;
  const working = snapshot.active.filter(
    (session) => session.state === "working" && !needsYouAt(session, nowMs),
  ).length;
  const factsOf = (session: FleetSession): PhoneSessionFacts => {
    const facts = input.facts.get(session.key);
    if (!facts) throw new Error(`no facts gathered for ${session.key}`);
    return facts;
  };
  const pondInput = {
    ponds: input.ponds.ponds,
    order: input.ponds.order,
    detail: input.ponds.detail,
    caps: input.caps,
    now: input.now,
    ducksOwn: input.ducksOwn,
    pondOf: (session: FleetSession) => factsOf(session).pond,
  };
  return {
    v: 1,
    mac: input.macName,
    generatedAt: new Date(input.now).toISOString(),
    duck: { blockedCount: blocked, workingCount: working },
    // Read-only. Refreshing Claude's reading is a Mac action; commands are plain replies only.
    usage: phoneUsage(snapshot.codexUsage, input.claudeLimits),
    // The "Keep Mac awake" switch; absent when this Mac does not offer it (phones then hide it).
    ...awakeFields(input.awake),
    // Hotspot failover: name, switch, whether the Mac is on it, the last switch. Never the password.
    ...(input.hotspot ? { hotspot: input.hotspot.value } : {}),
    // What Telegram and Cliq may push, and which of them this Mac has. Absent: the page is hidden.
    ...(input.notify ? { notify: notifyForPhone(input.notify.value, input.caps) } : {}),
    // The add-ons enabled on this Mac: a host app's own screens show only when it is in the list. Absent on an older
    // Mac (the phone then judges by `conductorSessionId`).
    ...(input.addons ? { addons: input.addons.value } : {}),
    // What an unlabelled reply to a working chat does: queue or steer. Absent on an older Mac.
    ...(input.sendDefault ? { sendDefault: input.sendDefault.value } : {}),
    // Saved Claude accounts (claude-swap), only when this Mac can switch .
    ...(input.claudeAccounts ? { claudeAccounts: input.claudeAccounts.value } : {}),
    // The shared new chat presets (what a person changed; absent keys mean the built-in rule). Absent on an older Mac.
    ...(input.presets ? { presets: input.presets.value } : {}),
    // Who phone calls ring, whether they are set up, and how the last test went. Absent: the page is hidden.
    ...(input.voice ? { voice: phoneVoice(input.voice.value) } : {}),
    // The Mac can set the Telegram bot's photo to Squeak's logo. Absent on an older Mac: the button is hidden.
    ...(input.telegramAvatar ? { telegramAvatar: true as const } : {}),
    // The owner account this Mac is linked to (web accounts): the email only. Absent when unlinked.
    ...(input.account ? { account: { email: input.account.email } } : {}),
    // Telegram and Cliq setup, non-secret only (set or not, linked chats, owner). Absent on an older Mac: hidden.
    ...(input.channelsSetup ? { channelsSetup: input.channelsSetup.value } : {}),
    // Usage › Details is offered: the numbers themselves come only in a `stats` command's answer.
    ...(input.usageStats ? { usageStats: true } : {}),
    // The steps behind a "Worked" row can be read on demand (`work` command). Absent on an older Mac, and when
    // verbose is off here: rows stay plain.
    ...(input.workSteps ? { workSteps: true as const } : {}),
    // Volume, brightness, fans: what the phone's Mac controls page draws. Absent: the page is hidden.
    ...(input.macControls ? { macControls: input.macControls.value } : {}),
    // Where this Mac listens on the local network, for the direct path; absent when it does not.
    ...(input.local ? { local: input.local } : {}),
    // Where a phone may start a chat; absent when this Mac can't (phones then hide the button).
    ...(input.workspaces ? { workspaces: input.workspaces.value } : {}),
    // Repositories a new workspace can be made in; its presence says this Mac archives and makes workspaces and
    // asks for PRs. Older phones ignore it.
    ...input.repos,
    ...input.projectIcons,
    ...input.chatModels,
    ...input.native,
    ...buildPhonePonds([...snapshot.active, ...recent], pondInput),
    ...phonePondExtras(pondInput),
    sessions: snapshot.active.map((session) =>
      phoneSession(session, titles, MESSAGE_MAX_CHARS, factsOf(session), input),
    ),
    // What enabled add-ons add (RasanAI's films, for a phone whose presence says it reads them).
    ...input.addonFields,
    // Older phones ignore it; newer ones list it under Recent and can reply to any of them.
    recent: recent.map((session, index) =>
      phoneSession(
        session,
        titles,
        index < PHONE_RECENT_LIMIT ? RECENT_MESSAGE_MAX_CHARS : RECENT_MORE_MESSAGE_MAX_CHARS,
        factsOf(session),
        input,
      ),
    ),
    // Whether "Show more" would find anything; older phones ignore it.
    recentMore: more,
  };
}

/** The awake session for the phone: on/off, and its end when it has one. Absent when this Mac can't. */
function awakeFields(awake: PhoneAwakeInput | null): {
  keepAwake?: boolean;
  awakeUntil?: string;
  awakeLid?: string;
  awakeLidProblem?: string;
  awakeLidReady?: boolean;
  awakeSafety?: string;
  macPower?: { percent: number | null; onBattery: boolean | null; watts: number | null; lidClosed: boolean | null };
  macHeat?: PhoneHeat;
  awakeLidActions?: LidActionSettings;
  awakeOpenActions?: OpenActionSettings;
  awakeRules?: AwakeRules;
  awakeLastEnd?: AwakeEnd;
  awakeSleepProblem?: string;
} {
  if (!awake) {
    return {};
  }
  const state = awake.state;
  return {
    keepAwake: state !== null,
    ...(state?.until ? { awakeUntil: state.until } : {}),
    // "on" / "starting" / "failed" for a lid-closed session; absent otherwise.
    ...(state?.lid ? { awakeLid: state.lidStatus } : {}),
    ...(state?.lidProblem ? { awakeLidProblem: state.lidProblem } : {}),
    ...(awake.lidReady ? { awakeLidReady: true } : {}),
    // A safety rule acting now: "Low Power Mode on · Battery at 38%".
    ...(state?.safety ? { awakeSafety: state.lowPower ? `Low Power Mode on · ${state.safety}` : state.safety } : {}),
    // Battery, draw and lid, for the phone's "Your Mac".
    ...(awake.power ? { macPower: awake.power } : {}),
    ...(awake.heat ? { macHeat: awake.heat } : {}),
    // What a closed lid does, the safety floors, how the last session ended, a sleep problem; each
    // optional, and older phones ignore them.
    ...(awake.lidActions ? { awakeLidActions: awake.lidActions.value } : {}),
    ...(awake.openActions ? { awakeOpenActions: awake.openActions.value } : {}),
    ...(awake.rules ? { awakeRules: awake.rules.value } : {}),
    ...(awake.lastEnd ? { awakeLastEnd: awake.lastEnd } : {}),
    ...(awake.sleepProblem ? { awakeSleepProblem: awake.sleepProblem } : {}),
  };
}

/**
 * Conductor chats that are not active any more, newest first: not closed,
 * not in an archived workspace (`retired`), touched in the last week. Only
 * Conductor chats, because those are what a phone can reply to.

/** `finished: "replyable"` is spelled `conductor` for a phone that predates the add-on split. */
function notifyForPhone(state: unknown, caps: string[]): unknown {
  if (caps.includes(PHONE_GENERIC_CAP)) return state;
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        key === "finished" && item === "replyable" ? "conductor" : walk(item),
      ]),
    );
  };
  return walk(state);
}

/** The voice view; the calls log rides along only for a phone that named `calls` (and never breaks the view). */
function phoneVoice(voice: PhoneVoiceInput): unknown {
  const state = withSampleOffer(voice.canSample, voice.state);
  if (!voice.calls || typeof state !== "object" || state === null) {
    return state;
  }
  return { ...state, calls: voice.calls.value };
}

/** `natural.sample: true` when a phone may ask for a voice sample (Realtime Database, own server, a preview here). */
function withSampleOffer(canSample: boolean, state: unknown): unknown {
  if (!canSample) return state;
  if (typeof state !== "object" || state === null) return state;
  const natural = (state as { natural?: unknown }).natural;
  if (typeof natural !== "object" || natural === null) return state;
  return { ...state, natural: { ...natural, sample: true } };
}

function duckRef(
  session: FleetSession,
  pond: PhonePond | null,
  ducksOwn: boolean,
): { duckId?: string; branch?: string; onMain?: true } {
  if (!ducksOwn || !session.duckId) return {};
  if (pond && onMainFolder(session.cwd, pond.folder)) return { duckId: session.duckId, onMain: true };
  return {
    duckId: session.duckId,
    ...(session.branch && session.branch !== "HEAD" ? { branch: session.branch } : {}),
  };
}

function pondRef(pond: PhonePond | null): { pond?: { id: string; name: string } } {
  return pond ? { pond: { id: pond.id, name: pond.name } } : {};
}

/**
 * Conductor chats that are not active any more, newest first: not closed,
 * not in an archived workspace (`retired`), touched in the last week. Only
 * Conductor chats, because those are what a phone can reply to.
 */
export function recentSessions(
  snapshot: FleetSnapshot,
  limit: number,
  nowMs: number,
): { recent: FleetSession[]; more: boolean } {
  const active = new Set(snapshot.active.map((session) => session.key));
  // The first page is the last week; asking for more reaches back a month.
  const since = nowMs - (limit > PHONE_RECENT_LIMIT ? PHONE_RECENT_MORE_AGE_MS : PHONE_RECENT_MAX_AGE_MS);
  const monthAgo = nowMs - PHONE_RECENT_MORE_AGE_MS;
  const eligible = snapshot.sessions
    .filter(
      (session) =>
        !active.has(session.key) &&
        // Archived in Squeak: hidden from the phone's lists too (it is retired, but its workspace lives on).
        session.archivedAt === undefined &&
        // A closed chat is retired too, but its workspace lives on: list it, flagged `open: false`.
        !(session.workspaceRetired ?? session.retired) &&
        Boolean(session.hostSessionId) &&
        !isUnclaimedHeadless(session),
    )
    .sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt));
  const candidates = eligible.filter((session) => Date.parse(session.lastActivityAt) >= monthAgo);
  const inWindow = candidates.filter((session) => Date.parse(session.lastActivityAt) >= since);
  // Every chat whose tab is still open in Conductor is always listed (the phone can filter to them),
  // however quiet; the page size only limits the closed ones and the rest.
  const head = inWindow.slice(0, limit);
  const have = new Set(head.map((session) => session.key));
  const open = candidates.filter((session) => session.closed === false && !have.has(session.key));
  // Home lists projects: every project with no active session and no chat in the head gets its newest quiet chat,
  // however old, so a project is never missing from the phone for being quiet. Same doc shape, more rows.
  const projectOf = (session: FleetSession): string => session.repoName ?? "";
  const covered = new Set([...snapshot.active, ...head].map(projectOf));
  const extras: FleetSession[] = [];
  for (const session of eligible) {
    const project = projectOf(session);
    if (covered.has(project)) continue;
    covered.add(project);
    if (!have.has(session.key) && !open.some((other) => other.key === session.key)) extras.push(session);
  }
  const recent = [...head, ...open, ...extras]
    .sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt))
    .slice(0, PHONE_RECENT_MAX);
  // Extras are outside the page size, so they never count as "more": only the candidates left unlisted do.
  const listed = new Set(recent.map((session) => session.key));
  const unlisted = candidates.some((session) => !listed.has(session.key));
  return { recent, more: limit < PHONE_RECENT_MAX && unlisted };
}

function phoneSession(
  session: FleetSession,
  titles: Map<string, string | null>,
  maxChars: number,
  facts: PhoneSessionFacts,
  input: PhoneViewInput,
) {
  const conductorSessionId = session.hostSessionId;
  const { handle } = facts;
  const title = titles.get(session.key);
  const { message } = facts;
  const { source } = facts;
  const git = session.git ? describeGitState(session.git, { countCommits: false }) : null;
  const text =
    message?.text && message.text.length > maxChars ? `${message.text.slice(0, maxChars)}…` : (message?.text ?? null);
  return {
    key: session.key,
    conductorSessionId,
    // Same value under the new name; the iPhone reads the old key until its next release (06.1c).
    hostSessionId: conductorSessionId,
    // What a phone addresses the chat by, what it may do there, and who it belongs to; absent on an older
    // Mac (the phone then falls back to `conductorSessionId` and today's rules).
    ...(handle ? { sessionId: handle, actions: facts.actions } : {}),
    ...(source ? { source } : {}),
    // The pond the chat's project is in; absent when none or the host cannot say. Older phones ignore it.
    ...pondRef(facts.pond),
    // Ducks own their branch (flag on): the chat's duck and where it works (a branch, or `onMain`). Older phones ignore them.
    ...duckRef(session, facts.pond, input.ducksOwn),
    // Its duck is closed (absent = open); older phones ignore it.
    ...(session.duckClosed ? { duckClosed: true as const } : {}),
    label: title ? `${sessionLabel(session)} (${title})` : sessionLabel(session),
    // The phone's row headline (DESIGN.md §8.2); older phones ignore it.
    title: chatTitle(session),
    agent: session.agent,
    state: session.state,
    // Working only through its ducklings (Claude waits on one, or its turn ended): the phone shows them, not "Working".
    ...(session.backgroundOnly && session.state === "working" ? { backgroundOnly: true } : {}),
    lastActivityAt: session.lastActivityAt,
    // Whether the chat's tab is open in Conductor; absent when the Mac cannot tell. Older phones ignore it.
    ...(session.closed === undefined ? {} : { open: !session.closed }),
    detail: session.detail,
    git: git && git !== "clean" ? git : null,
    contextPercent: session.contextPercent,
    // What the chat runs ("Opus 5.5 · 1M", "Medium", fast on), named on the Mac; absent for a terminal agent
    // or when Conductor stores none. Older phones ignore them.
    ...(session.model ? { model: session.model } : {}),
    ...(session.effort ? { effort: session.effort } : {}),
    ...(session.fast ? { fast: true } : {}),
    // The chat's Conductor workspace, for the phone's Archive workspace and Open a PR; older phones ignore it.
    ...(session.hostWorkspaceId ? { workspaceId: session.hostWorkspaceId } : {}),
    // The same as Conductor stores them, so the phone's picker starts on what the chat runs; older phones ignore them.
    ...(session.modelId ? { modelId: session.modelId } : {}),
    ...(session.effortId ? { effortId: session.effortId } : {}),
    turnId: facts.turnId,
    // The newest thing you typed, so an answer given at the laptop shows even when the chat is closed here.
    // Older phones ignore it.
    ...facts.lastUser,
    message: text,
    choices: message?.choices ?? null,
    activity: facts.activity,
    // Subagents and background shells while the chat works: what each is, and whether it still runs. Absent
    // when there are none; older phones ignore it.
    ...facts.background,
    // A Squeak chat's background helpers (the chat is ready while they run), only for a phone that names
    // `ducklings` in its caps; `background` above stays for older phones.
    ...(session.ducklings && session.ducklings.items.length > 0 && input.caps.includes(PHONE_DUCKLINGS_CAP)
      ? { ducklings: phoneDucklings(session.ducklings) }
      : {}),
    // Working but no word from the model (or only API retries) for long enough that it seems stuck: what it
    // waits on and since when, so the phone can say so and offer Stop. Absent otherwise; older phones ignore it.
    ...(isStalled(session, input.now) && session.waitingSince
      ? { stalled: { on: session.waitingOn === "api" ? "api" : "model", since: session.waitingSince } }
      : {}),
    // The same failing step repeated (looping.ts): label and count, so the phone can say so. Older phones ignore it.
    ...(isLooping(session) && session.looping
      ? { looping: { label: session.looping.label, count: session.looping.count, since: session.looping.since } }
      : {}),
    // Claude is compacting this chat's context: the phone says so instead of a bare "working". Older phones ignore it.
    ...(facts.compacting ? { compacting: true } : {}),
    // A finished turn that closes on a question for you ("Want me to open a PR?"): the phone shows it as
    // needing you while the chat stays replyable. Absent otherwise; older phones ignore it and show "done".
    ...(session.state === "finished" && session.asks ? { asks: session.asks } : {}),
    // Only while it waits for an answer; older phones ignore it.
    ...(session.state === "awaiting_input" ? { question: facts.question } : {}),
    // A Squeak chat's open approval, plan or question in full, only for a phone that names `native` in its caps.
    ...(session.nativeRequest && input.caps.includes(PHONE_NATIVE_CAP) ? facts.nativeRequest : {}),
    // What add-ons add to a row (a workflow's own card, where the film stands); older phones ignore it.
    ...facts.addonFields,
    // Why an errored chat failed, so its row can say so; older phones ignore it.
    ...(session.state === "error" && conductorSessionId ? { failure: facts.failure } : {}),
  };
}

/** The phone's contract has no `unknown` yet: a helper whose end nobody saw reads as stopped there, still listed. */
export function phoneDucklings(set: NonNullable<FleetSession["ducklings"]>): NonNullable<FleetSession["ducklings"]> {
  if (!set.items.some((i) => i.status === "unknown")) return set;
  return {
    ...set,
    items: set.items.map((i) => {
      if (i.status !== "unknown") return i;
      const { lastSeenAt, ...rest } = i;
      return { ...rest, status: "stopped" as const, endedAt: lastSeenAt ?? i.startedAt };
    }),
  };
}
