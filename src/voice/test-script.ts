import type { CallScript } from "./dialog.js";
import { TEST_CALL } from "./prompts.js";

/** The made-up question a test call asks (`squeakd voice-test`, and the Test call button in the apps). */
export const TEST_SCRIPT: CallScript = {
  ...TEST_CALL,
  options: [
    { letter: "A", title: "blue" },
    { letter: "B", title: "green" },
  ],
};
