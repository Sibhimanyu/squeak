import type { Identity } from "./service.js";
import type { CloudStore, ChannelDoc } from "../cloud/store.js";
import { Quota } from "../utils/quota.js";
import { readKey } from "../shared/pond-wire.js";
import { type AnswerChoice, type AskableAction, DECLINE_REASON_MAX, type MemberAsk } from "../shared/pond-documents.js";
import { newKey, randomId, memberIdOf } from "./crypto.js";
import { grantedLine } from "../native/room-voice.js";
import type { IdempotencyLedger } from "./idempotency.js";
import { type Action, type Context, type PondPolicy, VIEWERS_CANT_START } from "./permissions.js";
import type { StartPath, StartVerdict } from "./start-decision.js";
import { isOwnerMember, isPlainMember, isViewerMember, type PondStanding } from "./pond-standing.js";
import type { PondRegistry } from "./pond-registry.js";
import type {
  AccessRequest,
  AccessRequestState,
  AccessRequestView,
  LocalPond,
  RequestReplayer,
  StartDecision,
  StartRequest,
} from "./service.js";
import {
  ALLOWED_ONCE_REF,
  ALLOWED_REF,
  devicesOf,
  FlotillaError,
  keysOfMember,
  readMemberAct,
  START_PER_HOUR,
  type CommandDoc,
  type MemberAct,
  type MemberDoc,
  type PondThread,
  type RippleKind,
  type Role,
} from "./types.js";

// StartQueue: the Members' asks to the Owner's Mac (a Duck of their own, a message to a Duck, leaving, ending a device), the
// queue they wait in (`rposts`), the Owner's open requests with their answers and replays, and the Member's own "Waiting"
// list. Split out of FlotillaService (05.11): the bodies are the ones that lived there; what they reached into `this` for
// is the `StartQueueHost` below. FlotillaService keeps every public name and delegates.

/** A Member may have this many requests waiting for the Owner's approval at once; a request lapses after a day. */
const PENDING_STARTS_PER_MEMBER = 10;
const PENDING_START_LIFE_MS = 24 * 60 * 60_000;
/** A decline blocks asking the same action again for this long (docs/ponds.md, "Access requests"). */
const DECLINE_BLOCK_MS = 24 * 60 * 60_000;
/** A held start whose person is a Viewer now says the Viewers' sentence; one who is gone says the older `fallback`. */
const heldSentence = (from: { role?: unknown } | undefined, action: AskableAction, fallback: string): string =>
  from && action === "start-duck" && isViewerMember(from) ? VIEWERS_CANT_START : fallback;
/** What `decide` needs to judge an ask: where a Duck is asked from, or a thread nobody in particular started. */
const askContext = (action: AskableAction): Context =>
  action === "start-duck" ? { via: "direct" } : { thread: { starter: "", private: false } };

/**
 * What the Owner's Mac's Room offers for a person's reaction, edit and delete (wired by RoomSync). `authorOf` is the
 * post's author id when it is a live person's post, "" for any other live post, and undefined when there is no such post.
 */
export interface RoomActs {
  authorOf(pondId: string, postId: string): string | undefined;
  react(pondId: string, actorId: string, postId: string, emoji: string, on: boolean): void;
  edit(pondId: string, actorId: string, postId: string, text: string): void;
  remove(pondId: string, actorId: string, postId: string): void;
}

/** What StartQueue asks of the service that owns the rest of the Pond. */
export interface StartQueueHost {
  now(): number;
  identity(): Identity & { id: string };
  registry: PondRegistry;
  ledger: IdempotencyLedger;
  /** The "changed" event for a pond. */
  changed(pondId: string): void;
  activePond(pondId: string): LocalPond;
  allow(pond: LocalPond, action: Action, ctx: Context, message?: string, live?: Map<string, MemberDoc>): void;
  members(pond: LocalPond): Promise<Map<string, MemberDoc>>;
  storeOf(pond: LocalPond): CloudStore;
  readSigned(
    pond: LocalPond,
    kind: string,
    docId: string,
    doc: ChannelDoc,
    keyOf: (device: string) => string | string[] | null,
  ): { value: unknown; device: string } | null;
  docPath(pondId: string, kind: string, doc: string): string;
  put(pond: LocalPond, kind: string, docId: string, value: unknown): Promise<void>;
  selfId(pond: LocalPond): string;
  shownName(pond: LocalPond, member: MemberDoc): string;
  nameIn(): string;
  standing(pond: LocalPond, live?: Map<string, MemberDoc>): PondStanding;
  standingOfMember(pond: LocalPond, member: { id: string; role: Role }): PondStanding;
  startAnswer(pondId: string, requester?: { id: string; role: Role }, opts?: { ask?: boolean }): StartDecision;
  startDecision(
    pondId: string,
    opts: {
      path: StartPath;
      requester?: { id: string; role: Role };
      granted?: boolean;
      live?: Map<string, MemberDoc>;
    },
  ): StartVerdict;
  setPolicy(
    pondId: string,
    input: { reachDucks?: unknown; startDucks?: unknown; overrides?: Record<string, unknown> },
    opts?: { quiet?: boolean },
  ): Promise<PondPolicy>;
  ripple(
    pondId: string,
    text: string,
    onBehalf?: { id: string; name: string },
    kind?: RippleKind,
    ref?: string,
  ): Promise<string>;
  /** The guarded removal of one device (a write: an outage says the one offline sentence). */
  removeDevice(pondId: string, memberId: string, deviceKeyId: string): Promise<void>;
  removeAndRotate(pondId: string, memberId: string, say: (gone: MemberDoc) => string, leaver?: boolean): Promise<void>;
  save(): void;
}

