// The shapes the call-in parts share: who can take a message (`MemoTarget`), the trace kinds, and the dependency
// object of `MemoInbox`, regrouped per part (directory, intake, speech, answers, new chat, delivery). Types only: it
// holds no behaviour (bar the one `canAsk` predicate) and imports no part.
import type { CloudStore } from "../cloud/store.js";
import type { ReplyFailureHandler, ReplyOutcome } from "../fleet/reply-types.js";
import type { StartChatOutcome } from "../fleet/chat-starter.js";
import type { Clip } from "./clips.js";
import type { Fillers } from "./fillers.js";
import type { Transcriber } from "./transcribe.js";

export type MemoStore = Pick<CloudStore, "get" | "list" | "set" | "delete" | "watch">;

/** A chat that can take a message right now. */
export interface MemoTarget {
  target: string;
  label: string;
  /** The workspace it belongs to (`workspaceKeyOf`), for favourites. */
  workspace: string | null;
  /** The workspace as spoken ("squeak, fix parser", `spokenWorkspace`); absent: the label stands in. */
  workspaceLabel?: string;
  /** It waits on the person (an approval or a question): the fallback "last chat" when none was used by phone. */
  waiting?: boolean;
}

export type TraceKind = "step" | "said" | "heard" | "key" | "warn";

/** What every part reads: the store, the channel and its key, the clock, the trace and the call-state file. */
export interface BaseDependencies {
  store: MemoStore;
  channel: string;
  key: string;
  /** A line for the call trace. */
  trace?: (kind: TraceKind, text: string, extra?: { ms?: number; label?: string }) => void;
  now?: () => number;
  /** Where a call in progress is kept across a restart (`voice-call-state.json`); absent = in memory only. */
  stateFile?: string;
}

/** Intake: how a recording is turned into words. */
export interface IntakeDependencies extends BaseDependencies {
  transcriber: Transcriber;
  /** Tests: how long to wait for a piece that has not arrived, and how often to look. */
  partsWaitMs?: number;
  partsPollMs?: number;
}

/** Speech: the Mac's voice for what a call hears (read-backs, answers, refusals). */
export interface SpeechDependencies extends BaseDependencies, Pick<AnswerDependencies, "describe" | "answer"> {
  /** The Mac's recording of the read-back sentence; undefined (or a failure) leaves it to the add-on. */
  readBack?: (text: string, label: string, ask?: boolean) => Promise<Clip | undefined>;
  /** The Mac's recording of an answer's words; undefined (or a failure) leaves it to the add-on. */
  speech?: (text: string) => Promise<Clip | undefined>;
  /**
   * The same words one sentence at a time (`NaturalVoice.sentenceClips`: each clip handed over in order as it is made,
   * its text exactly the sentence of `splitSentences`). With `streamsAnswers()` true (an add-on that plays them as they
   * arrive) an answer goes out after its first sentence and the rest follow as `replyaudio-` documents.
   */
  speechStream?: (
    text: string,
    onPart: (part: { index: number; total: number; clip: Clip }) => void,
    /** The smallest later part (`laterPartMinChars`); the parts must be those `speechParts(text, laterMin)` names. */
    laterMin?: number,
  ) => Promise<void>;
  /**
   * The voice's real-time factor (render time / audio time) and speaking speed. With it a streamed answer is held until
   * the audio rendered covers the estimated render time of the rest (`canStartAnswer`), so playback cannot starve;
   * without it the reply goes with the first part.
   */
  speechPace?: () => { rtf: number; speed: number };
  streamsAnswers?: () => boolean;
  /**
   * The read-back as separate clips (`NaturalVoice.partClips`: a fixed head, the words, a fixed tail, each handed over in
   * order as it is made, its text exactly the part). With `streamsReadBack()` true (add-on 0.19.0) the transcript goes
   * out after the head's clip and the rest follow as `replyaudio-` documents, like an answer's sentences.
   */
  speechParts?: (
    parts: string[],
    onPart: (part: { index: number; total: number; clip: Clip }) => void,
  ) => Promise<void>;
  streamsReadBack?: () => boolean;
  /**
   * With an add-on that plays the Mac's clip on a refusal (0.20.0): a refusal then carries its own clip, made within a
   * short budget. Absent or false: a refusal is text only, as before.
   */
  refusalAudio?: () => boolean;
}

/** Read-only answers for a call: where a chat stands and an answer to a spoken question. */
export interface AnswerDependencies {
  /**
   * Read-only answers for a call: where a chat stands (`describe`, from what Squeak knows, null when the chat is gone)
   * and an answer to a spoken question (`answer`, a headless model with no tools; throws a sentence fit to say when it
   * cannot). Both must write nothing, send nothing and touch no chat. With both, the directory says it can ask.
   */
  describe?: (target: string, label: string) => string | null;
  answer?: (target: string, label: string, question: string) => Promise<string>;
}

