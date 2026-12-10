// The one place every line Squeak's voice says is written (call-in menus and flows, the Mac's refusals and outcomes, call-out
// scripts, waiting lines, status readouts), and the place the lists of lines to make ahead are computed from.
// It must import nothing but voice-constants and types: the Home Assistant gateway bundle pulls it in. A sentence written
// anywhere else is a bug (`prompts-scan.test.ts`); a new export needs a `ROUTES` entry saying how it is prepared.
import { MENU_CHOICES } from "./voice-constants.js";
import type { DirectoryDoc, DirectoryWorkspace } from "./memo-protocol.js";

/**
 * How a line is made ready, so that nothing is spoken without having been considered for making ahead:
 * - `upload`: part of the set the Mac records and uploads for the add-on (`callInTiers`, in `tier` 1 to 3).
 * - `mac`: recorded by the Mac (`prepareMacSays`) and attached to the message that carries it.
 * - `idle`: made at idle for the call flows (`fixedPhrases`).
 * - `readback`: the fixed parts of a read-back, made per chat (`prepareReadBack`).
 * - `directory`: sent in the directory itself and recorded with the set (the owner's waiting lines).
 * - `live`: put together from words only known at the point of use, or said only on request: never made ahead.
 */
export type Route =
  | { route: "upload"; tier: 1 | 2 | 3 }
  | { route: "mac" }
  | { route: "idle" }
  | { route: "readback" }
  | { route: "directory" }
  | { route: "live"; why: string };

// ---------------------------------------------------------------------------------------------------------------------
// Call in: what the add-on says on its own.

export const GREETING = "Hello, this is Squeak.";
/** The opening words of a call in: none for a terse persona (the owner knows who is calling). */
export const hello = (terse: boolean): string => (terse ? "" : `${GREETING} `);
export const AGAIN = "Press star to hear this again";

/** What the Mac says when it cannot answer a question (also what the add-on says when the Mac is silent). */
export const ASK_FAILED = "I could not get an answer. You can try again.";

/** Every fixed sentence the call-in flow says: also what is made ahead of time, so it is ready the moment a call connects. */
export const SAYS = {
  pin: "Please enter your PIN, then press hash. Press star to start over.",
  pinAgain: "That PIN is not right. Try again, then press hash.",
  pinFail: "That PIN is not right. Goodbye.",
  noChat: "No chat can take a message right now. Goodbye.",
  wait: "One moment.",
  still: "Still working on it.",
  nothing: "I did not hear anything. Let's try again.",
  cancelled: "Cancelled. Goodbye.",
  bye: "Goodbye.",
  noMac: "I could not reach your Mac. Goodbye.",
  notSure: "I could not reach your Mac, so I am not sure it was sent. Check the app. Goodbye.",
  wrong: "Something went wrong.",
  // Only with a Mac that answers questions (`DirectoryDoc.ask`).
  recordAsk: "Speak your message or question after the beep, and press hash when you are done.",
  askFail: ASK_FAILED,
  followUp: `${AGAIN}, 1 for something else about this chat, or hash to hang up.`,
  limit: "That is as many answers as I can give on one call. Goodbye.",
  noSpeech: "I didn't hear anything. Press 1 to try again, or hash to hang up.",
  cap: "I have to stop there.",
  // A new chat from a call: what the add-on says when the Mac cannot be reached, or fails without a sentence of its own.
  newChatNoMac: "I could not reach your Mac, so no chat was started. Goodbye.",
  newChatNotSure: "I could not reach your Mac, so I am not sure the chat was started. Check the app. Goodbye.",
  newChatFailed: "Your Mac could not start the chat. Goodbye.",
};

type SaysGroup = "pin" | "filler" | "common" | "ask" | "fresh";
/**
 * Where each `SAYS` line goes in the uploaded set; a new `SAYS` key does not compile without an entry. The order of the
 * keys is the order of the lines inside their group (shortest and commonest first), which the cut of a long list relies on.
 */