export class StartQueue {
  constructor(private readonly host: StartQueueHost) {}

  /** A member asks the pond owner's Mac to start a thread there (a pond with no Git remote, or "Run on their Mac"). */
  async requestStart(
    pondId: string,
    input: { text: string; title?: string; agent: string; model: string },
  ): Promise<{ requestId: string; ownerName: string }> {
    const pond = this.host.activePond(pondId);
    if (this.host.standing(pond).owner) throw new FlotillaError("That is your own Mac: start the thread here.");
    const members = await this.host.members(pond);
    // Disagreement D4 kept: a request checks the policy only, with the live role (`request` path).
    const may = this.host.startDecision(pondId, { path: "request", live: members });
    if (!may.may) throw new FlotillaError(may.refusal!.sentence, 403);
    const ownerId = memberIdOf(pond.ownerKey);
    const owner = members.get(ownerId);
    if (!owner) throw new FlotillaError("Can't reach Squeak's cloud.", 503);
    const text = input.text.trim();
    if (!text) throw new FlotillaError("empty message");
    const now = this.host.now();
    const requestId = randomId(10);
    const title = input.title ? input.title.slice(0, 200) : undefined;
    // Sealed, signed and ordered by the cloud: it waits there for the Owner's Mac as long as that Mac is away (a command
    // expires in 5 minutes; this does not), and is applied in order when it is back (room-sync.ts).
    await this.queueForOwner(pondId, {
      start: { requestId, text, agent: input.agent, model: input.model, ...(title ? { title } : {}) },
    });
    const cmd = { requestId, title, text };
    // Remembered here so this Mac can say "Waiting for <Owner>" until the Duck appears or the Owner declines.
    pond.asked = [
      ...(pond.asked ?? []).filter((a) => now - a.at < PENDING_START_LIFE_MS),
      { requestId, title: (cmd.title ?? text).replace(/\s+/g, " ").slice(0, 80), at: now },
    ].slice(-PENDING_STARTS_PER_MEMBER);
    this.host.save();
    this.host.changed(pondId);
    return { requestId, ownerName: owner.name };
  }

  /**
   * A Member asks the Owner for an action their role is refused but a grant could lift (spec 13). Only an askable refusal
   * can be asked; the Owner's Mac decides again when it applies the ask. `key` is the idempotency key (a retry of the same
   * ask passes the same one). One open request per action: a second one is refused here (and dropped by the Owner's Mac).
   */
  async askOwner(
    pondId: string,
    input: {
      action: AskableAction;
      text: string;
      agent?: string;
      model?: string;
      title?: string;
      threadId?: string;
      key?: string;
    },
  ): Promise<{ key: string; ownerName: string }> {
    const pond = this.host.activePond(pondId);
    if (this.host.standing(pond).owner) throw new FlotillaError("That is your own Mac.", 400);
    const members = await this.host.members(pond);
    const ctx = askContext(input.action);
    const refusal = this.host.standing(pond).can(input.action, ctx);
    if (refusal === true) throw new FlotillaError("You can do that without asking.", 400);
    if (!this.host.standing(pond).askable(input.action, ctx)) {
      // A Duck is refused with the start rule's own sentence (a Viewer is told so), never the bare policy reason.
      const start = input.action === "start-duck" ? this.host.startDecision(pondId, { path: "request" }) : null;
      throw new FlotillaError(start?.refusal?.sentence ?? refusal, 403);
    }
    const owner = members.get(memberIdOf(pond.ownerKey));
    if (!owner) throw new FlotillaError("Can't reach Squeak's cloud.", 503);
    const text = input.text.trim();
    if (!text) throw new FlotillaError("empty message");
    const now = this.host.now();
    const live = (pond.asked ?? []).filter((a) => now - a.at < PENDING_START_LIFE_MS);
    const key = readKey(input.key) ?? newKey();
    if (live.some((a) => a.requestId === key)) return { key, ownerName: owner.name };
    if (live.some((a) => a.action === input.action && !this.askAnswered(pond, a.requestId)))
      throw new FlotillaError("You already asked for that: it is waiting for the Owner.", 409);
    const ask = readMemberAct({ key, ask: { ...input, text } })?.ask;
    if (!ask)
      throw new FlotillaError(input.action === "start-duck" ? "choose Claude or Codex and a model" : "invalid request");
    await this.queueForOwner(pondId, { key, ask });
    pond.asked = [
      ...live,
      { requestId: key, action: input.action, title: (ask.title ?? text).replace(/\s+/g, " ").slice(0, 80), at: now },
    ].slice(-PENDING_STARTS_PER_MEMBER);
    this.host.save();
    this.host.changed(pondId);
    return { key, ownerName: owner.name };
  }

