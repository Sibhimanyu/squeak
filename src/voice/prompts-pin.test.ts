// Pins every spoken line and the prewarm lists to a committed snapshot taken before 05.22 moved the strings into
// prompts.ts. Never edit it or the fixture to make a move pass: a byte of speech or one prewarm entry changing is a bug.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { CallDialog } from "./dialog.js";
import { FRIENDLY_FILLERS, TERSE_FILLERS } from "./fillers.js";
import { item, QUESTION } from "./fixtures.js";
import { inboundPromptTiers, inboundPrompts, uploadPrompts } from "./inbound-flow.js";
import { macFixedSays, macLabelSays } from "./mac-says.js";
import type { DirectoryDoc } from "./memo-protocol.js";
import { fixedPhrases } from "./natural-voice.js";
import {
  fixedMemoReadBackSpeech,
  fixedNewChatReadBackSpeech,
  memoReadBackSpeech,
  newChatReadBackSpeech,
} from "./read-back-parts.js";
import { composeCallbackScript, composeScript } from "./script.js";
import { TEST_SCRIPT } from "./test-script.js";

/** Names that moved in 05.22 are found wherever they live: the catalog after the move, the old module before it. */
const HOMES = ["./prompts.js", "./inbound-flow.js", "./mac-says.js", "./script.js", "./voice-constants.js"];
async function named<T>(name: string): Promise<T> {
  for (const home of HOMES) {
    const mod = (await import(/* @vite-ignore */ home).catch(() => ({}))) as Record<string, unknown>;
    if (name in mod) return mod[name] as T;
  }
  throw new Error(`${name} is nowhere`);
}
type Fn = (...args: unknown[]) => string;

const chats = (from: number, labels: string[]) => labels.map((label, i) => ({ n: i + 1, label, choice: from + i }));
const base = {
  v: 1,
  at: 0,
  version: "v",
  caller: "100",
  items: [],
  ask: true,
  upParts: true,
  fillers: FRIENDLY_FILLERS,
  workspaces: [
    { n: 1, label: "squeak", newChat: 1, chats: chats(1, ["Telegram Cliq content difference", "UI planning"]) },
    { n: 2, label: "motion graphics skill", newChat: 2, chats: chats(3, ["Intro animation", "Caption styles"]) },
    { n: 3, label: "empty with new", newChat: 3, chats: [] },
    { n: 4, label: "empty without", chats: [] },
  ],
} as unknown as DirectoryDoc;
const wide = {
  ...base,
  workspaces: Array.from({ length: 9 }, (_, w) => ({
    n: w + 1,
    label: `workspace number ${w + 1} with a long name`,
    newChat: w + 1,
    chats: chats(
      w * 4 + 1,
      Array.from({ length: 4 }, (_, c) => `chat ${c + 1} about something fairly long in ${w}`),
    ),
  })),
} as unknown as DirectoryDoc;
const shapes: Record<string, DirectoryDoc | null> = {
  none: null,
  base,
  terse: { ...base, terse: true, fillers: TERSE_FILLERS } as DirectoryDoc,
  noAsk: { ...base, ask: undefined, fillers: undefined } as unknown as DirectoryDoc,
  items: {
    ...base,
    workspaces: undefined,
    items: [
      { n: 1, label: "squeak · voice" },
      { n: 2, label: "blume" },
    ],
  } as unknown as DirectoryDoc,
  lastUsed: { ...base, last: { choice: 1, label: "UI planning" } } as DirectoryDoc,
  lastWaiting: { ...base, last: { choice: 2, label: "Intro animation", why: "waiting" } } as DirectoryDoc,
  mixed: { ...base, items: [{ n: 1, label: "other chat" }] } as unknown as DirectoryDoc,
  wide,
};

