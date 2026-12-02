import { logger } from "../utils/logger.js";
import { type Clip } from "./clips.js";
import { ASK_FAILED, NEW_CHAT_SAYS, REFUSED_SAYS, chatBusy, couldNotFind, newChatReadBack } from "./prompts.js";
import type { StartChatOutcome } from "../fleet/chat-starter.js";
import { loadCallState, saveCallState } from "./call-state.js";
import { newChatReadBackSpeech } from "./read-back-parts.js";
import {
  downPath,
  MAX_ANSWER_CHARS,
  readUp,
  UP_AUDIO_PREFIX,
  sealDown,
  UP_KIND,
  upPath,
  type DownMessage,
  type UpMessage,
  UP_TTL_MS,
} from "./memo-protocol.js";
import { MemoIntake } from "./call-in-intake.js";
import { CallSpeech, READ_BACK_BUDGET_MS } from "./call-in-speech.js";
import { Directory, spokenModelLabel } from "./call-in-directory.js";
import { busyAt, touchedActivity, type CallActivity } from "./call-in-hold.js";
import { confirmStep } from "./call-in-confirm.js";
import type { MemoInboxDependencies } from "./call-in-types.js";

export type { MemoStore, MemoTarget, TraceKind, MemoInboxDependencies } from "./call-in-types.js";

interface Pending {
  target: string;
  label: string;
  text: string;
  at: number;
}

/** A new chat read back and awaiting the person's yes. */
interface PendingNewChat {
  workspaceId: string;
  label: string;
  text: string;
  model: { id: string; level?: string; agent: "claude" | "codex"; label: string } | null;
  at: number;
  tries: number;
  /** A spoken answer is being transcribed: a second `start` for the same memo must not run beside it. */
  busy: boolean;
}

const PENDING_TTL_MS = 10 * 60_000;
/** A chat started by phone is a deliberate act: a few an hour is a person, more is a stuck loop. */
const MAX_NEW_CHATS_PER_HOUR = 6;
const MAX_PENDING_NEW_CHATS = 10;
const MAX_PENDING = 20;
/** How long the chat used by phone stays "the last one you used". */
export const LAST_CHAT_FRESH_MS = 2 * 60 * 60_000;
const REMEMBER = 200;
/** A call out names its chat for this long: longer than any call lasts. */
const CALL_TARGET_TTL_MS = 30 * 60_000;
/** A phone is not a keyboard: this many sends an hour is a stuck loop, not a person. */
const MAX_SENDS_PER_HOUR = 20;
/** A model answer is worth a minute of a person's time, not more; the add-on waits a little longer than this. */
const ANSWER_BUDGET_MS = 45_000;
/** Questions and status read-outs an hour: a model call each, so a stuck loop is stopped here too. */
const MAX_ANSWERS_PER_HOUR = 40;