const SAYS_GROUP = {
  pin: "pin",
  pinAgain: "pin",
  pinFail: "pin",
  wait: "filler",
  still: "filler",
  bye: "common",
  noMac: "common",
  noChat: "common",
  wrong: "common",
  nothing: "common",
  cancelled: "common",
  notSure: "common",
  noSpeech: "common",
  cap: "common",
  recordAsk: "ask",
  askFail: "ask",
  followUp: "ask",
  limit: "ask",
  newChatNoMac: "fresh",
  newChatNotSure: "fresh",
  newChatFailed: "fresh",
} as const satisfies Record<keyof typeof SAYS, SaysGroup>;

const saysIn = (group: SaysGroup): string[] =>
  (Object.keys(SAYS_GROUP) as Array<keyof typeof SAYS>)
    .filter((key) => SAYS_GROUP[key] === group)
    .map((key) => SAYS[key]);

/** Said once a chat is chosen, before the beep. */
export const recordPrompt = (label: string): string =>
  `${label}. Speak your message after the beep, and press hash when you are done.`;
/** The first question once a chat is chosen, with a Mac that answers: say or ask something, or hear its status. */
export const actionPrompt = (label: string): string =>
  `${label}. Press 9 to say a message or ask a question, or 0 to hear where it stands. ${AGAIN}, or hash to hang up.`;
/** Offered first when the Mac names the chat used last: 1 takes it, 2 goes to the menus. */
export const lastChatPrompt = (
  label: string,
  greet: boolean,
  terse = false,
  why: "used" | "waiting" = "used",
): string =>
  `${greet ? hello(terse) : ""}Press 1 for ${label}, ${why === "waiting" ? "it's waiting on you" : "the last one you used"}. Press 2 for another chat. ${AGAIN}, or hash to hang up.`;
/** Said when the recording came back as silence or a stock hallucination; the key is "record again" for the flow. */
export const heardNothingPrompt = (recordAgain: string): string =>
  `I didn't hear anything. Press ${recordAgain} to record again, or hash to cancel.`;
/** Said when the words are too few or too brief to trust; nothing is sent without a key. */
export const unclearPrompt = (text: string, recordAgain: string): string =>
  `I only heard: ${text.replace(/[.!?\s]+$/, "")}. Press ${recordAgain} to record again, 1 to send it anyway, star to hear it again, or hash to cancel.`;
export const sentLine = (label: string): string => `Done. Your message was sent to ${label}. Goodbye.`;

const MENU_END = `${AGAIN}, or hash to hang up.`;

/** The menu of chats outside the favourites (or all of them, with no workspaces). */
export function menuPrompt(directory: DirectoryDoc, greet: boolean): string {
  const menu = directory.items
    .slice(0, MENU_CHOICES)
    .map((item) => `Press ${item.n} for ${item.label}.`)
    .join(" ");
  return `${greet ? hello(directory.terse === true) : ""}Which chat? ${menu} ${MENU_END}`;
}

/** The first thing said after the PIN when favourites are set: one key picks the workspace. */
export function workspaceMenuPrompt(directory: DirectoryDoc, greet: boolean): string {
  const menu = (directory.workspaces ?? []).map((w) => `Press ${w.n} for ${w.label}.`).join(" ");
  const other = directory.items.length > 0 ? " Press 0 for other chats." : "";
  return `${greet ? hello(directory.terse === true) : ""}Which workspace? ${menu}${other} ${MENU_END}`;
}

/** The key for "a new chat" in a workspace's chat menu: chats take 1 to 9, so 0 is the one that never clashes. */
export const NEW_CHAT_KEY = "0";

export function chatMenuPrompt(workspace: DirectoryWorkspace): string {
  const menu = workspace.chats.map((chat) => `Press ${chat.n} for ${chat.label}.`).join(" ");
  const fresh = workspace.newChat ? ` Press ${NEW_CHAT_KEY} for a new chat.` : "";
  return `${workspace.label}. Which chat? ${menu}${fresh} ${AGAIN}, or hash to go back.`;
}

