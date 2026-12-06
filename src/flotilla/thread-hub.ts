import crypto from "node:crypto";

import fs from "node:fs";
import path from "node:path";

import { type CloudStore } from "../cloud/store.js";

import { Quota } from "../utils/quota.js";
import { accessOfStanding, isOwnerMember, type PondStanding, runsOwnDucks } from "./pond-standing.js";
import type { ChannelDoc } from "../cloud/store.js";

import { type AskUrgency } from "../shared/pond-wire.js";

import { memberIdOf, randomId, newKey, signedText, verifyText } from "./crypto.js";
import {
  memberPolicyView,
  START_FROM_ROOM,
  VIEWERS_CANT_START,
  TALK_IN_ROOM,
  type Action,
  type Context,
  type PondPolicy,
} from "./permissions.js";
import { PondRegistry } from "./pond-registry.js";

import { type StartAnswer, type StartPath, type StartVerdict } from "./start-decision.js";

import {
  ARTIFACT_CHUNK_BYTES,
  ARTIFACT_FETCH_PER_HOUR,
  ARTIFACT_ID,
  ARTIFACT_RESULT_TTL_MS,
  COMMAND_KINDS,
  DIFF_RESULT_TTL_MS,
  MAX_ARTIFACT_BYTES,
  readArtifactChunk,
  readArtifactsResult,
  type ArtifactsResult,
  type SharedArtifact,
  DOC_ID,
  FlotillaError,
  readDiffResult,
  type DiffResult,
  DUCK_HISTORY_MS,
  KEEP_EVENTS,
  MAX_PARTICIPANTS,
  sortParticipants,
  MAX_COMMAND_LIFE_MS,
  MAX_SKEW_MS,
  readCommand,
  keysOfMember,
  memberOfDevice,
  readThread,
  readThreadEvent,
  type CommandDoc,
  type Hold,
  type MemberDoc,
  type PondThread,
  type ThreadNeedsYou,
  type PresenceDoc,
  type Ripple,
  type RippleKind,
  type Role,
  type ThreadEvent,
} from "./types.js";

import type {
  AccessRequestView,
  CommandOutcome,
  FlotillaOptions,
  Identity,
  LocalPond,
  LocalThread,
  PendingStartView,
  PondSummary,
  PondView,
  StartDecision,
  VerifiedCommand,
} from "./service.js";
import { ACCESS_ENDED, CLOUD_DOWN, WAITING_FOR_KEY } from "./sentences.js";

// ThreadHub: the Pond's Ducks as this Mac serves and reads them: the thread list and the pond view (read model), the thread and
// event documents a Mac publishes, the commands, diffs and files a member asks a Duck's Mac for, and the starter's side that
// checks and runs them. Split out of FlotillaService (05.11): the bodies are the ones that lived there; what they reached into
// `this` for is the `ThreadHubHost` below. FlotillaService keeps every public name and delegates.

/** A Ripple a member writes to ask the owner's Mac to end one of their own devices: `removed my device <id>`. */
const DEVICE_REMOVE_PREFIX = "removed my device ";
/** Device Ripples (the request above, and older "added/removed a device" ones) are plumbing: no pond shows them. */
const isDeviceRipple = (text: string): boolean =>
  text.startsWith(DEVICE_REMOVE_PREFIX) || /(^|\s)(added|removed) a device$/.test(text);
/** What each command a member can send is, for `can`. There is no approve to map; `stop` is the Owner's alone (`can` refuses everyone else). */
const COMMAND_ACTION: Record<(typeof COMMAND_KINDS)[number], Action> = {
  message: "message-duck",
  steer: "message-duck",
  answer: "answer-question",
  diff: "request-diff",
  start: "start-duck",
  artifacts: "view-pond",
  artifact: "view-pond",
  stop: "stop",
  withdraw: "message-duck",
  "edit-queued": "message-duck",
  "steer-queued": "message-duck",
};

/** Said when anyone but the Owner asks a Mac to stop a Duck. */
const ONLY_OWNER_STOPS = "Only the Owner can stop a duck.";

/** Said when a member's Mac is asked for code in a remote pond (changes, diffs). */
export const REMOTE_NO_CODE = "This is a remote pond: you talk to their agents, and code stays on their Mac.";

export const VIEWERS_READ = "Viewers can read but not send.";
export const noMessageWithoutAsking = (starter: string): string =>
  `Only ${starter} can message this thread while it runs without asking.`;

export interface ThreadHubHost {
  accessOf(pondId: string): "owner" | "remote" | "git";
  activePond(id: string): LocalPond;
  allow(pond: LocalPond, action: Action, ctx: Context, message?: string, live?: Map<string, MemberDoc>): void;
  dedupe(
    pondId: string,
    memberId: string,
    key: string | undefined,
    run: () => Promise<string | undefined>,
  ): Promise<string | undefined>;
  docPath(pondId: string, kind: string, doc: string): string;
  emailField(): { email?: string };
  hasCloud(): boolean;
  holdsOf(pond: LocalPond, members: Map<string, MemberDoc>): Promise<Hold[]>;
  identity(): Identity & { id: string };
  keySeen(pondId: string, memberId: string, key: string | undefined): boolean;
  localThread(pondId: string, threadId: string): LocalThread | null;
  meIn(pond: LocalPond): Identity & { id: string };
  members(pond: LocalPond): Promise<Map<string, MemberDoc>>;
  nameIn(): string;
  needsCount(pond: LocalPond, threads: PondThread[]): number;
  now(): number;
  offlineLineOf(asOf: number): string;
  onAccessEnded(pond: LocalPond): Promise<"ok" | "removed" | "waiting" | "offline">;
  openDoc(pond: LocalPond, docPath: string, doc: ChannelDoc): unknown;
  ownerLabel(pond: LocalPond): string;
  policyOf(pond: LocalPond): PondPolicy;
  pond(id: string): LocalPond;
  put(pond: LocalPond, kind: string, docId: string, value: unknown): Promise<void>;
  putShared(pond: LocalPond, kind: string, docId: string, value: unknown): Promise<void>;
  readSigned(
    pond: LocalPond,
    kind: string,
    docId: string,
    doc: ChannelDoc,
    keyOf: (device: string) => string | string[] | null,
  ): { value: unknown; device: string } | null;
  rememberOwnerName(pond: LocalPond, members: Map<string, MemberDoc>): void;
  requestsView(
    pond: LocalPond,
    members: Map<string, MemberDoc>,
    me: { id: string; name: string },
    threads: PondThread[],
  ): AccessRequestView[];
  ripple(
    pondId: string,
    text: string,
    onBehalf?: { id: string; name: string },
    kind?: RippleKind,
    ref?: string,
  ): Promise<string>;
  save(): void;
  selfId(pond: LocalPond): string;
  shownName(pond: LocalPond, m: MemberDoc): string;
  standing(pond: LocalPond, live?: Map<string, MemberDoc>): PondStanding;
  standingOfMember(pond: LocalPond, m: { id: string; role: Role }): PondStanding;
  startAnswer(
    pondId: string,
    requester?: { id: string; role: Role },
    opts?: {
      heldHere?: boolean;
      kind?: "git" | "folder" | null;
      defaults?: () => StartAnswer["defaults"];
      ask?: boolean;
    },
  ): StartDecision;
  startDecision(pondId: string, opts: { path: StartPath }): StartVerdict;
  storeOf(pond: LocalPond): CloudStore;
  summary(pond: LocalPond, members: number, threads: number, needsYou: number): PondSummary;
  takeStartSlot(pondId: string, memberId: string): boolean;
  withConnection(row: PondSummary): PondSummary;
  within<T>(work: Promise<T>, ms: number, fallback: () => T | Promise<T>): Promise<T>;
  isAccessEnded(error: unknown): boolean;
  isOutage(error: unknown): boolean;
  visibility(pondId: string, threadId: string, isPrivate: boolean): void;
  rotate(pond: LocalPond, remaining: Map<string, MemberDoc>): Promise<void>;
  registry: PondRegistry;
  options: FlotillaOptions;
  budgetMs: number;
  ownerSeen: Map<string, boolean>;
}