async function collect(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [name, doc] of Object.entries(shapes)) {
    out[`tiers:${name}:pin`] = inboundPromptTiers(doc, true);
    out[`tiers:${name}:nopin`] = inboundPromptTiers(doc, false);
    out[`inbound:${name}`] = [inboundPrompts(doc, true), inboundPrompts(doc, false)];
    out[`upload:${name}`] = uploadPrompts(doc);
    out[`upload50:${name}`] = uploadPrompts(doc, 0.5);
  }
  out.macFixed = macFixedSays();
  out.macLabel = macLabelSays("squeak · voice");
  out.fixedPhrases = fixedPhrases();
  out.fillers = { friendly: FRIENDLY_FILLERS, terse: TERSE_FILLERS };
  out.says = await named("SAYS");
  out.askFailed = await named("ASK_FAILED");
  out.readBack = [
    memoReadBackSpeech("hello there.", "UI planning", true),
    memoReadBackSpeech("hello there", "UI planning", false),
    fixedMemoReadBackSpeech(["a", "b"], true),
    fixedMemoReadBackSpeech(["a"], false),
    newChatReadBackSpeech("do the thing", "squeak", "Opus"),
    fixedNewChatReadBackSpeech(["squeak"], undefined),
  ];
  const readBackSentence = await named<Fn>("readBackSentence");
  const newChatReadBack = await named<Fn>("newChatReadBack");
  const unclear = await named<Fn>("unclearPrompt");
  const heard = await named<Fn>("heardNothingPrompt");
  const lastChat = await named<Fn>("lastChatPrompt");
  const newChatPrompt = await named<Fn>("newChatPrompt");
  out.templates = {
    readBack: [readBackSentence("hi!", "X", false), readBackSentence("hi", "X", true)],
    newChat: [newChatReadBack("go.", "ws", undefined), newChatReadBack("go", "ws", "Opus"), newChatPrompt("ws")],
    unclear: [unclear("a b.", "2"), heard("3")],
    last: [lastChat("X", true), lastChat("X", false, true), lastChat("X", true, false, "waiting")],
    newChatKey: await named("NEW_CHAT_KEY"),
  };
  const dialogs = [composeScript(item(), QUESTION, true), composeScript(item(), QUESTION, false)].map((script) => {
    const dialog = new CallDialog(script, "1234", true);
    return { script, prompts: dialog.prompts(), start: dialog.start() };
  });
  const wrong = new CallDialog(composeScript(item(), QUESTION, true), "1234", true);
  wrong.start();
  const wrongSteps = ["9", "#", "9", "#", "9", "#"].map((key) => wrong.key(key));
  const right = new CallDialog(composeScript(item(), QUESTION, true), null, false);
  right.start();
  out.dialogs = { dialogs, wrongSteps, answered: right.key("1") };
  const kinds = ["blocked_approval", "blocked_question", "asked_question"] as const;
  out.scripts = kinds.flatMap((kind) =>
    [true, false].flatMap((canAnswer) =>
      [true, false].flatMap((voice) =>
        [true, false].map((terse) => composeScript(item(kind), QUESTION, canAnswer, true, voice, terse)),
      ),
    ),
  );
  out.scriptsNoOptions = [
    composeScript(item("blocked_approval"), null, true),
    composeScript(item("blocked_approval"), null, false),
    composeScript(item("asked_question"), `A plain note with no options. ${"word ".repeat(40)}`, true, true, true),
  ];
  out.callbacks = (["error", "finished", "idle"] as const).flatMap((state) =>
    [true, false].flatMap((voice) =>
      [true, false].map((terse) =>
        composeCallbackScript(item("finished_unreviewed", { state }).session, QUESTION, voice, terse),
      ),
    ),
  );
  out.constants = {
    testScript: TEST_SCRIPT,
    fullTextNote: await named("FULL_TEXT_NOTE"),
    voiceInvitation: await named("VOICE_INVITATION"),
    callbackInvitation: await named("CALLBACK_INVITATION"),
  };
  return out;
}

const FIXTURE = path.join(__dirname, "prompts-pin.fixture.json");

describe("every spoken line and prewarm list is byte-identical to the pre-catalog snapshot", () => {
  it("matches the committed fixture", async () => {
    const now = JSON.parse(JSON.stringify(await collect())) as Record<string, unknown>;
    if (process.env.PIN_WRITE === "1") fs.writeFileSync(FIXTURE, `${JSON.stringify(now, null, 1)}\n`);
    const pinned = JSON.parse(fs.readFileSync(FIXTURE, "utf8")) as Record<string, unknown>;
    expect(Object.keys(now)).toEqual(Object.keys(pinned));
    for (const key of Object.keys(pinned)) expect(now[key], key).toEqual(pinned[key]);
  });
});
