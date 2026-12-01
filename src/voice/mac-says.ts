/**
 * Every fixed sentence the Mac sends down in a call without audio of its own (a refusal, a new chat's
 * outcome). The add-on speaks whatever text arrives, so each one is also in `inboundPrompts`: the Mac records it in
 * its own voice and the add-on finds it by its exact words, rather than making it with Piper mid-call. Keep them here,
 * never as a literal at the point of use, so `mac-says.test.ts` can see that none is left out.
 */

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

/** Every fixed sentence above that does not name a chat. */
export function macFixedSays(): string[] {
  return [...Object.values(REFUSED_SAYS), ...Object.values(PARTS_SAYS), ...Object.values(NEW_CHAT_SAYS)];
}

/** The sentences that name one chat. */
export const macLabelSays = (label: string): string[] => [couldNotFind(label), chatBusy(label)];