  /** A Member withdraws their own open request: it stops waiting here and on the Owner's Mac. */
  async withdrawAsk(pondId: string, key: string): Promise<void> {
    const pond = this.host.activePond(pondId);
    if (this.host.standing(pond).owner) throw new FlotillaError("That is your own Mac.", 400);
    if (!(pond.asked ?? []).some((a) => a.requestId === key))
      throw new FlotillaError("That request is no longer waiting.", 404);
    await this.queueForOwner(pondId, { withdraw: { key } });
    pond.asked = (pond.asked ?? []).filter((a) => a.requestId !== key);
    this.host.save();
    this.host.changed(pondId);
  }

  private askAnswered(pond: LocalPond, requestId: string): boolean {
    return (pond.answered ?? []).includes(requestId);
  }

  /**
   * A Member's Mac asks the Owner's Mac for something that must wait if that Mac is away: a post, a Task, a Duck, leaving, ending
   * a device. One sealed, signed `rposts` document in the Pond's own queue: the cloud gives it its place in the one order, and
   * the Owner's Mac applies it, oldest first, when it is running (`applyMemberAct`, room-sync.ts).
   */
  async queueForOwner(pondId: string, act: Record<string, unknown>): Promise<string> {
    const pond = this.host.activePond(pondId);
    if (this.host.standing(pond).owner) throw new FlotillaError("That is your own Mac.", 400);
    const at = this.host.now();
    const id = `${at.toString(36).padStart(9, "0")}-${randomId(6)}`;
    await this.host.put(pond, "rposts", id, { v: 1, id, text: "", at, key: newKey(), ...act });
    return id;
  }

  /**
   * The Owner's Mac reads the Members' queued asks (`rposts` documents carrying a leave, a device removal or a Duck request) and
   * applies each once, in the cloud's order (seq; the Member's own time on a store that does not number). A numbered document
   * stays in the cloud, as the Room's record; the Mac remembers how far it has applied (`actsSeq`). An unnumbered one is
   * deleted when applied.
   */
  async applyQueuedActsOf(pondId: string): Promise<void> {
    const pond = this.host.registry.get(pondId);
    if (pond && this.host.standing(pond).owner && pond.status === "active" && !pond.local)
      await this.applyQueuedActs(pond);
  }

  async applyQueuedActs(pond: LocalPond): Promise<void> {
    const members = await this.host.members(pond);
    const cursor = pond.actsSeq ?? 0;
    const waiting: Array<{ id: string; act: MemberAct; from: MemberDoc; seq: number | undefined; at: number }> = [];
    for (const { id, doc } of await this.host.storeOf(pond).list(`channels/${pond.id}/rposts`)) {
      const read = this.host.readSigned(pond, "rposts", id, doc, (d) => keysOfMember(members.get(d)));
      const from = read ? members.get(read.device) : undefined;
      const act = read ? readMemberAct(read.value) : null;
      if (!read || !from || !act || (read.value as { id?: unknown }).id !== id) continue;
      if (doc.seq !== undefined && doc.seq <= cursor) continue;
      waiting.push({ id, act, from, seq: doc.seq, at: Number((read.value as { at?: unknown }).at) || 0 });
    }
    const numbered = waiting.every((w) => w.seq !== undefined);
    waiting.sort((a, b) => (numbered ? a.seq! - b.seq! : a.at - b.at || (a.id < b.id ? -1 : 1)));
    for (const w of waiting) {
      await this.applyMemberAct(
        pond.id,
        { id: w.from.id, name: this.host.shownName(pond, w.from), role: w.from.role },
        w.act,
      );
      if (w.seq !== undefined) {
        pond.actsSeq = Math.max(pond.actsSeq ?? 0, w.seq);
        this.host.save();
      } else {
        await this.host
          .storeOf(pond)
          .delete(this.host.docPath(pond.id, "rposts", w.id))
          .catch(() => undefined);
      }
    }
  }

