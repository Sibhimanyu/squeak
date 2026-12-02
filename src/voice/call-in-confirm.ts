// The yes/no/again state machine for a spoken confirmation (a new chat's "start it?"). Pure: no I/O, no clock, no
// store; the session says what was heard and how many unclear answers came before, and gets the next step back.

/** A yes or no is a few words; anything longer than this is never taken as one. */
export const MAX_CONFIRM_WORDS = 8;
export const YES = /\b(?:yes|yeah|yep|yup|sure|send(?: it)?|do it|go ahead|correct|confirm|okay|ok|please do)\b/i;
export const NO = /\b(?:no|nope|cancel|don'?t|do not|wait|stop|never ?mind|not yet)\b/i;
/** How many unclear answers end the confirmation (the second one declines). */
export const CONFIRM_TRIES = 2;

export type ConfirmStep =
  /** A plain yes: go ahead. */
  | { step: "yes" }
  /** Neither, both, or too long: ask once more; `tries` is the count so far. */
  | { step: "again"; tries: number }
  /** A plain no, or the second unclear answer: drop it. */
  | { step: "declined" };

/** What a heard answer means, given how many unclear answers there were before it. */
export function confirmStep(heard: string, tries: number): ConfirmStep {
  const words = heard.trim().split(/\s+/).filter(Boolean);
  const yes = YES.test(heard);
  const no = NO.test(heard);
  if (words.length > MAX_CONFIRM_WORDS || yes === no) {
    const next = tries + 1;
    return next >= CONFIRM_TRIES ? { step: "declined" } : { step: "again", tries: next };
  }
  return no ? { step: "declined" } : { step: "yes" };
}