export const noneIn = (workspace: DirectoryWorkspace): string =>
  workspace.newChat
    ? `Nothing in ${workspace.label} can take a message right now. Press ${NEW_CHAT_KEY} for a new chat. ${AGAIN}, or hash to go back.`
    : `Nothing in ${workspace.label} can take a message right now.`;

/** Said once a new chat is chosen, before the beep. */
export const newChatPrompt = (label: string): string => `New chat in ${label}. Go ahead: say what you want it to do.`;
export const newChatKeys = "Press 1 to start it, star to hear it again, or hash to cancel.";
export const newChatUnclear = (text: string): string =>
  `I only heard: ${text.replace(/[.!?\s]+$/, "")}. Press 2 to record again, or hash to cancel.`;

/** The opening words of the memo read-back, made ahead and cached on their own. */
export const HEARD_HEAD = "I heard:";

/** The read-back in two parts: what was heard (per call), and the fixed suffix (per chat, made ahead). */
export function readBackParts(text: string, label: string, ask = false): { head: string; tail: string } {
  return {
    head: `${HEARD_HEAD} ${text.replace(/[.!?\s]+$/, "")}.`,
    tail: ask
      ? `Press 1 to send it to ${label} and hang up, 2 to ask it as a question, 3 to record again, star to hear it again, or hash to cancel.`
      : `Press 1 to send it to ${label}, 2 to record again, star to hear it again, or hash to cancel.`,
  };
}

/**
 * The read-back of what was heard: said by the add-on, and made ahead by the Mac in its own voice. With `ask` (a Mac
 * that can answer questions) the keys are 1 send and hang up, 2 ask it as a question, 3 record again.
 */
export function readBackSentence(text: string, label: string, ask = false): string {
  const { head, tail } = readBackParts(text, label, ask);
  return `${head} ${tail}`;
}

/** The fixed words either side of what was heard in a new chat's read-back (made ahead and cached by the Mac). */
export const newChatReadBackParts = (label: string, model: string | undefined): { head: string; tail: string } => ({
  head: `I'll start a new chat in ${label} with ${model ?? "its usual model"}:`,
  tail: "Say yes to start it, or no.",
});

/**
 * The read-back of a new chat: said by the add-on, and made ahead of the call by the Mac (it sends the clip with the
 * transcript). `model` is the model's name, or absent for "its usual model".
 */
export const newChatReadBack = (text: string, label: string, model: string | undefined): string => {
  const { head, tail } = newChatReadBackParts(label, model);
  return `${head} ${text.replace(/[.!?\s]+$/, "")}. ${tail}`;
};

/** The words the menus will say for this list; the first menu carries the greeting only when no PIN prompt came first. */
function menuPrompts(directory: DirectoryDoc, greet: boolean): string[] {
  const out: string[] = [];
  if (directory.workspaces?.length) {
    out.push(workspaceMenuPrompt(directory, greet));
    for (const workspace of directory.workspaces) {
      out.push(workspace.chats.length === 0 ? noneIn(workspace) : chatMenuPrompt(workspace));
    }
    if (directory.items.length > 0) out.push(menuPrompt(directory, false));
  } else if (directory.items.length > 0) {
    out.push(menuPrompt(directory, greet));
  }
  return out;
}

/** Every chat a message can go to, whichever menu names it. */
function allLabels(directory: DirectoryDoc): string[] {
  const labels = [...directory.items.map((item) => item.label)];
  for (const workspace of directory.workspaces ?? []) for (const chat of workspace.chats) labels.push(chat.label);
  return [...new Set(labels)];
}

/**
 * What the add-on says on its own for this chat list, most used first, in tiers (the audio documents hold only so much,
 * so a list that is too long loses its tail, never its menus). Lines that come FROM the Mac (a refusal, a
 * new chat's outcome: `macSays`) are not here: the Mac attaches its own clip to the message that carries them.
 * Also what the Mac records in its own voice and sends along (voice/natural-voice.ts).
 */