  /**
   * The Owner's Mac applies one queued ask of a Member (leave, end one of their devices, a Duck), under the same rules as
   * the command it replaced. Anything the rules refuse is dropped quietly.
   */
  async applyMemberAct(pondId: string, from: { id: string; name: string; role: Role }, act: MemberAct): Promise<void> {
    const pond = this.host.activePond(pondId);
    if (!this.host.standing(pond).owner) return;
    if (act.leave) {
      if (from.id === this.host.identity().id) return;
      await this.host.removeAndRotate(pondId, from.id, () => "left", true).catch(() => undefined);
    } else if (act.removeDevice) {
      const member = (await this.host.members(pond)).get(from.id);
      if (member && devicesOf(member).some((d) => d.id === act.removeDevice))
        await this.host.removeDevice(pondId, from.id, act.removeDevice).catch(() => undefined);
    } else if (act.ask) {
      await this.receiveAsk(pondId, from, act.key, act.ask).catch(() => undefined);
    } else if (act.withdraw) {
      await this.settleRequest(pondId, act.withdraw.key, from.id).catch(() => undefined);
    } else if (act.answer) {
      // Only the Owner's own device (their browser) answers; a Member's or anyone else's is dropped.
      if (!isOwnerMember(from) || from.id !== this.host.identity().id) return;
      const a = act.answer;
      await this.dedupe(pondId, from.id, act.key, async () => {
        await this.answerRequest(pondId, a.key, { choice: a.choice, ...(a.reason ? { reason: a.reason } : {}) });
        return "answered";
      }).catch(() => undefined);
    } else if (act.react || act.editPost || act.deletePost) {
      await this.applyRoomAct(pondId, from, act);
    } else if (act.start) {
      const r = act.start;
      // The Owner's own device (their browser) asks for a Duck: no approval, it starts at once, as it would on this Mac.
      if (isOwnerMember(from) && from.id === this.host.identity().id) {
        if (this.host.startAnswer(pondId, from).where !== "this-mac") return;
        await this.dedupe(pondId, from.id, act.key, async () => {
          if (!this.takeStartSlot(pondId, from.id) || !this.ownerStarter) return undefined;
          const started = await this.ownerStarter(
            pondId,
            this.startRequest(from, {
              requestId: r.requestId,
              key: act.key,
              text: r.text,
              agent: r.agent,
              model: r.model,
              title: r.title,
            }),
          );
          return started || "started";
        }).catch(() => undefined);
        return;
      }
      // A start from a non-plain member (a Viewer, an unknown role) is dropped: nobody is waiting to be answered.
      if (!isPlainMember(from)) return;
      // The policy is checked first, as `receiveStart` asks it: a refused ask never takes one of the hourly slots.
      if (this.host.startAnswer(pondId, from, { ask: true }).where === "refuse") return;
      // A repeat of a start that already ran takes no slot: the first Duck stands.
      if (!this.keySeen(pondId, from.id, act.key) && !this.takeStartSlot(pondId, from.id)) return;
      await this.receiveStart(pondId, from, {
        ...(act.key ? { key: act.key } : {}),
        id: r.requestId,
        kind: "start",
        threadId: "",
        issuedAt: this.host.now(),
        expiresAt: this.host.now(),
        nonce: "",
        text: r.text,
        agent: r.agent,
        model: r.model,
        ...(r.title ? { title: r.title } : {}),
        requestId: r.requestId,
      }).catch(() => undefined);
    }
  }

  /**
   * 19.5b: a person's reaction to, edit of or delete of a Room post, applied on the Owner's Mac through the Room port
   * (`setRoomActs`). The same decision as a Member's message (`post-room`: a Viewer never); an edit or a delete only on the
   * person's own post. A refusal is dropped quietly; the act's key makes a repeat a no-op (a reaction also names its state).
   */
  private async applyRoomAct(
    pondId: string,
    from: { id: string; name: string; role: Role },
    act: MemberAct,
  ): Promise<void> {
    const port = this.roomActs;
    if (!port) return;
    const pond = this.host.activePond(pondId);
    if (this.host.standingOfMember(pond, from).can("post-room", { via: "room" }) !== true) return;
    // The Owner's own device is the Room's "owner" actor; a Member is their account id.
    const actor = from.id === this.host.identity().id && isOwnerMember(from) ? "owner" : from.id;
    await this.dedupe(pondId, from.id, act.key, async () => {
      if (act.react) {
        const r = act.react;
        if (port.authorOf(pondId, r.postId) === undefined) return undefined;
        port.react(pondId, actor, r.postId, r.emoji, r.on);
        return "react";
      }
      const postId = (act.editPost ?? act.deletePost)!.postId;
      if (port.authorOf(pondId, postId) !== actor) return undefined;
      if (act.editPost) port.edit(pondId, actor, postId, act.editPost.text);
      else port.remove(pondId, actor, postId);
      return "post";
    }).catch(() => undefined);
  }

  private roomActs: RoomActs | null = null;
  setRoomActs(port: RoomActs | null): void {
    this.roomActs = port;
  }

