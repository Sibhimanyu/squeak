import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { readPendingQuestion } from "./question.js";
import { closingQuestion, decisionQuestion, parseChoices } from "./choices.js";

/** The shape of a real decision message from a Conductor session, trimmed. */
const DECISION = [
  "```",
  "DEBUG REPORT",
  "A) this line is inside a code block and must be ignored",
  "```",
  "",
  "**D1 — Arm device control on the farm?** (reply with a letter)",
  "",
  "The dashboard can't operate anything until `allow_control` is flipped to true on the add-on.",
  "",
  "Recommendation: A, because you have asked twice for working light control.",
  "",
  "**A) Arm it now (recommended).** Completeness: 10/10. I set `allow_control: true`, restart the add-on.",
  "",
  "**B) Arm it, but only after you are physically near the hardware.** Completeness: 8/10. Same change, later.",
  "",
  "**C) Leave it off.** Completeness: 3/10. The dashboard now says plainly that control is switched off.",
  "",
  "Net: the code is ready and the failure mode is now honest.",
].join("\n");

describe("parseChoices", () => {
  it("reads the question, the options and the recommendation from a real decision message", () => {
    expect(parseChoices(DECISION)).toEqual({
      question: "D1 — Arm device control on the farm?",
      options: [
        { letter: "A", title: "Arm it now" },
        { letter: "B", title: "Arm it, but only after you are physically near the hardware" },
        { letter: "C", title: "Leave it off" },
      ],
      recommended: "A",
    });
  });

  it("accepts list markers and parenthesised letters", () => {
    const parsed = parseChoices("- (A) Keep\n- (B) Drop\n");
    expect(parsed?.options.map((option) => option.letter)).toEqual(["A", "B"]);
  });

  it("ignores ordinary finish messages", () => {
    expect(parseChoices("Done. All tests pass and the branch is pushed.")).toBeNull();
    expect(parseChoices("1. Ran the tests\n2. Fixed the import\n")).toBeNull();
    expect(parseChoices(null)).toBeNull();
  });

  it("needs at least two options, starting at A", () => {
    expect(parseChoices("A) The only option")).toBeNull();
    expect(parseChoices("B) Second\nC) Third")).toBeNull();
  });
});

describe("choices read from prose (the phone only)", () => {
  const prose = { prose: true };

  it("offers the two numbers a closing question points at, sending the agent's own words", () => {
    const text =
      "I fixed the import and the tests pass. The retry is flaky though.\n\nWant to do number one or number two?";
    const result = parseChoices(text, prose);
    expect(result?.options.map((o) => o.reply)).toEqual(["Number one", "Number two"]);
    expect(result?.question).toBe("Want to do number one or number two?");
  });

  it("reads a numbered list closed by a which-question and sends the number", () => {
    const text = "Options:\n1. Rebase\n2. Merge\n\nWhich do you prefer?";
    expect(parseChoices(text, prose)?.options.map((o) => o.reply)).toEqual(["1", "2"]);
  });

  it("does not turn a numbered summary into buttons", () => {
    const text = "Done:\n1. Ran the tests\n2. Fixed the import\n\nWant me to commit this?";
    expect(parseChoices(text, prose)).toBeNull();
  });
});

describe("closingQuestion", () => {
  it("reads the question a message closes on", () => {
    expect(closingQuestion("The PR branch is pushed and CI is green.\n\nWant me to open a PR?")).toBe(
      "Want me to open a PR?",
    );
    expect(closingQuestion("Fixed the import. Should I also update the docs?")).toBe("Should I also update the docs?");
  });

  it("is null for a statement, even a polite one inviting an answer", () => {
    expect(
      closingQuestion(
        "I refactored the parser and added tests for the edge cases.\n\nLet me know if you want changes.",
      ),
    ).toBeNull();
    expect(closingQuestion(null)).toBeNull();
    expect(closingQuestion("")).toBeNull();
  });

  it("ignores a question inside a code block, closed or not", () => {
    expect(closingQuestion("Run this:\n\n```\necho 'ready?'\n```")).toBeNull();
    expect(closingQuestion("Here is the prompt:\n```\nShould I continue?")).toBeNull();
    expect(closingQuestion("```\nShould I continue?\n```\n\nThat is what it prints.")).toBeNull();
  });

  it("reads the question above lettered options", () => {
    expect(
      closingQuestion(
        "**Arm device control on the farm?** (reply with a letter)\n\n**A) Arm it now.**\n**B) Leave it off.**",
      ),
    ).toBe("Arm device control on the farm?");
  });
});

describe("decisionQuestion", () => {
  it("a plain trailing question is not a decision", () => {
    expect(decisionQuestion("Hi! What should we work on next?")).toBeNull();
    expect(decisionQuestion("Done.\n\nWant me to open a PR?")).toBeNull();
    expect(decisionQuestion("All set. Anything else?")).toBeNull();
  });
});

describe("readPendingQuestion", () => {
  it("reads the unanswered question from a transcript", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "question-"));
    const file = path.join(dir, "t.jsonl");
    const entry = {
      type: "assistant",
      message: {
        id: "m-1",
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "toolu_1",
            name: "AskUserQuestion",
            input: { questions: [{ question: "Where?", header: "Where", options: ["A", "B"] }] },
          },
        ],
      },
    };
    fs.writeFileSync(
      file,
      [{ type: "user", message: { content: "set it up" } }, entry].map((e) => JSON.stringify(e)).join("\n") + "\n",
    );
    try {
      expect(readPendingQuestion(file)).toMatchObject({ toolUseId: "toolu_1", questions: [{ header: "Where" }] });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