export function callInTiers(directory: DirectoryDoc | null, askPin: boolean): string[][] {
  const terse = directory?.terse === true;
  const ask = directory?.ask === true;
  const fresh = (directory?.workspaces ?? []).filter((w) => w.newChat);
  const last = directory?.last ? [lastChatPrompt(directory.last.label, !askPin, terse, directory.last.why)] : [];
  // With a last chat the offer carries the greeting, so the menus behind "another chat" do not.
  const greetMenus = !askPin && last.length === 0;
  const labels = directory ? allLabels(directory) : [];
  const [pinAsk, ...pinRest] = saysIn("pin");
  const pin = askPin ? [`${hello(terse)}${pinAsk}`, pinAsk!, ...pinRest] : [];

  const keypadMenus = directory ? menuPrompts(directory, greetMenus) : [];
  // Said on every call: the PIN, the menus, and the line that opens the chosen chat.
  const opening = [
    ...pin,
    ...last,
    ...keypadMenus,
    ...labels.flatMap((label) =>
      ask ? [actionPrompt(label), sentLine(label)] : [recordPrompt(label), sentLine(label)],
    ),
  ];
  // What any call can hit, shortest and commonest first.
  const common = [
    // The waiting lines: the owner's character when the Mac sends one, else the two fixed lines.
    ...(directory?.fillers ? [...directory.fillers.wait, ...directory.fillers.still] : saysIn("filler")),
    ...saysIn("common"),
    ...(ask ? saysIn("ask") : []),
    ...fresh.flatMap((workspace) => [newChatPrompt(workspace.label)]),
    ...(fresh.length > 0 ? saysIn("fresh") : []),
  ];
  // The keypad's rarer follow-ups.
  const keypad = [...(fresh.length > 0 ? [newChatKeys] : []), heardNothingPrompt(ask ? "3" : "2")];
  return [opening, common, keypad];
}

// ---------------------------------------------------------------------------------------------------------------------
// The Mac's own sentences: sent down in a call without audio of its own. The add-on speaks whatever text arrives, so the
// Mac records each in its own voice and the add-on finds it by its exact words, rather than making it with Piper mid-call.

/** A new chat's sentences; failures never carry a reason from Conductor or the model. */
export const NEW_CHAT_SAYS = {
  failed: "Your Mac could not start the chat.",
  limit: "Too many new chats by phone this hour.",
  gone: "That new chat is no longer waiting. Call again.",
  stale: "That list is out of date. Call again.",
  unavailable: "Your Mac cannot start chats from a call yet.",
  again: "Say yes to start it, or no to cancel.",
  declined: "Okay, I won't start it. Goodbye.",
  started: "Started. It's working on it.",
  bye: "Goodbye.",
};

/** What a recording that did not arrive whole says. */
export const PARTS_SAYS = {
  unsupported: "I could not make that out.",
  missing: "The recording did not arrive whole. Try again.",
};

/** The `refused` reasons of the keypad flows. */
export const REFUSED_SAYS = {
  noAnswering: "Your Mac cannot answer questions yet.",
  tooManyQuestions: "Too many questions by phone this hour.",
  staleList: "That list is out of date. Call again.",
  recordingGone: "That recording is no longer waiting. Record it again.",
  notMadeOut: "I could not make that out.",
  heardNothing: "I did not hear anything.",
  messageGone: "That message is no longer waiting.",
  tooManyMessages: "Too many messages by phone this hour.",
  wentWrong: "Something went wrong on the Mac.",
};

/** Fixed sentences that name the chat: the directory's labels are known, so each is recorded per label. */
export const couldNotFind = (label: string): string => `I could not find ${label} any more.`;
export const chatBusy = (label: string): string => `${label} is busy right now. Send it from the app.`;

/** Every Mac sentence that does not name a chat (as listed: one said by two groups appears twice). */
export const macFixed = (): string[] => [
  ...Object.values(REFUSED_SAYS),
  ...Object.values(PARTS_SAYS),
  ...Object.values(NEW_CHAT_SAYS),
];

