import { describe, expect, it } from "vitest";

import { item, QUESTION } from "./fixtures.js";
import { CALLBACK_INVITATION, FULL_TEXT_NOTE } from "./prompts.js";
import { CallDialog, clipQuestion, composeCallbackScript, composeScript, shouldCall } from "./script.js";

describe("shouldCall", () => {
  it("rings only for what waits on you", () => {
    expect(shouldCall(item("blocked_approval"))).toBe(true);
    expect(shouldCall(item("blocked_question"))).toBe(true);
    expect(shouldCall(item("asked_question"))).toBe(true);
    expect(shouldCall(item("finished_unreviewed"))).toBe(false);
    expect(shouldCall(item("stalled"))).toBe(false);
    expect(shouldCall(item("errored"))).toBe(false);
  });
});

describe("composeScript", () => {
  it("reads the question and one key per lettered option", () => {
    const script = composeScript(item(), QUESTION, true);
    expect(script.greeting).toContain("squeak, voice has a question");
    expect(script.question).toContain("Which one?");
    expect(script.question).toContain("Options. 1, Merge now, recommended. 2, Open a PR first.");
    expect(script.question).not.toContain(FULL_TEXT_NOTE);
    expect(script.options.map((o) => o.letter)).toEqual(["A", "B"]);
  });

  it("offers a message (9) and the status (0) only when asked to and keys may answer", () => {
    const script = composeScript(item(), QUESTION, true, true);
    expect(script.question).toContain(
      "Press 9 to send a message or ask a question about it, or 0 to hear where it stands.",
    );
    expect(script.followUp).toEqual({ label: expect.stringContaining("squeak") });
    expect(composeScript(item(), QUESTION, true).followUp).toBeUndefined();
    expect(composeScript(item(), QUESTION, false, true).followUp).toBeUndefined();
    expect(composeScript(item(), QUESTION, false, true).question).not.toContain("Press 9");
  });

  it("offers no keys when a reply cannot go back, and says where to answer", () => {
    const script = composeScript(item(), QUESTION, false);
    expect(script.options).toEqual([]);
    expect(script.question).toContain("Open Squeak to answer.");
    expect(script.question).not.toContain("Press 1");
  });
});

describe("a shorter call", () => {
  it("cuts a long question at a sentence boundary, never mid-word", () => {
    const text = "First point here. Second point goes on for a while with several more words in it. ".repeat(6);
    const { text: out, cut } = clipQuestion(text);
    expect(cut).toBe(true);
    expect(out.split(/\s+/).length).toBeLessThanOrEqual(35);
    expect(out).toMatch(/[.!?]$/);
    expect(text.startsWith(out)).toBe(true);
  });
});

describe("CallDialog", () => {
  const script = composeScript(item(), QUESTION, true);

  it("asks for the PIN first and reveals the options only after it", () => {
    const dialog = new CallDialog(script, "1234");
    const [first] = dialog.start();
    expect(first).toMatchObject({ type: "play" });
    expect((first as { text: string }).text).not.toContain("Press 1");
    // A key before the PIN is just PIN input, never an answer.
    expect(dialog.key("1")).toEqual([]);
    expect(dialog.key("#")).toEqual([{ type: "play", text: "That PIN is not right. Try again, then press hash." }]);
    for (const digit of "1234") dialog.key(digit);
    expect(dialog.key("#")).toEqual([{ type: "play", text: script.question }]);
  });

  it("answers with the letter for the key and hangs up", () => {
    const dialog = new CallDialog(script, "1234");
    dialog.start();
    for (const digit of "1234") dialog.key(digit);
    dialog.key("#");
    expect(dialog.key("2")).toEqual([
      { type: "answer", letter: "B" },
      { type: "hangup", text: "Sent B. Goodbye." },
    ]);
    // Nothing more is taken after an answer.
    expect(dialog.key("1")).toEqual([]);
  });
});

describe("composeCallbackScript", () => {
  const done = item("finished_unreviewed", { state: "finished", title: "Fix the parser" }).session;

  it("says the work is done, how it ended, and invites a question when it can talk", () => {
    const script = composeCallbackScript(done, "I fixed the parser. All 40 tests pass.", true);
    expect(script.greeting).toContain("Fix the parser is done, as you asked.");
    expect(script.question).toBe(`I fixed the parser. All 40 tests pass. ${CALLBACK_INVITATION}`);
    expect(script).toMatchObject({ voice: true, options: [], followUp: { label: expect.any(String) } });
    expect(script.keypad).toContain("Press 9");
  });
});
