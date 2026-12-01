import { describe, expect, it } from "vitest";

import { estimateSpeechSeconds, inboundPromptTiers, PROMPT_AUDIO_SECONDS, uploadPrompts } from "./inbound-flow.js";
import { MAX_AUDIO_DOC_BYTES } from "./clips.js";
import { FRIENDLY_FILLERS } from "./fillers.js";
import { MAX_AUDIO_DOCS, type DirectoryDoc } from "./memo-protocol.js";

const chats = (from: number, labels: string[]) => labels.map((label, i) => ({ n: i + 1, label, choice: from + i }));

/** Eight chats in two workspaces, with everything on: the directory the budget was broken for. */
const eight: DirectoryDoc = {
  v: 1,
  at: 0,
  version: "v",
  caller: "100",
  items: [],
  ask: true,
  upParts: true,
  fillers: FRIENDLY_FILLERS,
  workspaces: [
    {
      n: 1,
      label: "squeak",
      newChat: 1,
      chats: chats(1, ["Telegram Cliq content difference", "UI planning", "Fix voice budget", "Release notes draft"]),
    },
    {
      n: 2,
      label: "motion graphics skill",
      newChat: 2,
      chats: chats(5, ["Intro animation", "Caption styles", "Render pipeline", "Color grading"]),
    },
  ],
};

/** The same two workspaces with two chats each: small enough to say everything, keypad follow-ups too. */
const small: DirectoryDoc = {
  ...eight,
  workspaces: eight.workspaces!.map((workspace) => ({ ...workspace, chats: workspace.chats.slice(0, 2) })),
};

describe("the prompts the Mac uploads fit the audio documents", () => {
  it("holds what 8 documents of 330 KB of 8 kHz mu-law can", () => {
    expect(PROMPT_AUDIO_SECONDS).toBe((MAX_AUDIO_DOCS * MAX_AUDIO_DOC_BYTES) / 8000);
    expect(PROMPT_AUDIO_SECONDS).toBeGreaterThan(300);
  });

  it("keeps the PIN, menus and each chat's opening line for 8 chats in 2 workspaces, under the cap", () => {
    const set = uploadPrompts(eight);
    // Without talk mode (cut in 05.21) each chat's opening is the keypad's two lines, so 8 chats no longer fit with every
    // fixed line too: the fixed tail and the keypad's follow-ups may be cut (the add-on then makes them itself).
    const [opening] = inboundPromptTiers(eight, true);
    for (const text of opening!) expect(set, text).toContain(text);
    expect(estimateSpeechSeconds(set, true)).toBeLessThanOrEqual(PROMPT_AUDIO_SECONDS);
  });

  it("keeps the whole set for 4 chats in 2 workspaces, with margin", () => {
    const set = uploadPrompts(small);
    const [opening, common] = inboundPromptTiers(small, true);
    for (const text of [...opening!, ...common!]) expect(set, text).toContain(text);
    expect(estimateSpeechSeconds(set)).toBeLessThan(PROMPT_AUDIO_SECONDS * 0.9);
  });

  it("never lets a menu be the part that is cut, however long the list", () => {
    const wide: DirectoryDoc = {
      ...eight,
      workspaces: Array.from({ length: 9 }, (_, w) => ({
        n: w + 1,
        label: `workspace number ${w + 1} with a long name`,
        newChat: w + 1,
        chats: chats(
          w * 4 + 1,
          Array.from({ length: 4 }, (_, c) => `chat ${c + 1} about something fairly long in ${w}`),
        ),
      })),
    };
    const set = uploadPrompts(wide);
    expect(estimateSpeechSeconds(set, true)).toBeLessThanOrEqual(PROMPT_AUDIO_SECONDS);
    const [opening] = inboundPromptTiers(wide, true);
    const menus = opening!.filter((text) => /Which (workspace|chat)/.test(text));
    expect(menus.length).toBeGreaterThanOrEqual(10);
    for (const menu of menus) expect(set, menu).toContain(menu);
    // Past the menus, what is cut is the per-chat and fixed tail, never the part said on every call.
    expect(set.length).toBeGreaterThan(menus.length);
  });

  it("puts menus, then the chat's opening line, before any fixed line, and the keypad's wording last", () => {
    const list = uploadPrompts(small);
    const menu = list.findIndex((text) => text.includes("Which workspace?"));
    const opening = list.findIndex((text) => text.includes("Press 9 to say a message"));
    const wait = list.indexOf(FRIENDLY_FILLERS.wait[0]!);
    const keypad = list.findIndex((text) => text.startsWith("I didn't hear anything. Press 3 to record again"));
    expect(menu).toBeGreaterThanOrEqual(0);
    expect(menu).toBeLessThan(opening);
    expect(opening).toBeLessThan(wait);
    expect(wait).toBeLessThan(keypad);
  });
});
