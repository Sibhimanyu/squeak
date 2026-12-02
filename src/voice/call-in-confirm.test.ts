import { describe, expect, it } from "vitest";

import { confirmStep } from "./call-in-confirm.js";

describe("confirmStep", () => {
  const table: Array<[string, string, number, unknown]> = [
    ["a plain yes", "yes", 0, { step: "yes" }],
    ["a polite yes", "yeah go ahead", 0, { step: "yes" }],
    ["a plain no", "no", 0, { step: "declined" }],
    ["cancel", "cancel that", 1, { step: "declined" }],
    ["neither word, first time", "hmm", 0, { step: "again", tries: 1 }],
    ["neither word, second time", "hmm", 1, { step: "declined" }],
    ["both words", "yes no", 0, { step: "again", tries: 1 }],
    ["both words, second time", "yes no", 1, { step: "declined" }],
    ["nothing heard", "", 0, { step: "again", tries: 1 }],
    ["a yes buried in a long answer", "yes I think so but let me explain it all", 0, { step: "again", tries: 1 }],
    ["eight words is still an answer", "yes yes yes yes yes yes yes yes", 0, { step: "yes" }],
    ["nine words is not", "yes yes yes yes yes yes yes yes yes", 0, { step: "again", tries: 1 }],
  ];
  for (const [name, heard, tries, expected] of table) {
    it(name, () => expect(confirmStep(heard, tries)).toEqual(expected));
  }
});