  /** Set by the bridge: starts the Owner's own Duck at once (no approval). Without it this Mac drops the Owner's own start. */
  private ownerStarter: ((pondId: string, request: StartRequest) => Promise<string | void>) | null = null;
  setOwnerStarter(starter: ((pondId: string, request: StartRequest) => Promise<string | void>) | null): void {
    this.ownerStarter = starter;
  }

  /** A Member's Mac learns the Owner allowed these requests: they are done, not waiting (and not declined). */
  noteAllowed(pondId: string, requestIds: string[]): void {
    const pond = this.host.registry.get(pondId);
    if (!pond || this.host.standing(pond).owner || requestIds.length === 0) return;
    const gone = new Set(requestIds);
    const left = (pond.asked ?? []).filter((a) => !gone.has(a.requestId));
    if (left.length === (pond.asked ?? []).length) return;
    pond.asked = left;
    this.host.save();
    this.host.changed(pondId);
  }

  /** A Member's Mac learns the Owner answered (declined) these start requests: they stop saying "Waiting". */
  noteAnswered(pondId: string, requestIds: string[]): void {
    const pond = this.host.registry.get(pondId);
    if (!pond || this.host.standing(pond).owner || requestIds.length === 0) return;
    const have = new Set(pond.answered ?? []);
    const fresh = requestIds.filter((id) => !have.has(id));
    if (fresh.length === 0) return;
    pond.answered = [...(pond.answered ?? []), ...fresh].slice(-200);
    this.host.save();
    this.host.changed(pondId);
  }

  /**
   * The Owner's Mac: a Member asks for a Duck of their own. The Pond policy decides (`start-duck`): refused under
   * `startDucks: room` (they say it in the Room), started at once under `members`. Every way a request arrives (a verified command, a queued ask) comes through here.
   */
  async receiveStart(
    pondId: string,
    from: { id: string; name: string; role: Role },
    cmd: CommandDoc,
  ): Promise<string | undefined> {
    const pond = this.host.activePond(pondId);
    if (!this.host.standing(pond).owner)
      throw new FlotillaError("Only the Owner's Mac holds a Duck for approval.", 403);
    // A repeat of a start that already ran (the same sender's same key) returns the first Duck, and starts nothing.
    return this.dedupe(pondId, from.id, cmd.key, async () => {
      // The one start answer, asked as the Owner's Mac answers a request: its sentence is the refusal.
      const answer = this.host.startAnswer(pondId, from, { ask: true });
      if (answer.where === "refuse") throw new FlotillaError(answer.reason!, 403);
      const text = cmd.text?.trim();
      const agent = cmd.agent === "codex" ? "codex" : cmd.agent === "claude" ? "claude" : null;
      if (!text || !agent || !cmd.model) throw new FlotillaError("choose Claude or Codex and a model");
      if (!this.ownerStarter) return undefined;
      const started = await this.ownerStarter(
        pondId,
        this.startRequest(from, {
          requestId: cmd.requestId ?? cmd.id,
          key: cmd.key,
          text,
          agent,
          model: cmd.model,
          title: cmd.title,
        }),
      );
      return started || "started";
    });
  }

  /**
   * Runs `run` once per sender and key in a pond (the idempotency ledger): a repeat returns the first result, one running
   * now is waited for, a failure or an `undefined` result leaves the key unwritten so a retry runs. No key: just runs.
   */
  dedupe(
    pondId: string,
    memberId: string,
    key: string | undefined,
    run: () => Promise<string | undefined>,
  ): Promise<string | undefined> {
    return this.host.ledger.once(`${pondId}:${memberId}`, key, run);
  }

  /** Whether this sender's key already ran in the pond (a check that runs nothing). */
  keySeen(pondId: string, memberId: string, key: string | undefined): boolean {
    return !!key && this.host.ledger.seen(`${pondId}:${memberId}`, key) !== undefined;
  }

  /** A start request as the Owner's Mac holds or runs it: key and request id default to each other. */
  private startRequest(
    from: { id: string; name: string },
    r: {
      requestId: string;
      key?: string | undefined;
      text: string;
      agent: "claude" | "codex";
      model: string;
      title?: string | undefined;
    },
  ): StartRequest {
    return {
      key: r.key ?? r.requestId,
      requestId: r.requestId,
      memberId: from.id,
      name: from.name,
      action: "start-duck",
      text: r.text,
      agent: r.agent,
      model: r.model,
      ...(r.title ? { title: r.title } : {}),
      at: this.host.now(),
      state: "open",
    };
  }

  /** The Owner's Mac's requests that still count: open ones for a day, declines for the 24 h they block a new ask. */
  private requestsOf(pond: LocalPond): AccessRequest[] {
    const now = this.host.now();
    const all = pond.requests ?? [];
    const kept = all.filter((r) =>
      r.state === "open"
        ? now - r.at < PENDING_START_LIFE_MS
        : (r.state === "declined" || r.state === "allowed") && now - (r.settledAt ?? r.at) < DECLINE_BLOCK_MS,
    );
    if (kept.length !== all.length) pond.requests = kept;
    return kept;
  }