/** Starting a new chat from a call. */
export interface NewChatDependencies {
  /**
   * Starting a NEW chat from a call in (add-on 0.18.0 and newer). `supported` is that gate (an older add-on never sees
   * `newChat` in the directory). `workspaceId` says whether Squeak may start a chat in a directory workspace (its key
   * is `workspaceKeyOf`) and which Conductor workspace that is; `model` is the owner's "New chats from calls use" pick
   * as it stands now (null: the workspace's usual model); `start` is the SAME `newChatControl().startChat` the phone
   * uses, so its validation and size caps hold. Absent: the Mac takes no `newchat` or `start`.
   */
  newChat?: {
    supported: () => boolean;
    workspaceId: (workspaceKey: string) => string | null;
    model: () => { id: string; level?: string; agent: "claude" | "codex"; label: string } | null;
    start: (args: {
      workspaceId: string;
      text: string;
      model?: { id: string; level?: string; agent: "claude" | "codex" };
    }) => Promise<StartChatOutcome>;
  };
}

/** The directory: the list of chats the gateway reads, its audio, and what it is made from. */
export interface DirectoryDependencies
  extends
    BaseDependencies,
    Pick<AnswerDependencies, "describe" | "answer">,
    Pick<NewChatDependencies, "newChat">,
    Pick<SpeechDependencies, "streamsReadBack"> {
  /** Chats that can take a message now, most pressing first. Read each time the list is published. */
  targets: () => MemoTarget[];
  /** The extension allowed to call in: the Mac's "who to ring" setting. */
  caller: () => string | null;
  /** False while Phone calls are switched off (voice/settings.ts `enabled`): the list is not published. Absent: on. */
  enabled?: () => boolean;
  /** Favourite workspaces for calling in, in any order. None: a flat list of chats, as before. */
  favorites?: () => Array<{ n: number; workspace: string; label: string }>;
  /** The Mac's own recordings of these call-in prompts (voice/natural-voice.ts); absent or empty: the add-on speaks. */
  audioClips?: (texts: string[]) => Promise<Clip[]>;
  /** Makes the fixed part of the read-back for these chats ahead of any call (after the prompts are published). */
  prepareReadBack?: (labels: string[], ask?: boolean) => Promise<void>;
  /**
   * Makes the lines the Mac itself says (refusals, a new chat's outcomes, the ones naming a chat) ahead of
   * any call, local only and at background priority, so attaching a clip to a message at call time is a cache hit.
   */
  prepareMacSays?: (texts: string[]) => Promise<void>;
  /** Makes these fixed read-back words ahead of any call, so the head and tail are in the cache when a call needs them. */
  prepareSpeech?: (texts: string[]) => Promise<void>;
  /**
   * The waiting lines in the owner's character (voice/fillers.ts), for an add-on that says them (0.20.0); null: none are
   * sent and the add-on says its two fixed lines. Read at each publish, and part of the list's version.
   */
  fillers?: () => Fillers | null;
  /** Read at each publish: true offers the newest chat waiting on the person first (`DirectoryDoc.last`). Absent: no. */
  offerWaitingChat?: () => boolean;
  /** The owner's persona is terse (voice/settings.ts): calls in drop the pleasantries. Read at each publish. */
  terse?: () => boolean;
  /**
   * Which voice the Mac records the prompts in (engine, voice, emotion). Part of the list's version, so a change of
   * voice publishes the list again and the add-on gets recordings in the new voice instead of keeping the old ones.
   */
  voiceKey?: () => string;
  /**
   * The prompts' audio is out: the directory naming it is written (or there was none to name). `voiceKey` is the one
   * the list was made for, so a caller can ignore a pass for a voice it has since changed.
   */
  audioPublished?: (version: string, voiceKey: string | null) => void;
}

/** Delivery of a confirmed message: whether a chat can take it, the send, the note and the chat used last. */
export interface DeliveryDependencies extends BaseDependencies {
  /** Whether this chat can still take one at the moment of sending (it may have started working). */
  canSend: (target: string) => boolean;
  send: (target: string, text: string, onFailed: ReplyFailureHandler) => Promise<ReplyOutcome>;
  /** A one-off note to Telegram and Cliq: what was sent by phone. */
  note: (text: string) => void;
  /**
   * The chat last used by phone (a message sent, a question or status asked), saved across restarts. With it the
   * directory names that chat first (`last`); without it, or when it cannot take a message now, the newest chat waiting
   * on the person stands in.
   */
  lastChat?: { get: () => string | null; recent?: (maxAgeMs: number) => string | null; set: (target: string) => void };
}

/** Everything `MemoInbox` takes, as it always did: the union of the parts' dependencies. */
export interface MemoInboxDependencies
  extends
    BaseDependencies,
    IntakeDependencies,
    SpeechDependencies,
    AnswerDependencies,
    NewChatDependencies,
    DirectoryDependencies,
    DeliveryDependencies {}

/** Whether this Mac can answer a spoken question or status: both read-only hooks are wired. */
export function canAsk(deps: Pick<AnswerDependencies, "describe" | "answer">): boolean {
  return Boolean(deps.describe && deps.answer);
}