/** Every Mac sentence that does not name a chat, then those that name one of these chats: what `prepareMacSays` records. */
export function macSays(labels: readonly string[] = []): string[] {
  const named = [...new Set(labels)].flatMap((label) => [couldNotFind(label), chatBusy(label)]);
  return [...new Set([...macFixed(), ...named])];
}

// ---------------------------------------------------------------------------------------------------------------------
// Call out: what a call Squeak places says, and the keypad's replies.

/** After the greeting, when the dialog asks for the PIN before the question. */
export const CALL_PIN_ASK = "Please enter your PIN, then press hash.";
/** What the call says once a key answered the question. */
export const answeredLine = (letter: string): string => `Sent ${letter}. Goodbye.`;

export const FULL_TEXT_NOTE = "The full text is on your phone.";
/** The end of a voice-first opening: no options, no keys, only an invitation to speak. */
export const VOICE_INVITATION = "Just tell me what to do, or ask me anything about it.";
/** What a call back invites once it has said how the work ended: questions, or the next thing to do. */
export const CALLBACK_INVITATION = "Ask me anything about it, or tell me what to do next.";
export const APPROVE_ELSEWHERE = "Approve it from the Mac or the phone app.";
export const OPEN_TO_ANSWER = "Open Squeak to answer.";
export const FOLLOW_UP_OFFER = "Press 9 to send a message or ask a question about it, or 0 to hear where it stands.";
/** The last words of every keypad script. */
export const callEnd = `${AGAIN}, or hash to hang up.`;

/** What an item that needs the person is said to be doing; `kind` is the attention kind. */
export function attentionPhrase(kind: string): string {
  switch (kind) {
    case "blocked_approval":
      return "is waiting for your approval";
    case "blocked_question":
      return "needs an answer";
    default:
      return "has a question for you";
  }
}

/** The opening of a call about a chat that needs the person (no greeting when the person is the owner). */
export const callGreeting = (label: string, phrase: string, terse: boolean): string =>
  terse ? `${label} ${phrase}.` : `${GREETING} ${label} ${phrase}.`;

/** One lettered option as read out: `n, title`, with ", recommended" when the agent recommends it. */
export const optionLine = (n: number, title: string, recommended: boolean): string =>
  `${n}, ${title}${recommended ? ", recommended" : ""}.`;
export const optionsLine = (spoken: readonly string[]): string => `Options. ${spoken.join(" ")}`;

/** How a call back says the work ended, by the session's state. */
export const endedPhrase = (state: string): string =>
  state === "error" ? "stopped on an error" : state === "finished" ? "is done" : "has stopped";
export const callbackGreeting = (label: string, ended: string, terse: boolean): string =>
  terse ? `${label} ${ended}.` : `${GREETING} ${label} ${ended}, as you asked.`;
export const CALLBACK_KEYPAD = `${FOLLOW_UP_OFFER} ${callEnd}`;
export const CALLBACK_REPLY = `Open Squeak to reply. ${callEnd}`;

/** The made-up question a test call asks (`squeakd voice-test`, and the Test call button in the apps). */
export const TEST_CALL = {
  greeting: `${GREETING} This is a test call.`,
  question: `Pick a colour. Press 1 for blue, or press 2 for green. ${callEnd}`,
};

/** What the settings' voice preview says when the owner presses play. */
export const VOICE_PREVIEW = `${GREETING} Your agent needs an answer. Which way should we go?`;