/** What was said for a new chat: control characters out, whitespace collapsed. The sender caps its length again. */
export function cleanNewChatText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return (
    raw
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

export { spokenModelLabel };

/**
 * The Mac's half of calling in. The gateway on Home Assistant answers the call and checks the PIN; this
 * publishes who can take a message (as numbers), transcribes a recorded memo with Whisper, reads it back, and,
 * only when the gateway says "send it" for that memo, sends the words it transcribed itself through the same
 * replier as every other surface. The gateway never supplies text or names a target.
 */
export class MemoInbox {
  private readonly now: () => number;
  private unwatch: (() => void) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private running = false;
  private dirty = false;
  private readonly handled: string[] = [];
  /** When each handled id was taken, so a restart keeps it only as long as the message could still be replayed. */
  private readonly handledAt = new Map<string, number>();
  private activity: CallActivity | null = null;
  private readonly pending = new Map<string, Pending>();
  /** New chats read back and awaiting a yes, by the `newchat` message's id. */
  private readonly pendingNew = new Map<string, PendingNewChat>();
  private readonly newChatStarts: number[] = [];
  private readonly directory: Directory;
  private readonly intake: MemoIntake;
  private readonly speech: CallSpeech;
  /** Calls out that may take a message for, or read the status of, the chat that asked: the call's id is their "version". */
  private readonly calls = new Map<
    string,
    {
      target: string;
      label: string;
      at: number;
    }
  >();
  private readonly sends: number[] = [];
  private readonly answers: number[] = [];

  constructor(private readonly deps: MemoInboxDependencies) {
    this.now = deps.now ?? Date.now;
    this.intake = new MemoIntake(deps, { now: this.now });
    this.speech = new CallSpeech(deps, { now: this.now });
    this.directory = new Directory(deps, {
      now: this.now,
      persist: () => this.persist(),
      stopped: () => this.stopped,
      canParts: () => this.intake.canParts,
    });
    this.restore();
  }

  /** Whether a phone call looks to be up: the gateway sent something lately. */
  busy(): { busy: boolean; since?: number } {
    return busyAt(this.activity, this.now());
  }

  private touchActivity(): void {
    this.activity = touchedActivity(this.activity, this.now());
  }

  /** Loads a call in progress saved by an earlier run, dropping what has expired. */
  private restore(): void {
    const { stateFile } = this.deps;
    if (!stateFile) return;
    const saved = loadCallState(stateFile);
    if (!saved) return;
    const now = this.now();
    this.directory.restore(saved.versions, now);
    for (const { key, ...call } of saved.calls) {
      if (now - (call.at as number) > CALL_TARGET_TTL_MS) continue;
      this.calls.set(key, call as unknown as typeof this.calls extends Map<string, infer C> ? C : never);
    }
    for (const { id, ...p } of saved.pending) {
      if (now - (p.at as number) > PENDING_TTL_MS) continue;
      this.pending.set(id, p as unknown as Pending);
    }
    for (const { id, ...p } of saved.pendingNew) {
      if (now - (p.at as number) > PENDING_TTL_MS) continue;
      this.pendingNew.set(id, { ...(p as unknown as PendingNewChat), busy: false });
    }
    for (const h of saved.handled) {
      if (now - h.at > UP_TTL_MS * 2) continue;
      this.handled.push(h.id);
      this.handledAt.set(h.id, h.at);
    }
  }

  private persist(): void {
    const { stateFile } = this.deps;
    if (!stateFile) return;
    const now = this.now();
    saveCallState(stateFile, {
      v: 1,
      savedAt: now,
      versions: this.directory.snapshot(now),
      calls: [...this.calls].map(([key, call]) => ({ key, ...call })),
      pending: [...this.pending].map(([id, p]) => ({ id, ...p })),
      pendingNew: [...this.pendingNew].map(([id, p]) => ({ id, ...p, busy: false })),
      handled: this.handled.map((id) => ({ id, at: this.handledAt.get(id) ?? now })),
    });
  }

  start(): void {
    this.stopped = false;
    this.unwatch = this.deps.store.watch(`channels/${this.deps.channel}/${UP_KIND}`, () => this.wake(), {
      onError: (error) => logger.warn("voice memo stream", { error: error.message }),
    });
    this.timer = setInterval(() => {
      this.wake();
      void this.publish().catch(() => undefined);
      void this.intake.sweepParts(false).catch(() => undefined);
    }, 60_000);
    this.timer.unref?.();
    void this.publish().catch(() => undefined);
    void this.intake.sweepParts(true).catch(() => undefined);
  }

  stop(): void {
    this.stopped = true;
    this.unwatch?.();
    this.unwatch = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Writes the list of who can take a message, when it changed (or is getting old). */
  publish(): Promise<void> {
    return this.directory.publish();
  }

  private wake(): void {
    if (this.stopped) return;
    if (this.running) {
      this.dirty = true;
      return;
    }
    this.running = true;
    void this.pass()
      .catch((error: unknown) =>
        logger.warn("voice memo pass failed", { error: error instanceof Error ? error.message : String(error) }),
      )
      .finally(() => {
        this.running = false;
        if (this.dirty) {
          this.dirty = false;
          this.wake();
        }
      });
  }

  /** One pass over what the gateway sent; exposed for tests. */
  async pass(): Promise<void> {
    const { store, channel, key } = this.deps;
    const docs = await store.list(`channels/${channel}/${UP_KIND}`);
    // Pieces of a recording are never messages: take them in (decoding starts now) before any message is looked at.
    for (const { id, doc } of docs) if (id.startsWith(UP_AUDIO_PREFIX)) this.intake.takePart(id, doc);
    for (const { id, doc } of docs) {
      if (this.stopped) return;
      if (id.startsWith(UP_AUDIO_PREFIX)) continue;
      if (this.handled.includes(id)) {
        await store.delete(upPath(channel, id)).catch(() => undefined);
        continue;
      }
      const read = readUp(key, id, doc, this.now());
      // Remember first, then claim: a second pass must see it as taken, and an undeletable one is not run twice.
      this.handled.push(id);
      this.handledAt.set(id, this.now());
      if (this.handled.length > REMEMBER) this.handledAt.delete(this.handled.shift() as string);
      try {
        await store.delete(upPath(channel, id));
      } catch {
        this.handled.splice(this.handled.indexOf(id), 1);
        this.handledAt.delete(id);
        continue;
      }
      this.persist();
      if (!read.ok) {
        logger.info("voice memo dropped", { reason: read.reason });
        continue;
      }
      this.touchActivity();
      if ("dirVersion" in read.message && this.directory.versions.has(read.message.dirVersion)) {
        this.directory.versionUsed.set(read.message.dirVersion, this.now());
      }
      const answer = await this.handle(read.message).catch((error: unknown): DownMessage => {
        logger.warn("voice memo failed", { error: error instanceof Error ? error.message : String(error) });
        return { v: 1, id, at: this.now(), status: "refused", reason: REFUSED_SAYS.wentWrong };
      });
      this.persist();
      await store.set(downPath(channel, id), sealDown(key, await this.speech.withRefusalAudio(answer)));
    }
  }

  /** The call `callId` is about this chat: its id then names a one-chat list for memos and status (9 and 0 on the keypad). */
  registerCall(callId: string, target: string, label: string): void {
    const now = this.now();
    for (const [id, call] of this.calls) {
      if (now - call.at <= CALL_TARGET_TTL_MS) continue;
      this.calls.delete(id);
    }
    this.calls.set(callId, { target, label, at: now });
    this.touchActivity();
    this.persist();
  }

  /** The chats a list version names by number: a published list, or the one chat a call out is about. */
  private targetsOf(version: string): string[] | undefined {
    const call = this.calls.get(version);
    return this.directory.versions.get(version) ?? (call ? [call.target] : undefined);
  }

  /** What to call a chat: as listed now, else as the call out named it, else by number. */
  private labelOf(version: string, target: string, choice: number): string {
    return (
      this.deps.targets().find((t) => t.target === target)?.label ?? this.calls.get(version)?.label ?? `chat ${choice}`
    );
  }

  /** Notes the chat used by phone and republishes, so the next call offers it first. */
  private rememberLast(target: string): void {
    const { lastChat } = this.deps;
    if (!lastChat || lastChat.get() === target) return;
    lastChat.set(target);
    void this.publish().catch(() => undefined);
  }

  private refuse(id: string, reason: string): DownMessage {
    return { v: 1, id, at: this.now(), status: "refused", reason };
  }

  /**
   * A question about a chat, or where it stands, answered aloud. Read-only by construction: nothing here reaches
   * `send`, `canSend` or any writer, so a question can never become a message to an agent or change a chat.
   */
  private async handleAnswer(message: Extract<UpMessage, { kind: "ask" | "status" }>): Promise<DownMessage> {
    const { describe, answer, trace } = this.deps;
    if (!describe || !answer) return this.refuse(message.id, REFUSED_SAYS.noAnswering);
    const now = this.now();
    while (this.answers.length > 0 && now - this.answers[0]! > 60 * 60_000) this.answers.shift();
    if (this.answers.length >= MAX_ANSWERS_PER_HOUR) return this.refuse(message.id, REFUSED_SAYS.tooManyQuestions);
    let target: string;
    let label: string;
    let question = "";
    if (message.kind === "status") {
      const found = this.targetsOf(message.dirVersion)?.[message.choice - 1];
      if (!found) return this.refuse(message.id, REFUSED_SAYS.staleList);
      target = found;
      label = this.labelOf(message.dirVersion, found, message.choice);
    } else {
      // Not deleted: the same recording may be sent after it was asked about, or asked again.
      const pending = this.pending.get(message.memoId);
      if (!pending) return this.refuse(message.id, REFUSED_SAYS.recordingGone);
      target = pending.target;
      label = pending.label;
      question = pending.text;
    }
    this.answers.push(now);
    this.rememberLast(target);
    let text: string;
    const began = Date.now();
    try {
      if (message.kind === "status") {
        const read = describe(target, label);
        if (!read) return this.refuse(message.id, couldNotFind(label));
        text = read;
      } else {
        text = await Promise.race([
          answer(target, label, question),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("took too long")), ANSWER_BUDGET_MS).unref(),
          ),
        ]);
      }
    } catch (error) {
      logger.warn("voice answer failed", { error: error instanceof Error ? error.message : String(error) });
      trace?.("warn", message.kind === "ask" ? "Could not answer the question" : "Could not read the status", {
        label,
      });
      return this.refuse(message.id, ASK_FAILED);
    }
    text = text.slice(0, MAX_ANSWER_CHARS);
    trace?.(
      "step",
      message.kind === "ask" ? `Question answered in ${((Date.now() - began) / 1000).toFixed(1)} s` : "Status read out",
      { label, ms: Date.now() - began },
    );
    trace?.("said", text, { label });
    const spoken = await this.speech.spokenFields(message.id, text);
    return { v: 1, id: message.id, at: this.now(), status: "answer", text, ...spoken };
  }

  private async handle(message: UpMessage): Promise<DownMessage> {
    const now = this.now();
    for (const [memoId, pending] of this.pending) if (now - pending.at > PENDING_TTL_MS) this.pending.delete(memoId);

    if (message.kind === "memo") {
      const targets = this.targetsOf(message.dirVersion);
      const target = targets?.[message.choice - 1];
      if (!target) return this.refuse(message.id, REFUSED_SAYS.staleList);
      const label = this.labelOf(message.dirVersion, target, message.choice);
      const { trace } = this.deps;
      const speech = await this.intake.audioOf(message);
      if (speech.kind === "refused") {
        trace?.("warn", "The recording did not arrive whole", { label });
        return this.refuse(message.id, speech.reason);
      }
      trace?.("step", `Recording received (${speech.note})`, { label });
      let text: string;
      const began = Date.now();
      try {
        text = await this.intake.transcribeUp(speech);
      } catch (error) {
        logger.warn("voice memo could not be transcribed", {
          error: error instanceof Error ? error.message : String(error),
        });
        trace?.("warn", "Could not transcribe the recording", { label });
        return this.refuse(message.id, REFUSED_SAYS.notMadeOut);
      }
      if (!text) {
        trace?.("warn", "Nothing was heard in the recording", { label });
        return this.refuse(message.id, REFUSED_SAYS.heardNothing);
      }
      const transcribedMs = Date.now() - began;
      // The Mac's voice starts on the words as soon as they are known; the trace lines are written meanwhile.
      const spokenPromise = this.speech.memoReadBackFields(message.id, text, label);
      trace?.("heard", text, { ms: transcribedMs, label });
      trace?.("step", `Transcribed in ${(transcribedMs / 1000).toFixed(1)} s`, { ms: transcribedMs, label });
      trace?.("said", text, { label });
      this.pending.set(message.id, { target, label, text, at: this.now() });
      while (this.pending.size > MAX_PENDING) this.pending.delete(this.pending.keys().next().value as string);
      const { audio: spoken, audioFollows } = await spokenPromise;
      const renderMs = Date.now() - began - transcribedMs;
      if (this.deps.readBack || audioFollows)
        trace?.(
          spoken ? "step" : "warn",
          spoken
            ? `Read-back voice ${audioFollows ? "started" : "rendered"} in ${(renderMs / 1000).toFixed(1)} s`
            : `Read-back voice not ready after ${(renderMs / 1000).toFixed(1)} s; the add-on will speak it`,
          { ms: renderMs, label },
        );
      return {
        v: 1,
        id: message.id,
        at: this.now(),
        status: "transcript",
        text,
        label,
        ...(spoken ? { audio: spoken } : {}),
        ...(audioFollows ? { audioFollows } : {}),
      };
    }

    if (message.kind === "status" || message.kind === "ask") return this.handleAnswer(message);
    if (message.kind === "newchat") return this.handleNewChat(message);
    if (message.kind === "start") return this.handleStart(message);

    const pending = this.pending.get(message.memoId);
    if (!pending) return this.refuse(message.id, REFUSED_SAYS.messageGone);
    this.pending.delete(message.memoId);
    const delivered = await this.deliver(pending.target, pending.label, pending.text);
    if (!delivered.sent) return this.refuse(message.id, delivered.reason);
    return { v: 1, id: message.id, at: this.now(), status: "sent" };
  }

  /** One reply for a new chat's turn: the words, the Mac's voice for them, and what the call does with it. */
  private async newChatReply(
    id: string,
    outcome: "started" | "declined" | "again",
    text: string,
    label: string,
  ): Promise<DownMessage> {
    this.deps.trace?.("said", text, { label });
    const spoken = await this.speech.spokenFields(id, text);
    return {
      v: 1,
      id,
      at: this.now(),
      status: "newchat",
      outcome,
      text,
      ...spoken,
    };
  }

  /**
   * What the person wants a new chat to do, recorded. Nothing starts here: the words are transcribed, kept, and read
   * back with the workspace and the model; only a later `start` (the keypad's 1, or a spoken yes) runs them.
   */
  private async handleNewChat(message: Extract<UpMessage, { kind: "newchat" }>): Promise<DownMessage> {
    const { newChat, trace } = this.deps;
    if (!newChat) return this.refuse(message.id, NEW_CHAT_SAYS.unavailable);
    const space = this.directory.newChatSpaces.get(message.dirVersion)?.[message.workspace - 1];
    if (!space) return this.refuse(message.id, NEW_CHAT_SAYS.stale);
    const { label } = space;
    const speech = await this.intake.audioOf(message);
    if (speech.kind === "refused") {
      trace?.("warn", "The recording did not arrive whole", { label });
      return this.refuse(message.id, speech.reason);
    }
    trace?.("step", `Recording received (${speech.note})`, { label });
    let text: string;
    const began = Date.now();
    try {
      text = cleanNewChatText(await this.intake.transcribeUp(speech));
    } catch (error) {
      logger.warn("voice new chat could not be transcribed", {
        error: error instanceof Error ? error.message : String(error),
      });
      trace?.("warn", "Could not transcribe the recording", { label });
      return this.refuse(message.id, REFUSED_SAYS.notMadeOut);
    }
    if (!text) {
      trace?.("warn", "Nothing was heard in the recording", { label });
      return this.refuse(message.id, REFUSED_SAYS.heardNothing);
    }
    const transcribedMs = Date.now() - began;
    trace?.("heard", text, { ms: transcribedMs, label });
    const model = newChat.model();
    this.pendingNew.set(message.id, {
      workspaceId: space.workspaceId,
      label,
      text,
      model,
      at: this.now(),
      tries: 0,
      busy: false,
    });
    while (this.pendingNew.size > MAX_PENDING_NEW_CHATS) {
      this.pendingNew.delete(this.pendingNew.keys().next().value as string);
    }
    const modelLabel = model ? spokenModelLabel(model.label) : undefined;
    // The read-back in the Mac's voice (the add-on says exactly these words), within a short budget.
    const sentence = newChatReadBack(text, label, modelLabel);
    let spoken: Clip | undefined;
    const streamed = await this.speech.readBackParts(message.id, text, newChatReadBackSpeech(text, label, modelLabel));
    if (!streamed && this.deps.speech) {
      spoken = await Promise.race([
        this.speech.answerAudio(sentence),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), READ_BACK_BUDGET_MS).unref()),
      ]);
    }
    trace?.("said", sentence, { label });
    return {
      v: 1,
      id: message.id,
      at: this.now(),
      status: "transcript",
      text,
      label,
      ...(modelLabel ? { model: modelLabel } : {}),
      ...(streamed ? streamed : spoken ? { audio: spoken } : {}),
    };
  }

  /**
   * Starts the new chat read back as `memoId`, through the same `startChat` as the phone app. Only an explicit yes gets
   * here: the keypad's 1 (a `start` with no recording) or a spoken answer this Mac transcribed itself that is a plain
   * yes. The words are the ones kept at read-back; nothing the gateway sends can change them, or the workspace or model.
   */
  private async handleStart(message: Extract<UpMessage, { kind: "start" }>): Promise<DownMessage> {
    const { newChat, trace } = this.deps;
    if (!newChat) return this.refuse(message.id, NEW_CHAT_SAYS.unavailable);
    const now = this.now();
    for (const [id, waiting] of this.pendingNew) if (now - waiting.at > PENDING_TTL_MS) this.pendingNew.delete(id);
    const pending = this.pendingNew.get(message.memoId);
    if (!pending || pending.busy) return this.refuse(message.id, NEW_CHAT_SAYS.gone);
    const { label } = pending;
    if (message.audio !== undefined || message.audioParts !== undefined) {
      pending.busy = true;
      let heard = "";
      try {
        const speech = await this.intake.audioOf(message);
        if (speech.kind === "refused") throw new Error(speech.reason);
        heard = await this.intake.transcribeUp(speech);
      } catch (error) {
        logger.warn("voice new chat answer could not be transcribed", {
          error: error instanceof Error ? error.message : String(error),
        });
        trace?.("warn", "Could not transcribe the answer", { label });
      } finally {
        pending.busy = false;
      }
      trace?.("heard", heard || "(nothing)", { label });
      const next = confirmStep(heard, pending.tries);
      if (next.step === "declined") {
        this.pendingNew.delete(message.memoId);
        return this.newChatReply(message.id, "declined", NEW_CHAT_SAYS.declined, label);
      }
      if (next.step === "again") {
        pending.tries = next.tries;
        return this.newChatReply(message.id, "again", NEW_CHAT_SAYS.again, label);
      }
    }
    // Taken first, so a repeated or replayed start can never start the same chat twice.
    this.pendingNew.delete(message.memoId);
    while (this.newChatStarts.length > 0 && now - this.newChatStarts[0]! > 60 * 60_000) this.newChatStarts.shift();
    if (this.newChatStarts.length >= MAX_NEW_CHATS_PER_HOUR) {
      trace?.("warn", "Too many new chats by phone this hour", { label });
      return this.refuse(message.id, NEW_CHAT_SAYS.limit);
    }
    this.newChatStarts.push(now);
    let outcome: StartChatOutcome;
    try {
      outcome = await newChat.start({
        workspaceId: pending.workspaceId,
        text: pending.text,
        ...(pending.model
          ? {
              model: {
                id: pending.model.id,
                agent: pending.model.agent,
                ...(pending.model.level ? { level: pending.model.level } : {}),
              },
            }
          : {}),
      });
    } catch (error) {
      logger.warn("voice new chat failed", { error: error instanceof Error ? error.message : String(error) });
      outcome = { ok: false, reason: "threw" };
    }
    if (!outcome.ok) {
      trace?.("warn", `Could not start a new chat: ${outcome.reason.slice(0, 160)}`, { label });
      return this.refuse(message.id, NEW_CHAT_SAYS.failed);
    }
    trace?.("step", `Started a new chat in ${label}`, { label });
    const shown = pending.text.length > 200 ? `${pending.text.slice(0, 200)}…` : pending.text;
    this.deps.note(`Started by phone in ${label}: \u201c${shown}\u201d`);
    this.rememberLast(outcome.sessionId);
    return this.newChatReply(message.id, "started", `${NEW_CHAT_SAYS.started} ${NEW_CHAT_SAYS.bye}`, label);
  }

  /**
   * Sends words the person has confirmed to a chat, through the same replier as every other surface: the hourly limit,
   * whether the chat can still take one, the send, and the notes. The one place a phone message leaves the Mac.
   */
  private async deliver(
    target: string,
    label: string,
    text: string,
  ): Promise<{ sent: true } | { sent: false; reason: string }> {
    const now = this.now();
    while (this.sends.length > 0 && now - this.sends[0]! > 60 * 60_000) this.sends.shift();
    if (this.sends.length >= MAX_SENDS_PER_HOUR) return { sent: false, reason: REFUSED_SAYS.tooManyMessages };
    if (!this.deps.canSend(target)) {
      this.deps.trace?.("warn", `${label} is busy, nothing sent`, { label });
      return { sent: false, reason: chatBusy(label) };
    }
    this.sends.push(now);
    this.rememberLast(target);
    const outcome = await this.deps.send(target, text, (reason) => {
      this.deps.note(`The message you phoned in for ${label} did not go through: ${reason}`);
    });
    if (outcome.status === "refused" || outcome.status === "unconfirmed") {
      this.deps.trace?.("warn", outcome.reason.slice(0, 200), { label });
      return { sent: false, reason: outcome.reason.slice(0, 200) };
    }
    this.deps.trace?.("step", `Sent to ${label}`, { label });
    const shown = text.length > 200 ? `${text.slice(0, 200)}…` : text;
    this.deps.note(`Sent by phone to ${label}: \u201c${shown}\u201d`);
    return { sent: true };
  }
}