  private findOpen(pond: LocalPond, id: string, action?: AskableAction): AccessRequest | undefined {
    return this.requestsOf(pond).find(
      (r) => r.state === "open" && (r.key === id || r.requestId === id) && (!action || r.action === action),
    );
  }

  /**
   * The Owner's Mac applies a Member's `ask` (spec 13): recorded as an open request when the Member's refusal is askable,
   * no decline of the same action is under 24 h old, and they have no other open request for it. Anything else is dropped
   * quietly (the Member's Mac checks the same before it asks). The key makes a repeat of the same ask a no-op (the ledger).
   * Which of "refuse" or "merge" for a second ask under a different key: refuse; a merge would quietly swap what the
   * Owner was about to answer.
   */
  async receiveAsk(
    pondId: string,
    from: { id: string; name: string; role: Role },
    key: string | undefined,
    ask: MemberAsk,
  ): Promise<string | undefined> {
    const pond = this.host.activePond(pondId);
    if (!this.host.standing(pond).owner) throw new FlotillaError("Only the Owner's Mac holds a request.", 403);
    if (!key || !isPlainMember(from)) return undefined;
    return this.dedupe(pondId, from.id, key, async () => {
      if (!this.host.standingOfMember(pond, from).askable(ask.action, askContext(ask.action))) return undefined;
      const now = this.host.now();
      const kept = this.requestsOf(pond);
      const mine = kept.filter((r) => r.memberId === from.id && r.action === ask.action);
      // The decline rule reads the Owner's own record (`requests`), never the Member's capped caches.
      if (mine.some((r) => r.state === "declined")) return undefined;
      if (mine.some((r) => r.state === "open")) return undefined;
      pond.requests = [
        ...kept,
        {
          key,
          requestId: key,
          memberId: from.id,
          name: from.name,
          action: ask.action,
          text: ask.text,
          at: now,
          state: "open",
          ...(ask.agent ? { agent: ask.agent } : {}),
          ...(ask.model ? { model: ask.model } : {}),
          ...(ask.title ? { title: ask.title } : {}),
          ...(ask.threadId ? { threadId: ask.threadId } : {}),
        },
      ];
      this.host.save();
      this.host.changed(pondId);
      await this.host
        .ripple(pondId, ask.action === "start-duck" ? "asked for a duck" : "asked to talk to a duck", {
          id: from.id,
          name: from.name,
        })
        .catch(() => undefined);
      return "asked";
    });
  }

  /** An open request settles without an Owner's answer (Withdraw, by the Member who asked; `memberId` must be theirs): it is removed. */
  async settleRequest(pondId: string, id: string, memberId?: string): Promise<void> {
    const pond = this.host.activePond(pondId);
    const found = this.findOpen(pond, id);
    if (!found || (memberId !== undefined && found.memberId !== memberId)) return;
    pond.requests = (pond.requests ?? []).filter((r) => r !== found);
    this.host.save();
    this.host.changed(pondId);
  }

  /** The Owner takes one waiting request to run it (nothing is left behind), or hears it is gone. */
  async takeStart(pondId: string, requestId: string): Promise<AccessRequest> {
    const pond = this.host.activePond(pondId);
    this.host.allow(pond, "approve-start", {}, "Only an owner can approve a duck.");
    const found = this.findOpen(pond, requestId, "start-duck");
    if (!found) throw new FlotillaError("That duck is no longer waiting.", 404);
    const from = (await this.host.members(pond)).get(found.memberId);
    pond.requests = (pond.requests ?? []).filter((p) => p !== found);
    this.host.save();
    this.host.changed(pondId);
    if (!from || !isPlainMember(from)) {
      throw new FlotillaError(
        heldSentence(from, found.action, `${found.name} is no longer a member, so that duck was dropped.`),
        409,
      );
    }
    return { ...found, name: this.host.shownName(pond, from), state: "allowed" };
  }

  /** A taken request that could not start goes back to waiting (its place by time kept). */
  async restoreStart(pondId: string, request: AccessRequest): Promise<void> {
    const pond = this.host.activePond(pondId);
    if (this.requestsOf(pond).some((p) => p.key === request.key && p.state === "open")) return;
    pond.requests = [...(pond.requests ?? []), { ...request, state: "open" }];
    this.host.save();
    this.host.changed(pondId);
  }