/** The two waiting-line sets the personas ship with (a custom persona's are written by a model and kept on disk). */
export const BUILT_IN_FILLERS = {
  terse: {
    wait: [
      "One sec.",
      "Checking.",
      "On it.",
      "One moment.",
      "Looking.",
      "Hang on.",
      "Give me a sec.",
      "Working on it.",
    ],
    still: [
      "Still on it.",
      "Still working.",
      "Almost there.",
      "Still checking.",
      "Bear with me.",
      "Nearly done.",
      "Still going.",
      "Just a bit more.",
    ],
  },
  friendly: {
    wait: [
      "One moment, please.",
      "Let me check that for you.",
      "Just a second.",
      "Sure, one moment.",
      "Let me have a look.",
      "Give me just a moment.",
      "Okay, checking now.",
      "Hang on, I'm on it.",
    ],
    still: [
      "Still working on it, thanks for waiting.",
      "Thanks for your patience, nearly there.",
      "Still on it, just a little longer.",
      "Bear with me, I'm still checking.",
      "Almost there, thanks for waiting.",
      "Still looking, won't be long.",
      "Thanks for holding, still working.",
      "Just a bit longer, I promise.",
    ],
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// Status readouts and answers: put together from what a chat is doing right now, so never made ahead.

/** The Mac's spoken failure when a question about a chat cannot be answered. */
export const BRIEF_ASK_FAILED = "I could not get an answer.";

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
export const NOTHING_CHANGED = "Nothing has changed on disk.";
export function readoutChanges(touched: number, insertions: number, deletions: number, unpushed: boolean): string {
  const parts = [`${plural(touched, "file")} changed`];
  if (insertions > 0 || deletions > 0) parts.push(`${insertions} lines added and ${deletions} removed`);
  return `${parts.join(", ")}${unpushed ? ", not pushed yet" : ""}.`;
}
export const readoutBackground = (agents: number, shells: number): string => {
  const bits = [];
  if (agents > 0) bits.push(plural(agents, "duckling"));
  if (shells > 0) bits.push(plural(shells, "background command"));
  return `${bits.join(" and ")} still running.`;
};
export const readoutStuck = (label: string, quiet: string): string =>
  `${label} is working, but it looks stuck: nothing has come back for ${quiet}.`;
export function readoutState(state: string, label: string, asks: boolean): string {
  switch (state) {
    case "working":
      return `${label} is working.`;
    case "awaiting_approval":
      return `${label} is waiting for you to approve something.`;
    case "awaiting_input":
      return `${label} is waiting for your answer.`;
    case "finished":
      return asks ? `${label} finished and is asking you something.` : `${label} has finished.`;
    case "error":
      return `${label} stopped on an error.`;
    default:
      return `${label} is idle.`;
  }
}
export const readoutNow = (words: string): string => `Right now: ${words}.`;
export const readoutLast = (words: string): string => `Its last message: ${words}.`;
export const readoutActivity = (age: string): string => `Last activity ${age}.`;

// ---------------------------------------------------------------------------------------------------------------------
// What is made ahead for the call flows at idle: lines any call can say whatever the chat.

/** Every sentence the call flows say whatever the chat: pre-rendered at idle (`NaturalVoice.prewarm`). */
export function fixedPhrases(): string[] {
  return [
    ...new Set([
      GREETING,
      SAYS.bye,
      AGAIN,
      // The dialog's greeting with no question, as the idle prewarm has always made it (trailing space included).
      `${GREETING} `,
      SAYS.pinAgain,
      SAYS.pinFail,
      ...callInTiers(null, true).flat(),
      ...callInTiers(null, false).flat(),
    ]),
  ].filter((text) => text.trim().length > 0);
}

/**
 * How every export above is made ready. The scan test (`prompts-scan.test.ts`) fails for an export with no entry, so a line
 * cannot be written here without deciding how it is prepared, and the routes `upload`/`mac`/`idle` are what the
 * prewarm lists above and in `inbound-flow.ts` are computed from.
 */
export const ROUTES: Record<string, Route> = {
  GREETING: { route: "idle" },
  hello: { route: "upload", tier: 1 },
  AGAIN: { route: "idle" },
  ASK_FAILED: { route: "upload", tier: 2 },
  SAYS: { route: "upload", tier: 2 },
  recordPrompt: { route: "upload", tier: 1 },
  actionPrompt: { route: "upload", tier: 1 },
  lastChatPrompt: { route: "upload", tier: 1 },
  heardNothingPrompt: { route: "upload", tier: 3 },
  unclearPrompt: { route: "live", why: "carries the caller's own words" },
  sentLine: { route: "upload", tier: 1 },
  menuPrompt: { route: "upload", tier: 1 },
  workspaceMenuPrompt: { route: "upload", tier: 1 },
  NEW_CHAT_KEY: { route: "upload", tier: 1 },
  chatMenuPrompt: { route: "upload", tier: 1 },
  noneIn: { route: "upload", tier: 1 },
  newChatPrompt: { route: "upload", tier: 2 },
  newChatKeys: { route: "upload", tier: 3 },
  newChatUnclear: { route: "live", why: "carries the caller's own words" },
  HEARD_HEAD: { route: "readback" },
  readBackParts: { route: "readback" },
  readBackSentence: { route: "readback" },
  newChatReadBackParts: { route: "readback" },
  newChatReadBack: { route: "readback" },
  callInTiers: { route: "upload", tier: 1 },
  NEW_CHAT_SAYS: { route: "mac" },
  PARTS_SAYS: { route: "mac" },
  REFUSED_SAYS: { route: "mac" },
  couldNotFind: { route: "mac" },
  chatBusy: { route: "mac" },
  macFixed: { route: "mac" },
  macSays: { route: "mac" },
  CALL_PIN_ASK: { route: "live", why: "part of a call script, made by the dialog when the call is placed" },
  answeredLine: {
    route: "live",
    why: "the letter pressed is only known on the call; made at ring time with the script",
  },
  FULL_TEXT_NOTE: { route: "live", why: "part of a call script, made when the call is placed with the question" },
  VOICE_INVITATION: { route: "live", why: "part of a call script, made when the call is placed" },
  CALLBACK_INVITATION: { route: "live", why: "part of a call script, made when the call is placed" },
  APPROVE_ELSEWHERE: { route: "live", why: "part of a call script, made when the call is placed" },
  OPEN_TO_ANSWER: { route: "live", why: "part of a call script, made when the call is placed" },
  FOLLOW_UP_OFFER: { route: "live", why: "part of a call script, made when the call is placed" },
  attentionPhrase: { route: "live", why: "names the chat, made when the call is placed" },
  callGreeting: { route: "live", why: "names the chat, made when the call is placed" },
  optionLine: { route: "live", why: "the agent's own option titles" },
  optionsLine: { route: "live", why: "the agent's own option titles" },
  callEnd: { route: "live", why: "part of a call script, made when the call is placed" },
  endedPhrase: { route: "live", why: "names the chat, made when the call is placed" },
  callbackGreeting: { route: "live", why: "names the chat, made when the call is placed" },
  CALLBACK_KEYPAD: { route: "live", why: "part of a call script, made when the call is placed" },
  CALLBACK_REPLY: { route: "live", why: "part of a call script, made when the call is placed" },
  TEST_CALL: { route: "live", why: "made when the owner presses Test call" },
  VOICE_PREVIEW: { route: "live", why: "rendered when the owner presses play in settings" },
  BUILT_IN_FILLERS: { route: "directory" },
  BRIEF_ASK_FAILED: { route: "live", why: "said only on a failed question, the add-on speaks it with its own voice" },
  NOTHING_CHANGED: { route: "live", why: "a readout of a chat's state right now" },
  readoutChanges: { route: "live", why: "a readout of a chat's state right now" },
  readoutBackground: { route: "live", why: "a readout of a chat's state right now" },
  readoutStuck: { route: "live", why: "a readout of a chat's state right now" },
  readoutState: { route: "live", why: "a readout of a chat's state right now" },
  readoutNow: { route: "live", why: "a readout of a chat's state right now" },
  readoutLast: { route: "live", why: "a readout of a chat's state right now" },
  readoutActivity: { route: "live", why: "a readout of a chat's state right now" },
  fixedPhrases: { route: "idle" },
};
