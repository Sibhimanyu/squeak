// The Mac's own fixed sentences live in prompts.ts; this keeps the two list helpers the Mac-side wiring and tests use.
// It must not hold a sentence: `prompts-scan.test.ts` fails if one is written here.
import { chatBusy, couldNotFind, macFixed } from "./prompts.js";

/** Every fixed sentence the Mac sends down that does not name a chat. */
export function macFixedSays(): string[] {
  return macFixed();
}

/** The sentences that name one chat. */
export const macLabelSays = (label: string): string[] => [couldNotFind(label), chatBusy(label)];