export class ThreadHub {
  constructor(private readonly host: ThreadHubHost) {}

  private readonly commandChains = new Map<string, Promise<void>>();

  /** The starter is the Owner, or a member whose standing allows own Ducks (`run-own-duck`); an unknown starter is not. */
  private startersOwnThreadShows(pond: LocalPond, starter: MemberDoc | undefined): boolean {
    if (!starter) return false;
    return isOwnerMember(starter) || runsOwnDucks(this.host.standingOfMember(pond, starter));
  }

  async threadsOf(pond: LocalPond, known?: Map<string, MemberDoc>): Promise<PondThread[]> {
    const members = known ?? (await this.host.members(pond));
    const out: PondThread[] = [];
    for (const { id, doc } of await this.host.storeOf(pond).list(`channels/${pond.id}/threads`)) {
      const read = this.host.readSigned(pond, "threads", id, doc, (d) => keysOfMember(members.get(d)));
      const thread = read ? readThread(read.value) : null;
      if (!thread || thread.id !== id || thread.starter !== read!.device || thread.private) continue;
      const mine = this.host.localThread(pond.id, id);
      // Beta: a member's own-Mac thread shows only while its starter may run own Ducks here (flag AND their policy).
      if (thread.mode === "own" && !this.startersOwnThreadShows(pond, members.get(thread.starter))) continue;
      // Your own threads carry the freshest running set; someone else's carries what their Mac last published.
      out.push(
        mine
          ? {
              ...thread,
              ...this.shape(mine),
              ...(mine.waitingFor ? { waitingFor: mine.waitingFor } : {}),
              sessionId: mine.sessionId,
            }
          : thread,
      );
    }
    // Your own private threads show to you only.
    for (const [id, local] of Object.entries(pond.threads)) {
      if (!local.private) continue;
      const mine = this.host.standing(pond);
      if (local.mode === "own" && !mine.owner && !runsOwnDucks(mine)) continue;
      const me = this.host.meIn(pond);
      out.push({
        id,
        title: local.title,
        starter: me.id,
        starterName: me.name,
        nest: me.nest ?? "",
        agent: local.agent,
        model: local.model,
        state: local.state ?? "idle",
        private: true,
        mode: local.mode,
        sessionId: local.sessionId,
        updatedAt: this.host.now(),
        ...(local.permissionMode ? { permissionMode: local.permissionMode } : {}),
        ...(local.waitingFor ? { waitingFor: local.waitingFor } : {}),
        ...this.shape(local),
      });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title));
  }

  async threads(pondId: string): Promise<PondThread[]> {
    return this.threadsOf(this.host.activePond(pondId));
  }

  /** Whether a chat's permission mode lets members message it: only a chat that asks first can be steered by others. */
  private static asks(permissionMode: string | undefined): boolean {
    return permissionMode !== "bypassPermissions";
  }

  /** What a thread says about itself to this reader: derived here, never stored (docs/ponds.md, "Thread fields"). */
  private decorateThread(thread: PondThread, online: Set<string>, me: string): PondThread {
    const mine = thread.starter === me;
    const starterOnline = mine || online.has(thread.starter);
    const first = thread.starterName;
    let line: string;
    if (!starterOnline && thread.state !== "idle") line = `${first}'s Mac is offline`;
    else if (thread.state === "working") line = mine ? "Working on your Mac" : `Working on ${first}'s Mac`;
    else if (thread.state === "waiting") {
      line =
        thread.waitingFor === "question"
          ? "Waiting for an answer"
          : mine
            ? "Waiting for you to approve an edit"
            : `Waiting for ${first} to approve an edit`;
    } else if (thread.state === "error") line = "Stopped with an error";
    else line = !starterOnline ? `${first}'s Mac is offline` : "Ready for the next message";
    return {
      ...thread,
      asks: ThreadHub.asks(thread.permissionMode),
      waitingOn: thread.state === "waiting" ? (thread.waitingFor ?? "approval") : null,
      starterOnline,
      ...(thread.nest ? { nestName: thread.nest } : {}),
      stateLine: line,
    };
  }

  async view(pondId: string): Promise<PondView> {
    const pond = this.host.pond(pondId);
    if (pond.status !== "active") return this.idleView(pond);
    if (pond.local) return this.liveView(pond);
    // One that does not finish within the budget answers with the last good read, and carries on to refresh it.
    const work = this.readView(pond);
    work.catch(() => undefined);
    const view = await this.host.within(work, this.host.budgetMs, () => {
      const stale = this.staleView(pond);
      if (!stale) throw new FlotillaError(CLOUD_DOWN, 503);
      return stale;
    });
    const row = this.host.withConnection(view.pond);
    return { ...view, pond: row, ...(row.connection ? { connection: row.connection } : {}) };
  }

  /** A pond that is not (or not yet) the person's to read: its state and the sentence for it, and nothing else. */
  private idleView(pond: LocalPond): PondView {
    const me = this.host.meIn(pond);
    return {
      pond: this.host.summary(pond, 0, 0, 0),
      cloud: this.host.hasCloud(),
      members: [],
      threads: [],
      ripples: [],
      presence: [],
      holds: [],
      me: {
        id: me.id,
        name: me.name,
        role: pond.role,
        nest: me.nest,
        can: this.host.standing(pond).canAll(),
        askable: this.host.standing(pond).askableAll(),
      },
    };
  }

  private staleView(pond: LocalPond): PondView | null {
    const snap = this.host.registry.snapshot(pond.id);
    if (!snap?.view) return null;
    const { counts } = snap;
    // A snapshot an older daemon wrote may lack `me.can`: filled here the way the live view does.
    const saved = snap.view.me as Partial<PondView["me"]> & Pick<PondView["me"], "id">;
    return {
      ...snap.view,
      me: { ...snap.view.me, can: saved.can ?? this.host.standing(pond).canAll() },
      pond: {
        ...this.host.summary(pond, counts.members, counts.threads, counts.needsYou),
        offline: true,
        asOf: snap.asOf,
        offlineLine: this.host.offlineLineOf(snap.asOf),
      },
      offline: true,
      asOf: snap.asOf,
      offlineLine: this.host.offlineLineOf(snap.asOf),
    };
  }

  private async readView(pond: LocalPond): Promise<PondView> {
    try {
      const view = await this.liveView(pond);
      this.host.registry.remember(pond.id, {
        counts: { members: view.members.length, threads: view.threads.length, needsYou: view.pond.needsYou },
        view: this.metadataOnly(view),
      });
      return view;
    } catch (error) {
      if (this.host.isAccessEnded(error)) {
        const verdict = await this.host.onAccessEnded(pond);
        if (verdict === "removed") return this.idleView(pond);
        if (verdict === "ok") return this.liveView(pond);
        if (verdict === "waiting") {
          const stale = this.staleView(pond);
          if (stale) return stale;
          throw new FlotillaError(WAITING_FOR_KEY, 503);
        }
      } else if (!this.host.isOutage(error)) {
        throw error;
      }
      const stale = this.staleView(pond);
      if (stale) return stale;
      throw error instanceof FlotillaError && error.status >= 500 ? error : new FlotillaError(CLOUD_DOWN, 503);
    }
  }

  /** What may rest on disk: names, titles and the Ripples feed. No presence, holds, pending joins or session ids. */
  private metadataOnly(view: PondView): PondView {
    return {
      ...view,
      pond: { ...view.pond },
      threads: view.threads.map((t) => {
        const copy = { ...t };
        delete copy.sessionId;
        return copy;
      }),
      presence: [],
      holds: [],
    };
  }

  private async liveView(pond: LocalPond): Promise<PondView> {
    const me = this.host.meIn(pond);
    if (pond.local) {
      // Same page as a published pond: a flock of just you, no threads or Ripples in the cloud yet.
      return {
        pond: this.host.summary(pond, 1, 0, 0),
        cloud: this.host.hasCloud(),
        members: [
          {
            id: me.id,
            name: me.name,
            ...this.host.emailField(),
            role: "owner",
            fixed: true,
            nest: me.nest,
            nestName: me.nest,
            client: me.nest === null ? "web" : "mac",
            online: true,
            lastSeenAt: this.host.now(),
            you: true,
          },
        ],
        threads: [],
        ripples: [],
        presence: [],
        holds: [],
        me: {
          id: me.id,
          name: me.name,
          role: pond.role,
          nest: me.nest,
          can: this.host.standing(pond).canAll(),
          askable: this.host.standing(pond).askableAll(),
          policy: memberPolicyView(this.host.policyOf(pond), this.host.selfId(pond)),
        },
        policy: this.host.policyOf(pond),
      };
    }
    const members = await this.host.members(pond);
    if (members.size === 0 || (!this.host.standing(pond).owner && !memberOfDevice(members, this.host.identity().id))) {
      throw new FlotillaError(ACCESS_ENDED, 403, { access: "ended" });
    }
    this.host.rememberOwnerName(pond, members);
    if (this.host.standing(pond).owner && pond.rotationPending) {
      // A removal whose new key did not finish going out: finished here, quietly, the next time anyone looks.
      try {
        await this.host.rotate(pond, members);
        delete pond.rotationPending;
        this.host.save();
      } catch {
        // Still pending; the next view or a retry of the removal tries again.
      }
    }
    // Everything here is independent of everything else: one round trip's time, not ten.
    const [holds, threadsRead, live, seenRows] = await Promise.all([
      this.host.holdsOf(pond, members),
      this.threadsOf(pond, members),
      this.host.options.presenceOf ? this.host.options.presenceOf(pond.id).catch(() => []) : Promise.resolve([]),
      this.host.options.memberLastSeen
        ? this.host.options.memberLastSeen(pond.id).catch(() => null)
        : Promise.resolve(null),
    ]);
    const now = this.host.now();
    // Who is online comes from the live connections (#121); this Mac is always online to itself.
    const presence: PresenceDoc[] = [];
    const beat = new Map<string, number>();
    const online = new Set<string>([me.id]);
    for (const l of live) {
      if (!members.has(l.memberId)) continue;
      if (l.online) online.add(l.memberId);
      if (l.lastSeenAt) beat.set(l.memberId, l.lastSeenAt);
      this.host.ownerSeen.set(pond.id, this.host.standing(pond).owner || online.has(memberIdOf(pond.ownerKey)));
    }
    // The Ripples feed is this Owner's Mac's own record of what happened (the Room carries the same lines).
    const ripples: Ripple[] = [...(pond.recent ?? [])];
    ripples.sort((a, b) => b.at - a.at);
    const threads = threadsRead.map((t) => this.decorateThread(t, online, me.id));
    const needsYou = this.host.needsCount(pond, threads);
    const requests = this.host.requestsView(pond, members, me, threads);
    // The older `starts` list: the open start-duck requests, in the shape clients already read.
    const starts: PendingStartView[] = requests
      .filter((r) => r.state === "open" && r.action === "start-duck")
      .map(({ requestId, memberId, name, title, text, at, mine }) => ({
        requestId,
        memberId,
        name,
        title,
        ...(text !== undefined ? { text } : {}),
        at,
        mine,
      }));
    return {
      pond: this.host.summary(pond, members.size, threads.length, needsYou),
      cloud: this.host.hasCloud(),
      ...(starts.length ? { starts } : {}),
      ...(requests.length ? { requests } : {}),
      members: [...members.values()].map((m) => ({
        id: m.id,
        name: this.host.shownName(pond, m),
        // Under the name and on hover: the account's email (this Mac's own account for you, else what the document says).
        ...(m.id === me.id ? this.host.emailField() : m.email ? { email: m.email } : {}),
        role: m.role,
        fixed: isOwnerMember(m),
        nest: m.nest,
        nestName: m.nest,
        client: m.client ?? (m.nest === null ? "web" : "mac"),
        policy: memberPolicyView(this.host.policyOf(pond), m.id),
        can: this.host.standingOfMember(pond, m).canAll(),
        online: online.has(m.id),
        // A person once. Nothing about their devices is in a pond (docs/ponds.md, "Members are accounts").
        ...seenField(m, me.id, now, beat.get(m.id), seenRows, this.lastPostOf(pond, m.id)),
        you: m.id === me.id,
      })),
      threads,
      ripples: ripples
        .filter((r) => !isDeviceRipple(r.text))
        .slice(0, 50)
        .map((r) => this.rippleView(pond, r, members)),
      presence,
      holds: holds.map((h) => ({ ...h, heldBy: h.by, heldByName: h.byName })),
      me: {
        id: me.id,
        name: this.host.nameIn(),
        role: pond.role,
        nest: me.nest,
        can: this.host.standing(pond).canAll(),
        askable: this.host.standing(pond).askableAll(),
        policy: memberPolicyView(this.host.policyOf(pond), this.host.selfId(pond)),
      },
      policy: this.host.policyOf(pond),
    };
  }

  /**
   * A Ripple as a surface draws it: "<actorName or You> <text>". The name is the member it is about (the Mac that wrote it
   * says so for another member's answer or joining), else the signer's, from the flock; a name already at the start of an
   * older Ripple's text is not said twice, and a thread's title never shows once that thread is private.
   */
  private rippleView(pond: LocalPond, r: Ripple, members: Map<string, MemberDoc>): Ripple & { actorName?: string } {
    const actor = members.get(r.actor);
    const actorName = r.onBehalf?.name ?? (actor ? this.host.shownName(pond, actor) : undefined);
    let text = r.text;
    if (actorName && text.toLowerCase().startsWith(`${actorName.toLowerCase()} `))
      text = text.slice(actorName.length + 1);
    // Ripples written before names were left out of them: "<name> made the pond".
    for (const t of Object.values(pond.threads)) {
      if (t.private && t.title && text.includes(t.title)) text = text.replace(t.title, "a private thread");
    }
    return { ...r, text, ...(actorName ? { actorName } : {}) };
  }

  /** The newest Room post a member wrote in the Pond's project; a lookup that fails reads as none. */
  private lastPostOf(pond: LocalPond, memberId: string): number | null {
    if (!pond.projectId) return null;
    try {
      return this.host.options.lastPostAt?.(pond.projectId, memberId) ?? null;
    } catch {
      return null;
    }
  }

  /** The Owner's name and whether their Mac is up, from the members already read. */
  async ownerStanding(pond: LocalPond, members: Map<string, MemberDoc>): Promise<{ name: string; online: boolean }> {
    const ownerId = memberIdOf(pond.ownerKey);
    const owner = members.get(ownerId);
    const ownerName = owner ? owner.name : this.host.ownerLabel(pond);
    if (this.host.standing(pond).owner) return { name: ownerName, online: true };
    // Without a live-connection source there is nothing to say the Owner's Mac is away: say nothing.
    const live = this.host.options.presenceOf ? await this.host.options.presenceOf(pond.id).catch(() => null) : null;
    if (!live) return { name: ownerName, online: true };
    const up = live.some((l) => l.memberId === ownerId && l.online);
    this.host.ownerSeen.set(pond.id, up);
    return { name: ownerName, online: up };
  }

  // threads (the starter's side)

  async publishThread(
    pondId: string,
    input: {
      sessionId: string;
      title: string;
      agent: string;
      model: string;
      mode: "own" | "shared";
      private?: boolean;
      permissionMode?: string;
      state?: PondThread["state"];
      duckName?: string;
      duckId?: string;
      open?: boolean;
      workspace?: string;
      branch?: string;
      /** A member asked for this thread: it is theirs to see first, and the Ripple says they started it. */
      requester?: { memberId: string; requestId: string; name: string };
    },
  ): Promise<PondThread> {
    const pond = this.host.activePond(pondId);
    this.host.allow(pond, "start-thread", {}, VIEWERS_READ);
    // Stashed: a member's own thread (their agent on their Mac) is never published unless SQUEAK_POND_OWN_THREADS is on.
    if (input.mode === "own" && !input.requester) {
      const may = this.host.startDecision(pondId, { path: "publish" });
      if (!may.may) throw new FlotillaError(may.refusal!.sentence, 403);
    }
    if (this.host.identity().nest === null)
      throw new FlotillaError("A web guest has no machine to run a thread on.", 403);
    const threadId = randomId(10);
    pond.threads[threadId] = {
      sessionId: input.sessionId,
      private: input.private === true,
      mode: input.mode,
      title: input.title,
      agent: input.agent,
      model: input.model,
      ...(input.duckName ? { duckName: input.duckName } : {}),
      ...(input.duckId ? { duckId: input.duckId } : {}),
      ...(input.open !== undefined ? { open: input.open } : {}),
      ...(input.workspace ? { workspace: input.workspace } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
      ...(input.requester
        ? { requester: { memberId: input.requester.memberId, requestId: input.requester.requestId } }
        : {}),
      participants: [
        { memberId: this.host.selfId(pond), name: this.host.nameIn(), lastAt: new Date(this.host.now()).toISOString() },
      ],
      seq: 0,
      batches: [],
    };
    this.host.save();
    pond.threads[threadId]!.state = input.state ?? "idle";
    const thread = this.threadDoc(pond, threadId, input.state ?? "idle", input.permissionMode);
    if (!pond.threads[threadId]!.private) {
      await this.host.putShared(pond, "threads", threadId, thread);
      // A private thread says nothing to the pond, its title least of all.
      const rippleId = await this.host
        .ripple(
          pondId,
          `${input.mode === "own" || input.requester ? "started" : "shared"} ${input.title}`,
          input.requester ? { id: input.requester.memberId, name: input.requester.name } : undefined,
        )
        .catch(() => undefined);
      if (rippleId) pond.threads[threadId]!.rippleId = rippleId;
      this.host.save();
    }
    return { ...thread, private: input.private === true, sessionId: input.sessionId };
  }

  threadDoc(pond: LocalPond, threadId: string, state: PondThread["state"], permissionMode?: string): PondThread {
    const local = pond.threads[threadId]!;
    const me = this.host.meIn(pond);
    if (permissionMode) local.permissionMode = permissionMode;
    permissionMode ??= local.permissionMode;
    return {
      id: threadId,
      title: local.title,
      starter: me.id,
      starterName: this.host.nameIn(),
      nest: me.nest ?? "",
      agent: local.agent,
      model: local.model,
      state,
      private: false,
      mode: local.mode,
      updatedAt: this.host.now(),
      ...(local.duckName ? { duckName: local.duckName } : {}),
      ...(local.duckId ? { duckId: local.duckId } : {}),
      ...(local.open !== undefined ? { open: local.open } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      ...(state === "waiting" && local.waitingFor ? { waitingFor: local.waitingFor } : {}),
      ...(state === "waiting" && local.needsYou
        ? {
            status: {
              needsYou: { reason: local.needsYou, ...(local.needsUrgency ? { urgency: local.needsUrgency } : {}) },
            },
          }
        : {}),
      ...this.shape(local),
    };
  }

  /** The fields a thread carries beyond its basics: workspace, branch and who has taken part (newest first). */
  private shape(local: LocalThread): Pick<PondThread, "workspace" | "branch" | "participants" | "requester"> {
    return {
      ...(local.workspace ? { workspace: local.workspace } : {}),
      ...(local.branch ? { branch: local.branch } : {}),
      ...(local.requester ? { requester: local.requester } : {}),
      ...(local.participants ? { participants: sortParticipants(local.participants) } : {}),
    };
  }

  /**
   * A member's message ran in one of this Mac's threads: remember them (running set, saved with the pond state, so
   * no history is re-read). Republishes the thread document only when someone new joined.
   */
  async noteParticipant(
    pondId: string,
    threadId: string,
    who: { id: string; name: string },
    at: number,
    state: PondThread["state"] = "idle",
  ): Promise<void> {
    const pond = this.host.pond(pondId);
    const local = pond.threads[threadId];
    if (!local) return;
    const list = (local.participants ??= [
      { memberId: this.host.selfId(pond), name: this.host.identity().name, lastAt: new Date(at).toISOString() },
    ]);
    const lastAt = new Date(at).toISOString();
    const known = list.find((p) => p.memberId === who.id);
    if (known) {
      if (Date.parse(lastAt) > (Date.parse(known.lastAt) || 0)) known.lastAt = lastAt;
      known.name = who.name;
      this.host.save();
      return;
    }
    list.push({ memberId: who.id, name: who.name, lastAt });
    if (list.length > MAX_PARTICIPANTS) {
      list.sort((a, b) => (Date.parse(b.lastAt) || 0) - (Date.parse(a.lastAt) || 0));
      list.length = MAX_PARTICIPANTS;
    }
    this.host.save();
    if (!local.private && pond.status === "active") {
      await this.host
        .putShared(pond, "threads", threadId, this.threadDoc(pond, threadId, state))
        .catch(() => undefined);
    }
  }

  /** Rewrites one of this Mac's thread documents (state, title, mode). */
  async updateThread(
    pondId: string,
    threadId: string,
    patch: {
      state: PondThread["state"];
      title?: string;
      permissionMode?: string;
      waitingFor?: "approval" | "question" | null;
      needsYou?: ThreadNeedsYou | null;
      urgency?: AskUrgency | null;
      duckName?: string;
      duckId?: string;
      open?: boolean;
    },
  ): Promise<void> {
    const pond = this.host.activePond(pondId);
    const local = pond.threads[threadId];
    if (!local) throw new FlotillaError("no such thread", 404);
    if (patch.title) local.title = patch.title;
    if (patch.duckName) local.duckName = patch.duckName;
    if (patch.duckId) local.duckId = patch.duckId;
    if (patch.open !== undefined) local.open = patch.open;
    local.state = patch.state;
    if (patch.waitingFor === null || patch.state !== "waiting") delete local.waitingFor;
    else if (patch.waitingFor) local.waitingFor = patch.waitingFor;
    if (patch.needsYou === null || patch.state !== "waiting") delete local.needsYou;
    else if (patch.needsYou) local.needsYou = patch.needsYou;
    if (patch.urgency === null || patch.state !== "waiting") delete local.needsUrgency;
    else if (patch.urgency) local.needsUrgency = patch.urgency;
    if (patch.permissionMode) local.permissionMode = patch.permissionMode;
    this.host.save();
    if (!local.private)
      await this.host.putShared(
        pond,
        "threads",
        threadId,
        this.threadDoc(pond, threadId, patch.state, patch.permissionMode),
      );
  }

  async setThreadPrivate(
    pondId: string,
    threadId: string,
    isPrivate: boolean,
    state: PondThread["state"] = "idle",
  ): Promise<void> {
    const pond = this.host.activePond(pondId);
    const local = pond.threads[threadId];
    this.host.allow(pond, "set-private", { thread: { starter: local ? this.host.identity().id : "", private: false } });
    if (!local) return;
    if (local.private === isPrivate) return;
    local.private = isPrivate;
    this.host.save();
    if (pond.local) {
      // Nothing was published, so nothing to take back; only its title leaves the feed.
      if (isPrivate && local.rippleId) {
        pond.recent = (pond.recent ?? []).filter((r) => r.id !== local.rippleId);
        delete local.rippleId;
        this.host.save();
      }
      this.host.visibility(pondId, threadId, isPrivate);
      return;
    }
    const store = this.host.storeOf(pond);
    if (isPrivate) {
      // Its title is not left behind in the feed.
      if (local.rippleId) {
        pond.recent = (pond.recent ?? []).filter((r) => r.id !== local.rippleId);
        delete local.rippleId;
      }
      await store.delete(this.host.docPath(pond.id, "threads", threadId));
      for (const { id } of await store.list(`channels/${pond.id}/tevents`)) {
        if (id.startsWith(`${threadId}-`)) await store.delete(this.host.docPath(pond.id, "tevents", id));
      }
      local.batches = [];
      this.host.save();
    } else {
      await this.host.putShared(pond, "threads", threadId, this.threadDoc(pond, threadId, state));
    }
    this.host.visibility(pondId, threadId, isPrivate);
  }

  /** Reserves `count` sequence numbers for a thread's next events; returns the first. */
  allocSeq(pondId: string, threadId: string, count: number): number {
    const local = this.host.pond(pondId).threads[threadId];
    if (!local) throw new FlotillaError("no such thread", 404);
    const first = local.seq + 1;
    local.seq += count;
    this.host.save();
    return first;
  }

  /**
   * One batch of events, one document; then the thread keeps the last 30 days of them (and never more than `KEEP_EVENTS`). What is
   * published is only what a person reads: messages and short step labels. A tool's output, a diff or a file is never in an event;
   * a Member opening one asks the Owner's Mac (`diff` and `artifact` commands) and is told when that Mac is away.
   */
  async publishEvents(pondId: string, threadId: string, events: ThreadEvent[]): Promise<void> {
    if (events.length === 0) return;
    const pond = this.host.activePond(pondId);
    const local = pond.threads[threadId];
    if (!local) throw new FlotillaError("no such thread", 404);
    // Events are what a Member reads from the cloud; a Pond only on this Mac has no Members.
    if (local.private || pond.local) return;
    const first = events[0]!.seq;
    const last = events[events.length - 1]!.seq;
    await this.host.putShared(pond, "tevents", `${threadId}-${first}`, { events });
    local.batches.push([first, last]);
    const times = [...(local.batchAt ?? []), events[events.length - 1]!.at];
    while (times.length < local.batches.length) times.unshift(0); // older records: unknown, kept until counted out
    local.batchAt = times;
    let total = local.batches.reduce((n, [a, b]) => n + (b - a + 1), 0);
    const cutoff = this.host.now() - DUCK_HISTORY_MS;
    // Whatever is older than 30 days goes (wherever it sits in the list), then the oldest while over the safety ceiling.
    for (let i = local.batches.length - 1; i >= 0; i--) {
      if (!(local.batchAt[i]! > 0 && local.batchAt[i]! < cutoff)) continue;
      const [a, b] = local.batches.splice(i, 1)[0]!;
      local.batchAt.splice(i, 1);
      total -= b - a + 1;
      await this.host.storeOf(pond).delete(this.host.docPath(pond.id, "tevents", `${threadId}-${a}`));
    }
    while (local.batches.length > 1 && total - (local.batches[0]![1] - local.batches[0]![0] + 1) >= KEEP_EVENTS) {
      const [a, b] = local.batches.shift()!;
      local.batchAt.shift();
      total -= b - a + 1;
      await this.host.storeOf(pond).delete(this.host.docPath(pond.id, "tevents", `${threadId}-${a}`));
    }
    this.host.save();
  }

  /** Events after `after`, in order, for any member; `gap` says what a resume missed was pruned. */
  async readEvents(
    pondId: string,
    threadId: string,
    after = 0,
  ): Promise<{ events: ThreadEvent[]; lastSeq: number; gap: boolean }> {
    const pond = this.host.activePond(pondId);
    const members = await this.host.members(pond);
    const threadDoc = await this.host.storeOf(pond).get(this.host.docPath(pond.id, "threads", threadId));
    const threadRead = threadDoc
      ? this.host.readSigned(pond, "threads", threadId, threadDoc, (d) => keysOfMember(members.get(d)))
      : null;
    const thread = threadRead ? readThread(threadRead.value) : null;
    if (!thread || thread.private) {
      const mine = pond.threads[threadId];
      if (!mine) throw new FlotillaError("no such thread", 404);
    }
    const starter = thread?.starter ?? this.host.selfId(pond);
    const starterKey = keysOfMember(members.get(starter));
    if (starterKey.length === 0) throw new FlotillaError("no such thread", 404);
    const events: ThreadEvent[] = [];
    for (const { id, doc } of await this.host.storeOf(pond).list(`channels/${pond.id}/tevents`)) {
      if (!id.startsWith(`${threadId}-`)) continue;
      const read = this.host.readSigned(pond, "tevents", id, doc, (d) => (d === starter ? starterKey : null));
      const batch = read && (read.value as { events?: unknown[] }).events;
      if (!Array.isArray(batch)) continue;
      for (const raw of batch) {
        const ev = readThreadEvent(raw);
        if (ev && ev.seq > after) events.push(ev);
      }
    }
    events.sort((a, b) => a.seq - b.seq);
    // `author` marks a teammate's message; the starter's own words carry none.
    for (const ev of events) if (ev.type === "user" && ev.by === starter) delete ev.author;
    return {
      events,
      lastSeq: events.length ? events[events.length - 1]!.seq : after,
      gap: events.length > 0 && events[0]!.seq > after + 1 && after > 0,
    };
  }

  // commands: a member asks, the starter's Mac decides

  /** Signs and writes a command for a thread someone else started. Nothing runs until the starter's Mac verifies it. */
  async sendCommand(
    pondId: string,
    threadId: string,
    input: {
      kind: (typeof COMMAND_KINDS)[number];
      text?: string;
      requestId?: string;
      answer?: string;
      path?: string;
      queuedId?: string;
    },
    lifeMs = 5 * 60_000,
  ): Promise<string> {
    return (await this.sendCommandTo(pondId, threadId, input, lifeMs)).id;
  }

  /** `sendCommand`, saying whose thread it went to. */
  async sendCommandTo(
    pondId: string,
    threadId: string,
    input: {
      kind: (typeof COMMAND_KINDS)[number];
      text?: string;
      requestId?: string;
      answer?: string;
      path?: string;
      queuedId?: string;
    },
    lifeMs = 5 * 60_000,
  ): Promise<{ id: string; starterName: string }> {
    const pond = this.host.activePond(pondId);
    this.host.allow(
      pond,
      COMMAND_ACTION[input.kind],
      { thread: { starter: "", private: false }, via: "direct" },
      VIEWERS_READ,
      await this.host.members(pond),
    );
    const me = this.host.meIn(pond);
    const threads = await this.threadsOf(pond);
    const thread = threads.find((t) => t.id === threadId);
    if (!thread || thread.private) throw new FlotillaError("That thread is no longer shared with the pond.", 404);
    if (thread.starter === me.id) throw new FlotillaError("That is your own thread.");
    if ((input.kind === "message" || input.kind === "steer") && !ThreadHub.asks(thread.permissionMode)) {
      throw new FlotillaError(noMessageWithoutAsking(thread.starterName), 403, { refused: true });
    }
    const now = this.host.now();
    const cmd: CommandDoc = {
      id: randomId(12),
      kind: input.kind,
      threadId,
      issuedAt: now,
      expiresAt: now + Math.min(lifeMs, MAX_COMMAND_LIFE_MS),
      nonce: randomId(12),
      key: newKey(),
      ...(input.text !== undefined ? { text: input.text } : {}),
      ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
      ...(input.answer !== undefined ? { answer: input.answer } : {}),
      ...(input.path !== undefined ? { path: input.path } : {}),
      ...(input.queuedId !== undefined ? { queuedId: input.queuedId } : {}),
    };
    await this.host.put(pond, "tcmds", cmd.id, cmd);
    return { id: cmd.id, starterName: thread.starterName };
  }

  /** A member's Mac asks this thread's starter for what changed (and, with a path, that file's patch). Nothing polls. */
  async requestDiff(pondId: string, threadId: string, path?: string): Promise<{ requestId: string }> {
    // A remote pond shows no code: this Mac never asks for a diff there (the owner's caps are a separate switch).
    if (this.host.accessOf(pondId) === "remote") throw new FlotillaError(REMOTE_NO_CODE, 403);
    const requestId = await this.sendCommand(pondId, threadId, {
      kind: "diff",
      ...(path ? { path: path.slice(0, 500) } : {}),
    });
    return { requestId };
  }

  /**
   * The starter's answer to a `diff` command: sealed with the pond key and signed by the starter, in `tevents` beside the
   * thread's events (`<thread>-r<command id>`; the event reader skips it), deleted after `DIFF_RESULT_TTL_MS`.
   */
  async publishDiffResult(
    pondId: string,
    threadId: string,
    input: Omit<DiffResult, "id" | "threadId" | "at" | "expiresAt"> & { id: string },
  ): Promise<DiffResult> {
    const pond = this.host.activePond(pondId);
    const local = pond.threads[threadId];
    if (!local || local.private) throw new FlotillaError("no such thread", 404);
    const at = this.host.now();
    const result: DiffResult = { ...input, threadId, at, expiresAt: at + DIFF_RESULT_TTL_MS };
    const doc = `${threadId}-r${input.id}`;
    if (!DOC_ID.test(doc)) throw new FlotillaError("not a command this Mac runs");
    await this.host.put(pond, "tevents", doc, { result });
    (pond.results ??= []).push({ doc, until: result.expiresAt });
    this.host.save();
    const timer = setTimeout(
      () => void this.deleteResult(pond.id, doc).catch(() => undefined),
      DIFF_RESULT_TTL_MS + 1000,
    );
    timer.unref?.();
    return result;
  }

  private async deleteResult(pondId: string, doc: string): Promise<void> {
    const pond = this.host.registry.get(pondId);
    if (!pond) return;
    await this.host.storeOf(pond).delete(this.host.docPath(pond.id, "tevents", doc));
    pond.results = (pond.results ?? []).filter((r) => r.doc !== doc);
    this.host.save();
  }

  /** Results past their time are deleted (from the list this Mac keeps: no listing of the cloud). */
  private sweepResults(pond: LocalPond): void {
    const now = this.host.now();
    for (const r of [...(pond.results ?? [])]) {
      if (r.until <= now) void this.deleteResult(pond.id, r.doc).catch(() => undefined);
    }
  }

  /** The answer to a diff request, or null while the starter's Mac has not written it (or it has expired or was withdrawn). */
  async diffResult(pondId: string, threadId: string, requestId: string): Promise<DiffResult | null> {
    const pond = this.host.activePond(pondId);
    const doc = `${threadId}-r${requestId}`;
    if (!DOC_ID.test(doc)) throw new FlotillaError("not a request");
    const members = await this.host.members(pond);
    const threads = await this.threadsOf(pond, members);
    const thread = threads.find((th) => th.id === threadId);
    // A thread that went private is gone for everyone but its starter, results included.
    if (!thread) return null;
    const starterKey = keysOfMember(members.get(thread.starter));
    const raw = await this.host.storeOf(pond).get(this.host.docPath(pond.id, "tevents", doc));
    if (!raw || starterKey.length === 0) return null;
    const read = this.host.readSigned(pond, "tevents", doc, raw, (d) => (d === thread.starter ? starterKey : null));
    const result = read ? readDiffResult(read.value) : null;
    if (!result || result.id !== requestId || result.threadId !== threadId) return null;
    return result.expiresAt > this.host.now() ? result : null;
  }

  // artifacts: the owner's outputs, for a member who cannot see code (docs/ponds.md, "Artifacts across Macs")

  /** The chats of this pond that are private on this Mac: nothing they made is ever handed to a member. */
  privateSessionIds(pondId: string): Set<string> {
    const out = new Set<string>();
    for (const th of Object.values(this.host.pond(pondId).threads)) if (th.private) out.add(th.sessionId);
    return out;
  }

  /** 16.2b: whether this chat is private in any pond of the project (the narrow question the Room's trace lines ask). */
  isPrivateDuck(projectId: string, sessionId: string): boolean {
    return !!this.host.registry.findOfProject(projectId, (p) =>
      Object.values(p.threads).some((th) => th.private && th.sessionId === sessionId),
    );
  }

  /** A member's Mac asks the pond owner's Mac for its artifacts (`kind: "artifacts"`) or one file (`"artifact"`). */
  async requestArtifacts(pondId: string, id?: string): Promise<{ requestId: string; ownerName: string }> {
    const pond = this.host.activePond(pondId);
    if (this.host.standing(pond).owner) throw new FlotillaError("That is your own Mac: its artifacts are here.");
    if (id !== undefined && !ARTIFACT_ID.test(id)) throw new FlotillaError("not an artifact");
    this.host.allow(pond, "view-pond", {}, VIEWERS_READ);
    const members = await this.host.members(pond);
    const owner = members.get(memberIdOf(pond.ownerKey));
    if (!owner) throw new FlotillaError("Can't reach Squeak's cloud.", 503);
    const now = this.host.now();
    const cmd: CommandDoc = {
      id: randomId(12),
      kind: id ? "artifact" : "artifacts",
      threadId: "",
      issuedAt: now,
      expiresAt: now + 5 * 60_000,
      nonce: randomId(12),
      key: newKey(),
      ...(id ? { path: id } : {}),
    };
    await this.host.put(pond, "tcmds", cmd.id, cmd);
    return { requestId: cmd.id, ownerName: owner.name };
  }

  /**
   * The owner's answer: a file's chunks first (so a result that exists means every chunk does), then the result document.
   * All are deleted after `ARTIFACT_RESULT_TTL_MS`.
   */
  async publishArtifactsResult(
    pondId: string,
    input: {
      id: string;
      to: string;
      items: SharedArtifact[];
      file?: { path: string; name: string; kind: string; bytes: Buffer };
    },
  ): Promise<ArtifactsResult> {
    const pond = this.host.activePond(pondId);
    const doc = `art-r${input.id}`;
    if (!DOC_ID.test(doc) || !this.host.standing(pond).owner) throw new FlotillaError("not a command this Mac runs");
    const at = this.host.now();
    const expiresAt = at + ARTIFACT_RESULT_TTL_MS;
    const docs: string[] = [];
    let file: ArtifactsResult["file"];
    if (input.file) {
      const bytes = input.file.bytes;
      if (bytes.length > MAX_ARTIFACT_BYTES) throw new FlotillaError("That file is too large to send.");
      const chunks = Math.ceil(bytes.length / ARTIFACT_CHUNK_BYTES);
      for (let i = 0; i < chunks; i++) {
        const piece = bytes.subarray(i * ARTIFACT_CHUNK_BYTES, (i + 1) * ARTIFACT_CHUNK_BYTES);
        const chunkDoc = `${doc}-${i}`;
        await this.host.put(pond, "tevents", chunkDoc, {
          chunk: { id: input.id, n: i, data: piece.toString("base64") },
        });
        docs.push(chunkDoc);
        (pond.results ??= []).push({ doc: chunkDoc, until: expiresAt });
      }
      file = {
        path: input.file.path,
        name: input.file.name,
        kind: input.file.kind,
        size: bytes.length,
        chunks,
        sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
      };
    }
    const result: ArtifactsResult = {
      id: input.id,
      to: input.to,
      at,
      expiresAt,
      ownerName: this.host.meIn(pond).name,
      items: input.items,
      ...(file ? { file } : {}),
    };
    await this.host.put(pond, "tevents", doc, { artifacts: result });
    docs.push(doc);
    (pond.results ??= []).push({ doc, until: expiresAt });
    this.host.save();
    const timer = setTimeout(
      () => void Promise.all(docs.map((d) => this.deleteResult(pond.id, d).catch(() => undefined))),
      ARTIFACT_RESULT_TTL_MS + 1000,
    );
    timer.unref?.();
    return result;
  }

  /** The owner's refusal of one request, kept short and fixed (a file gone, too large): the member's Mac shows it. */
  async publishArtifactsRefusal(pondId: string, id: string, to: string, error: string): Promise<void> {
    const pond = this.host.activePond(pondId);
    const doc = `art-r${id}`;
    if (!DOC_ID.test(doc) || !this.host.standing(pond).owner) return;
    const at = this.host.now();
    const result: ArtifactsResult = {
      id,
      to,
      at,
      expiresAt: at + ARTIFACT_RESULT_TTL_MS,
      ownerName: this.host.meIn(pond).name,
      items: [],
      error,
    };
    await this.host.put(pond, "tevents", doc, { artifacts: result });
    (pond.results ??= []).push({ doc, until: result.expiresAt });
    this.host.save();
    const timer = setTimeout(
      () => void this.deleteResult(pond.id, doc).catch(() => undefined),
      ARTIFACT_RESULT_TTL_MS + 1000,
    );
    timer.unref?.();
  }

  /** The owner's answer to an `artifacts` / `artifact` request, or null until its Mac writes it (or after it expires). */
  async artifactsResult(pondId: string, requestId: string): Promise<ArtifactsResult | null> {
    const pond = this.host.activePond(pondId);
    const doc = `art-r${requestId}`;
    if (!DOC_ID.test(doc)) throw new FlotillaError("not a request");
    const members = await this.host.members(pond);
    const ownerId = memberIdOf(pond.ownerKey);
    const ownerKey = keysOfMember(members.get(ownerId));
    const raw = await this.host.storeOf(pond).get(this.host.docPath(pond.id, "tevents", doc));
    if (!raw || ownerKey.length === 0) return null;
    const read = this.host.readSigned(pond, "tevents", doc, raw, (d) => (d === ownerId ? ownerKey : null));
    const result = read ? readArtifactsResult(read.value) : null;
    if (!result || result.id !== requestId) return null;
    return result.expiresAt > this.host.now() ? result : null;
  }

  /** Forgets the files downloaded for a Pond this device is out of. */
  forgetDownloads(pondId: string): void {
    for (const key of [...this.downloads.keys()]) if (key.startsWith(`${pondId}:`)) this.downloads.delete(key);
  }

  private readonly downloads = new Map<string, { chunks: Buffer[]; busy: Promise<void> | null; done?: string }>();

  /**
   * A member's Mac reads the file the owner sent: chunk by chunk (a poll takes what it can in a few seconds), checked
   * against the size and hash the owner signed, then kept under `<support>/artifact-cache/<pond>/` (pruned). Answers
   * `{ ready: false, progress? }` until the whole file is here, then `{ ready: true, file }` with the local path.
   */
  async artifactFile(
    pondId: string,
    requestId: string,
  ): Promise<{
    ready: boolean;
    error?: string;
    progress?: { have: number; total: number };
    file?: { path: string; name: string; kind: string; size: number; ownerName?: string };
  }> {
    const result = await this.artifactsResult(pondId, requestId);
    if (!result) return { ready: false };
    if (result.error) return { ready: false, error: result.error };
    const meta = result.file;
    if (!meta) return { ready: false };
    const key = `${pondId}:${requestId}`;
    const state = this.downloads.get(key) ?? { chunks: [], busy: null };
    this.downloads.set(key, state);
    const done = (p: string) => ({
      ready: true,
      file: {
        path: p,
        name: meta.name,
        kind: meta.kind,
        size: meta.size,
        ...(result.ownerName ? { ownerName: result.ownerName } : {}),
      },
    });
    if (state.done && fs.existsSync(state.done)) return done(state.done);
    if (!state.busy) {
      state.busy = this.pullChunks(pondId, requestId, meta.chunks, state).finally(() => {
        state.busy = null;
      });
    }
    await Promise.race([state.busy, new Promise((r) => setTimeout(r, 4000))]).catch(() => undefined);
    if (state.chunks.length < meta.chunks) {
      return { ready: false, progress: { have: state.chunks.length, total: meta.chunks } };
    }
    const bytes = Buffer.concat(state.chunks);
    if (bytes.length !== meta.size || crypto.createHash("sha256").update(bytes).digest("hex") !== meta.sha256) {
      this.downloads.delete(key);
      return { ready: false, error: "The file did not arrive intact. Try again." };
    }
    const dir = path.join(this.host.options.supportDir, "artifact-cache", pondId);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const safe =
      meta.name
        .replace(/[^A-Za-z0-9._ -]/g, "_")
        .replace(/^\.+/, "_")
        .slice(-100) || "file";
    const file = path.join(dir, `${meta.path}-${safe}`);
    fs.writeFileSync(file, bytes, { mode: 0o600 });
    state.done = file;
    state.chunks = [];
    this.pruneArtifactCache(dir, file);
    return done(file);
  }

  private async pullChunks(
    pondId: string,
    requestId: string,
    total: number,
    state: { chunks: Buffer[] },
  ): Promise<void> {
    const pond = this.host.activePond(pondId);
    const members = await this.host.members(pond);
    const ownerId = memberIdOf(pond.ownerKey);
    const ownerKey = keysOfMember(members.get(ownerId));
    const store = this.host.storeOf(pond);
    while (state.chunks.length < total) {
      const n = state.chunks.length;
      const doc = `art-r${requestId}-${n}`;
      const raw = await store.get(this.host.docPath(pond.id, "tevents", doc));
      const read = raw
        ? this.host.readSigned(pond, "tevents", doc, raw, (d) => (d === ownerId ? ownerKey : null))
        : null;
      const chunk = read ? readArtifactChunk(read.value) : null;
      if (!chunk || chunk.id !== requestId || chunk.n !== n)
        throw new FlotillaError("The file is no longer available.");
      state.chunks.push(Buffer.from(chunk.data, "base64"));
    }
  }

  /** Keeps a pond's cache to a week, 40 files and 400 MB, oldest first; the file just written stays. */
  pruneArtifactCache(dir: string, keep: string): void {
    try {
      const now = this.host.now();
      const rows = fs
        .readdirSync(dir)
        .map((name) => ({ file: path.join(dir, name), st: fs.statSync(path.join(dir, name)) }))
        .filter((r) => r.st.isFile())
        .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
      let bytes = 0;
      rows.forEach((r, i) => {
        bytes += r.st.size;
        const old = now - r.st.mtimeMs > 7 * 24 * 3600_000;
        if (r.file !== keep && (old || i >= 40 || bytes > 400 * 1024 * 1024)) fs.rmSync(r.file, { force: true });
      });
    } catch {
      // a cache that cannot be pruned is only large
    }
  }

  /** At most `ARTIFACT_FETCH_PER_HOUR` file fetches per member per pond per hour (in memory). */
  private takeArtifactSlot(pondId: string, memberId: string): boolean {
    return this.artifactLog.take(`${pondId}:${memberId}`);
  }
  private readonly artifactLog = new Quota(ARTIFACT_FETCH_PER_HOUR, 60 * 60_000, () => this.host.now());

  /**
   * The starter's side: every pending command for one of this Mac's threads, checked, handed to `run` if good,
   * and deleted either way. A refusal is a fixed sentence, never the command's content.
   */
  processCommands(pondId: string, run: (verified: VerifiedCommand) => Promise<void>): Promise<CommandOutcome[]> {
    // One at a time per pond: a second listing must see the first one's deletions, or a command runs twice.
    const previous = this.commandChains.get(pondId) ?? Promise.resolve();
    const next = previous.then(
      () => this.drainCommands(pondId, run),
      () => this.drainCommands(pondId, run),
    );
    this.commandChains.set(
      pondId,
      next.then(
        () => undefined,
        () => undefined,
      ),
    );
    return next;
  }

  private async drainCommands(
    pondId: string,
    run: (verified: VerifiedCommand) => Promise<void>,
  ): Promise<CommandOutcome[]> {
    const pond = this.host.registry.get(pondId);
    // An owner's Mac also answers `start`, which names no thread; any other Mac needs a thread of its own to answer for.
    if (
      !pond ||
      pond.status !== "active" ||
      (Object.keys(pond.threads).length === 0 && !this.host.standing(pond).owner)
    )
      return [];
    this.sweepResults(pond);
    const store = this.host.storeOf(pond);
    const members = await this.host.members(pond);
    const outcomes: CommandOutcome[] = [];
    for (const { id, doc } of await store.list(`channels/${pond.id}/tcmds`)) {
      const checked = this.verifyCommand(pond, members, id, doc);
      if (checked === "not-mine") continue;
      await store.delete(this.host.docPath(pond.id, "tcmds", id));
      if (typeof checked === "string") {
        outcomes.push({ id, ok: false, reason: checked });
        continue;
      }
      if (checked.duplicate) {
        outcomes.push({ id, ok: true, kind: checked.cmd.kind });
        continue;
      }
      try {
        // A `start` keeps its own key in `receiveStart` (it must hand back the first Duck); the rest are written here, after they ran.
        if (checked.cmd.kind === "start") await run(checked);
        else
          await this.host.dedupe(pondId, checked.from.id, checked.cmd.key, async () => {
            await run(checked);
            return "done";
          });
        outcomes.push({ id, ok: true, kind: checked.cmd.kind });
      } catch (error) {
        outcomes.push({
          id,
          ok: false,
          kind: checked.cmd.kind,
          reason: error instanceof Error ? error.message : "failed",
        });
      }
    }
    return outcomes;
  }

  /** The fixed sentence for a refused command: the older ones keep their words, the policy's say what to do instead. */
  private commandRefusal(kind: (typeof COMMAND_KINDS)[number], reason: string): string {
    if (reason === TALK_IN_ROOM || reason === START_FROM_ROOM) return reason;
    if (kind === "start") return VIEWERS_CANT_START;
    return kind === "stop" ? ONLY_OWNER_STOPS : VIEWERS_READ;
  }

  /** A verified command, a fixed reason it is refused, or `not-mine` (leave it for its starter). */
  private verifyCommand(
    pond: LocalPond,
    members: Map<string, MemberDoc>,
    id: string,
    doc: ChannelDoc,
  ): VerifiedCommand | string {
    const docPath = this.host.docPath(pond.id, "tcmds", id);
    const from = doc.device ? members.get(doc.device) : undefined;
    if (!from) return "not a member";
    if (!doc.sig || !keysOfMember(from).some((k) => verifyText(k, signedText(docPath, doc.box), doc.sig!)))
      return "bad signature";
    if (!doc.box.startsWith(`${pond.current}.`)) return "sealed with an old key";
    let value: unknown;
    try {
      value = this.host.openDoc(pond, docPath, doc);
    } catch {
      return "unreadable";
    }
    const raw = value as { threadId?: unknown; kind?: unknown } | null;
    // `start` names no thread: the pond's owner's Mac is the one that answers it, and every other Mac leaves it be.
    const starting = raw?.kind === "start";
    // `artifacts` / `artifact` are pond-level too: only the owner's Mac holds the outputs, and it answers.
    const podLevel = starting || raw?.kind === "artifacts" || raw?.kind === "artifact";
    if (podLevel) {
      if (!this.host.standing(pond).owner) return "not-mine";
    } else if (typeof raw?.threadId === "string" && !pond.threads[raw.threadId]) return "not-mine";
    const cmd = readCommand(value);
    if (!cmd || cmd.id !== id) return "not a command this Mac runs";
    const thread = podLevel ? null : (pond.threads[cmd.threadId] ?? null);
    if (!podLevel && !thread) return "not-mine";
    // The only things a member can ask of a starter are COMMAND_ACTION's: approving is not among them, and stopping is the Owner's.
    if (thread?.private) return "that thread is private";
    if (cmd.kind === "start") {
      const answer = this.host.startAnswer(pond.id, from, { ask: true });
      if (answer.where === "refuse") return this.commandRefusal("start", answer.reason!);
    } else {
      const verdict = this.host.standingOfMember(pond, from).verdict(COMMAND_ACTION[cmd.kind], {
        thread: { starter: this.host.selfId(pond), private: false },
        via: "direct",
      });
      if (!verdict.ok) return this.commandRefusal(cmd.kind, verdict.reason);
    }
    // Code (changed files, patches) leaves this Mac only for a member at the "git" level: their standing runs own Ducks
    // (flag AND their `runOwnDucks`), the pond has a Git remote and the member has a machine of their own. Anyone else is
    // remote, whatever their client claims.
    if (
      cmd.kind === "diff" &&
      !isOwnerMember(from) &&
      !(accessOfStanding(this.host.standingOfMember(pond, from), pond.gitRemote) === "git" && from.nest !== null)
    )
      return REMOTE_NO_CODE;
    const now = this.host.now();
    if (cmd.expiresAt <= now) return "expired";
    if (cmd.expiresAt - cmd.issuedAt > MAX_COMMAND_LIFE_MS) return "lives too long";
    if (cmd.issuedAt > now + MAX_SKEW_MS) return "from the future";
    const nonceKey = `${from.id}:${cmd.nonce}`;
    for (const [key, until] of Object.entries(pond.nonces)) if (until < now) delete pond.nonces[key];
    if (pond.nonces[nonceKey] !== undefined) return "already used";
    // The same sender's same key already ran: acknowledged without running again, and it takes no slot. (A `start` meets its
    // key in `receiveStart`, which hands back the first Duck.)
    if (!starting && this.host.keySeen(pond.id, from.id, cmd.key)) {
      pond.nonces[nonceKey] = cmd.expiresAt + MAX_SKEW_MS;
      this.host.save();
      return { cmd, from, thread, duplicate: true };
    }
    if (starting && !this.host.keySeen(pond.id, from.id, cmd.key) && !this.host.takeStartSlot(pond.id, from.id))
      return "too many threads started this hour";
    if (cmd.kind === "artifact" && !this.takeArtifactSlot(pond.id, from.id))
      return "too many files asked for this hour";
    pond.nonces[nonceKey] = cmd.expiresAt + MAX_SKEW_MS;
    this.host.save();
    return { cmd, from, thread };
  }
}

/**
 * A member's `lastSeenAt`: this Mac's own is now; anyone else's is the newest of the live heartbeat, the relay's last-seen for
 * their account (`squeak-live`), and the last Room post they wrote. Nothing known: absent, never a guess.
 */
export function seenField(
  m: MemberDoc,
  selfId: string,
  now: number,
  beat: number | undefined,
  rows: Array<{ accountId: string; at: number }> | null,
  lastPost: number | null,
): { lastSeenAt?: number } {
  if (m.id === selfId) return { lastSeenAt: now };
  const fromRelay = m.accountId ? rows?.find((r) => r.accountId === m.accountId)?.at : undefined;
  const at = Math.max(beat ?? 0, fromRelay ?? 0, lastPost ?? 0);
  return at > 0 ? { lastSeenAt: at } : {};
}
