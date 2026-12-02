// Starting a NEW chat from a call: the words are recorded and read back with the workspace and the model, and only a
// later `start` (the keypad's 1, or a spoken yes the confirm state machine accepts) runs them through `newChat.start`.
import { logger } from "../utils/logger.js";
import type { StartChatOutcome } from "../fleet/chat-starter.js";
import type { Clip } from "./clips.js";
import { confirmStep } from "./call-in-confirm.js";
import type { Directory } from "./call-in-directory.js";
import { spokenModelLabel } from "./call-in-directory.js";
import type { MemoIntake } from "./call-in-intake.js";
import { READ_BACK_BUDGET_MS, type CallSpeech } from "./call-in-speech.js";
import type {
  BaseDependencies,
  DeliveryDependencies,
  NewChatDependencies,
  SpeechDependencies,
} from "./call-in-types.js";
import type { DownMessage, UpMessage } from "./memo-protocol.js";
import { NEW_CHAT_SAYS, REFUSED_SAYS, newChatReadBack } from "./prompts.js";
import { newChatReadBackSpeech } from "./read-back-parts.js";

export type NewChatPartDependencies = BaseDependencies &
  NewChatDependencies &
  Pick<SpeechDependencies, "speech"> &
  Pick<DeliveryDependencies, "note">;

/** A new chat read back and awaiting the person's yes. */
export interface PendingNewChat {
  workspaceId: string;
  label: string;
  text: string;
  model: { id: string; level?: string; agent: "claude" | "codex"; label: string } | null;
  at: number;
  tries: number;
  /** A spoken answer is being transcribed: a second `start` for the same memo must not run beside it. */
  busy: boolean;
}

/** How long a recorded message waits for its yes. */
export const PENDING_TTL_MS = 10 * 60_000;
/** A chat started by phone is a deliberate act: a few an hour is a person, more is a stuck loop. */
const MAX_NEW_CHATS_PER_HOUR = 6;
const MAX_PENDING_NEW_CHATS = 10;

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

export class NewChat {
  /** New chats read back and awaiting a yes, by the `newchat` message's id. */
  readonly pendingNew = new Map<string, PendingNewChat>();
  private readonly newChatStarts: number[] = [];

  constructor(
    private readonly deps: NewChatPartDependencies,
    private readonly parts: { intake: MemoIntake; speech: CallSpeech; directory: Directory },
    private readonly hooks: {
      now: () => number;
      refuse: (id: string, reason: string) => DownMessage;
      rememberLast: (target: string) => void;
    },
  ) {}

  /** One reply for a new chat's turn: the words, the Mac's voice for them, and what the call does with it. */
  private async newChatReply(
    id: string,
    outcome: "started" | "declined" | "again",
    text: string,
    label: string,
  ): Promise<DownMessage> {
    this.deps.trace?.("said", text, { label });
    const spoken = await this.parts.speech.spokenFields(id, text);
    return {
      v: 1,
      id,
      at: this.hooks.now(),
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
  async handleNewChat(message: Extract<UpMessage, { kind: "newchat" }>): Promise<DownMessage> {
    const { newChat, trace } = this.deps;
    if (!newChat) return this.hooks.refuse(message.id, NEW_CHAT_SAYS.unavailable);
    const space = this.parts.directory.newChatSpaces.get(message.dirVersion)?.[message.workspace - 1];
    if (!space) return this.hooks.refuse(message.id, NEW_CHAT_SAYS.stale);
    const { label } = space;
    const speech = await this.parts.intake.audioOf(message);
    if (speech.kind === "refused") {
      trace?.("warn", "The recording did not arrive whole", { label });
      return this.hooks.refuse(message.id, speech.reason);
    }
    trace?.("step", `Recording received (${speech.note})`, { label });
    let text: string;
    const began = Date.now();
    try {
      text = cleanNewChatText(await this.parts.intake.transcribeUp(speech));
    } catch (error) {
      logger.warn("voice new chat could not be transcribed", {
        error: error instanceof Error ? error.message : String(error),
      });
      trace?.("warn", "Could not transcribe the recording", { label });
      return this.hooks.refuse(message.id, REFUSED_SAYS.notMadeOut);
    }
    if (!text) {
      trace?.("warn", "Nothing was heard in the recording", { label });
      return this.hooks.refuse(message.id, REFUSED_SAYS.heardNothing);
    }
    const transcribedMs = Date.now() - began;
    trace?.("heard", text, { ms: transcribedMs, label });
    const model = newChat.model();
    this.pendingNew.set(message.id, {
      workspaceId: space.workspaceId,
      label,
      text,
      model,
      at: this.hooks.now(),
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
    const streamed = await this.parts.speech.readBackParts(
      message.id,
      text,
      newChatReadBackSpeech(text, label, modelLabel),
    );
    if (!streamed && this.deps.speech) {
      spoken = await Promise.race([
        this.parts.speech.answerAudio(sentence),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), READ_BACK_BUDGET_MS).unref()),
      ]);
    }
    trace?.("said", sentence, { label });
    return {
      v: 1,
      id: message.id,
      at: this.hooks.now(),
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
  async handleStart(message: Extract<UpMessage, { kind: "start" }>): Promise<DownMessage> {
    const { newChat, trace } = this.deps;
    if (!newChat) return this.hooks.refuse(message.id, NEW_CHAT_SAYS.unavailable);
    const now = this.hooks.now();
    for (const [id, waiting] of this.pendingNew) if (now - waiting.at > PENDING_TTL_MS) this.pendingNew.delete(id);
    const pending = this.pendingNew.get(message.memoId);
    if (!pending || pending.busy) return this.hooks.refuse(message.id, NEW_CHAT_SAYS.gone);
    const { label } = pending;
    if (message.audio !== undefined || message.audioParts !== undefined) {
      pending.busy = true;
      let heard = "";
      try {
        const speech = await this.parts.intake.audioOf(message);
        if (speech.kind === "refused") throw new Error(speech.reason);
        heard = await this.parts.intake.transcribeUp(speech);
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
      return this.hooks.refuse(message.id, NEW_CHAT_SAYS.limit);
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
      return this.hooks.refuse(message.id, NEW_CHAT_SAYS.failed);
    }
    trace?.("step", `Started a new chat in ${label}`, { label });
    const shown = pending.text.length > 200 ? `${pending.text.slice(0, 200)}…` : pending.text;
    this.deps.note(`Started by phone in ${label}: \u201c${shown}\u201d`);
    this.hooks.rememberLast(outcome.sessionId);
    return this.newChatReply(message.id, "started", `${NEW_CHAT_SAYS.started} ${NEW_CHAT_SAYS.bye}`, label);
  }
}