  /**
   * The Owner declines: the request stays as a decline (it blocks the same ask for 24 h) and the Room says so in one line,
   * naming the request for its Member's Mac.
   */
  async declineStart(pondId: string, requestId: string, reason?: string): Promise<void> {
    const pond = this.host.activePond(pondId);
    this.host.allow(pond, "approve-start", {}, "Only an owner can decline a duck.");
    const found = this.findOpen(pond, requestId);
    if (!found) throw new FlotillaError("That duck is no longer waiting.", 404);
    found.state = "declined";
    found.settledAt = this.host.now();
    const why = reason?.replace(/\s+/g, " ").trim().slice(0, DECLINE_REASON_MAX);
    if (why) found.reason = why;
    this.host.save();
    this.host.changed(pondId);
    const title = (found.title ?? found.text).replace(/\s+/g, " ").slice(0, 60);
    const what =
      found.action === "start-duck" ? `declined the duck "${title}"` : `declined a message to a duck "${title}"`;
    await this.host
      .ripple(
        pondId,
        why ? `${what}: ${why}` : what,
        { id: found.memberId, name: found.name },
        undefined,
        found.requestId,
      )
      .catch(() => undefined);
  }

  /** Set by the bridge: runs what an allowed request asked for (a Duck with the Member's message, a message to a Duck). */
  private replayer: RequestReplayer | null = null;
  setReplayer(replayer: RequestReplayer | null): void {
    this.replayer = replayer;
  }

  private requestAny(pond: LocalPond, id: string): AccessRequest | undefined {
    return this.requestsOf(pond).find((r) => r.key === id || r.requestId === id);
  }

  /** Removes and returns the one-time grant for exactly this person, action and request, or false when there is none. */
  private takeGrant(pond: LocalPond, request: AccessRequest): boolean {
    const grants = pond.grants ?? [];
    const at = grants.findIndex(
      (g) => g.key === request.key && g.memberId === request.memberId && g.action === request.action,
    );
    if (at < 0) return false;
    pond.grants = grants.filter((_, i) => i !== at);
    return true;
  }

  /**
   * The Owner answers an open access request (spec 13): `allow-once` leaves a one-time grant and replays the request;
   * `always-allow` writes that person's override through `setPolicy` (the signed Pond meta) and replays it; `decline` settles it
   * with the reason (bounded) and starts the 24 h block. 404 for an unknown request, 409 for one already answered.
   */
  async answerRequest(
    pondId: string,
    id: string,
    answer: { choice: AnswerChoice; reason?: string },
  ): Promise<{ key: string; state: AccessRequestState }> {
    const pond = this.host.activePond(pondId);
    this.host.allow(pond, "approve-start", {}, "Only an owner can answer a request.");
    const members = await this.host.members(pond);
    const found = this.requestAny(pond, id);
    if (!found) throw new FlotillaError("That request is no longer waiting.", 404);
    if (found.state !== "open") throw new FlotillaError("That request is already answered.", 409);
    if (answer.choice === "decline") {
      await this.declineStart(pondId, found.key, answer.reason);
      return { key: found.key, state: "declined" };
    }
    const from = members.get(found.memberId);
    if (!from || !isPlainMember(from)) {
      pond.requests = (pond.requests ?? []).filter((r) => r !== found);
      this.host.save();
      this.host.changed(pondId);
      throw new FlotillaError(
        heldSentence(from, found.action, `${found.name} is no longer a member, so that request was dropped.`),
        409,
      );
    }
    // Settled before anything is awaited: a second answer to the same request sees it answered.
    found.state = "allowed";
    found.settledAt = this.host.now();
    const reopen = (): void => {
      found.state = "open";
      delete found.settledAt;
      pond.grants = (pond.grants ?? []).filter((g) => g.key !== found.key);
      this.host.save();
      this.host.changed(pondId);
    };
    try {
      if (answer.choice === "always-allow") {
        await this.host.setPolicy(
          pondId,
          {
            overrides: {
              [found.memberId]: found.action === "start-duck" ? { startDucks: "members" } : { reachDucks: "direct" },
            },
          },
          { quiet: true },
        );
      } else {
        pond.grants = [...(pond.grants ?? []), { memberId: found.memberId, action: found.action, key: found.key }];
      }
      this.host.save();
      this.host.changed(pondId);
      await this.replayRequest(pondId, found.key);
    } catch (error) {
      reopen();
      throw error;
    }
    // Always allow leaves one quiet Room line; Allow once leaves none, only the signal the Member's Mac clears "Waiting" by.
    const owner = members.get(this.host.selfId(pond));
    if (answer.choice === "always-allow")
      await this.host
        .ripple(
          pondId,
          grantedLine(
            owner ? this.host.shownName(pond, owner) : this.host.identity().name,
            this.host.shownName(pond, from),
            found.action,
          ),
          undefined,
          undefined,
          ALLOWED_REF + found.key,
        )
        .catch(() => undefined);
    else
      await this.host
        .ripple(pondId, "allowed", undefined, undefined, ALLOWED_ONCE_REF + found.key)
        .catch(() => undefined);
    return { key: found.key, state: "allowed" };
  }

  /**
   * Runs the action an allowed request asked for, once. The one-time grant is consumed here and the Pond policy decides again
   * with it (`ctx.granted`): the request's own person, action and key, nothing else. A second replay is refused.
   */
  async replayRequest(pondId: string, id: string): Promise<void> {
    const pond = this.host.activePond(pondId);
    this.host.allow(pond, "approve-start", {}, "Only an owner can answer a request.");
    const members = await this.host.members(pond);
    const found = this.requestAny(pond, id);
    if (!found) throw new FlotillaError("That request is no longer waiting.", 404);
    if (found.state !== "allowed" || found.replayed) throw new FlotillaError("That request already ran.", 409);
    const from = members.get(found.memberId);
    if (!from || !isPlainMember(from))
      throw new FlotillaError(heldSentence(from, found.action, `${found.name} is no longer a member.`), 409);
    const replayer = this.replayer;
    if (!replayer) throw new FlotillaError("This Mac can't run that right now.", 503);
    if (found.action === "start-duck" && (!found.agent || !found.model))
      throw new FlotillaError("That request is not a Duck to start.", 409);
    const granted = this.takeGrant(pond, found);
    if (found.action === "start-duck") {
      // Disagreement D4 kept: the replay words a refusal as the policy does, never as VIEWERS_CANT_START (`replay` path).
      const may = this.host.startDecision(pondId, {
        path: "replay",
        requester: from,
        ...(granted ? { granted: true } : {}),
      });
      if (!may.may) throw new FlotillaError(may.refusal!.sentence, 403);
    } else {
      const verdict = this.host.standingOfMember(pond, from).verdict(found.action, {
        thread: { starter: this.host.selfId(pond), private: false },
        via: "direct",
        ...(granted ? { granted: true as const } : {}),
      });
      if (!verdict.ok) throw new FlotillaError(verdict.reason, 403);
    }
    found.replayed = true;
    this.host.save();
    try {
      if (found.action === "start-duck")
        await replayer.start(pondId, { ...found, agent: found.agent!, model: found.model! });
      else await replayer.message(pondId, found);
    } catch (error) {
      delete found.replayed;
      if (granted)
        pond.grants = [...(pond.grants ?? []), { memberId: found.memberId, action: found.action, key: found.key }];
      this.host.save();
      throw error;
    }
  }

  /**
   * The open access requests the Room serves as Owner-only Needs-you items (13.2c): this Mac must be the Owner's, else none
   * (a Member never sees another's ask, and their own `mine` rows are not asks to answer).
   */
  ownerRequests(pondId: string): AccessRequestView[] {
    const pond = this.host.registry.get(pondId);
    if (!pond || pond.status !== "active" || !this.host.standing(pond).owner) return [];
    return this.requestsOf(pond)
      .filter((p) => p.state === "open")
      .map((p) => ({
        key: p.key,
        requestId: p.requestId,
        memberId: p.memberId,
        name: p.name,
        action: p.action,
        title: (p.title ?? p.text).replace(/\s+/g, " ").slice(0, 80),
        text: p.text.slice(0, 500),
        at: p.at,
        state: p.state,
        mine: false,
      }));
  }

  /** What waits for the Owner, for the pond view: all of it for the Owner, a Member's own for that Member. */
  requestsView(
    pond: LocalPond,
    members: Map<string, MemberDoc>,
    me: { id: string; name: string },
    threads: PondThread[],
  ): AccessRequestView[] {
    const now = this.host.now();
    if (this.host.standing(pond).owner) {
      return this.requestsOf(pond)
        .filter((p) => p.state === "open" && isPlainMember(members.get(p.memberId)))
        .map((p) => ({
          key: p.key,
          requestId: p.requestId,
          memberId: p.memberId,
          name: this.host.shownName(pond, members.get(p.memberId)!),
          action: p.action,
          title: (p.title ?? p.text).replace(/\s+/g, " ").slice(0, 80),
          text: p.text.slice(0, 500),
          at: p.at,
          state: p.state,
          mine: false,
        }))
        .sort((a, b) => a.at - b.at);
    }
    const started = new Set<string>();
    for (const t of threads) if (t.requester?.requestId) started.add(t.requester.requestId);
    return (pond.asked ?? [])
      .filter((a) => now - a.at < PENDING_START_LIFE_MS && !started.has(a.requestId))
      .map((a) => ({
        key: a.requestId,
        requestId: a.requestId,
        memberId: me.id,
        name: this.host.nameIn(),
        action: a.action ?? "start-duck",
        title: a.title,
        at: a.at,
        state: this.askAnswered(pond, a.requestId) ? ("declined" as const) : ("open" as const),
        mine: true,
      }));
  }

  /** At most `START_PER_HOUR` starts per member per pond per hour; kept in memory (a restart is a fresh hour). */
  takeStartSlot(pondId: string, memberId: string): boolean {
    return this.startLog.take(`${pondId}:${memberId}`);
  }
  private readonly startLog = new Quota(START_PER_HOUR, 60 * 60_000, () => this.host.now());
}
