// Fails when a spoken sentence is written anywhere in src/voice but prompts.ts, when a catalog export has no `ROUTES`
// entry, or when a prewarm list is not computed from the catalog. Add to ALLOWED only with a reason a reviewer accepts.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { inboundPromptTiers, inboundPrompts } from "./inbound-flow.js";
import { macFixedSays, macLabelSays } from "./mac-says.js";
import type { DirectoryDoc } from "./memo-protocol.js";
import { fixedPhrases as naturalFixedPhrases } from "./natural-voice.js";
import * as catalog from "./prompts.js";

const DIR = __dirname;
const sources = fs
  .readdirSync(DIR)
  .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && name !== "prompts.ts")
  .sort();

/** Files whose sentences are read on a screen or in a log, never spoken; each reason is why it cannot reach a caller. */
const NOT_SPOKEN: Record<string, string> = {
  "baresip-line.ts": "failure reasons shown in the app's call log",
  "favorites.ts": "validation messages shown in the Settings sheet",
  "gateway-claim.ts": "pairing messages shown in the Settings sheet",
  "gateway-claim-request.ts": "pairing messages shown in the add-on panel",
  "gateway-panel.ts": "the add-on's HTML panel",
  "gateway-pairing.ts": "pairing messages shown in the Settings sheet",
  "gateway-main.ts": "the add-on's log and panel messages",
  "gateway-link.ts":
    "refusals and pairing messages the Mac app and phone show in Settings (moved from SqueakApp, 05.12)",
  "gateway-update.ts": "update messages shown in the add-on panel",
  "gateway.ts": "refusals shown in the apps' Settings",
  "natural-setup.ts": "install progress shown in the Settings sheet",
  "natural-worker-mlx.ts": "reference clips and model prompts for building a voice, never said to a caller",
  "pairing-window.ts": "pairing messages shown in the Settings sheet",
  "phone-voice.ts": "refusals shown in the Settings sheet",
  "phone.ts": "a failure reason shown in the app's call log",
  "pin-control.ts": "a refusal the Mac app and phone show in Settings (moved from SqueakApp, 05.12)",
  "pin-keeper.ts": "validation messages shown in the Settings sheet",
  "qwen3-designed-voices.ts": "instructions that design a voice, never said to a caller",
  "relay-line.ts": "failure reasons shown in the app's call log",
  "call-summary.ts": "one-line summaries written to the call log",
  "voice-channel.ts": "call log and app notifications",
  "missed-call.ts": "the text of a missed-call card in the apps and Telegram",
  "sip-phone.ts": "failure reasons shown in the app's call log",
  "transcribe.ts": "the vocabulary hint given to speech recognition",
  "voice-engines.ts": "engine descriptions shown in the Settings sheet",
  "voice-host.ts":
    "refusals to a test call or a pin change that the Mac app and phone show (moved from SqueakApp, 05.12)",
  "voice-readiness.ts": "a status line shown in the Settings sheet",
  "voice-test.ts": "console output of `squeakd voice-test`",
  "fixtures.ts": "test fixtures",
  "relay-setup.ts": "setup messages shown in the Settings sheet",
  "relay-protocol.ts": "protocol error text, never spoken",
  "settings.ts": "Settings validation messages",
};

/** A single sentence-like literal: two or more words, then a full stop, question or exclamation mark. */
const SENTENCE = /[A-Za-z'’]+ [A-Za-z'’]+[^\n]*[.?!:]\s*$/;

function literals(file: string): Array<{ text: string; line: number }> {
  const text = fs.readFileSync(path.join(DIR, file), "utf8");
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const out: Array<{ text: string; line: number }> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(sourceFile);
      // Log lines and errors are for people reading a screen, not for a caller.
      if (/^(logger\.\w+|console\.\w+|trace|this\.trace|this\.deps\.trace\??|log)$/.test(callee)) return;
    }
    if (ts.isNewExpression(node) && /^(Error|TypeError|RangeError)$/.test(node.expression.getText(sourceFile))) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      out.push({ text: node.text, line: sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
    } else if (ts.isTemplateExpression(node)) {
      const joined = node.head.text + node.templateSpans.map((span) => `\uE000${span.literal.text}`).join("");
      out.push({ text: joined, line: sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return out.filter(({ text }) => SENTENCE.test(text.replace(/\uE000/g, " ").trim()));
}

/** Sentences that are not speech although they sit in a spoken file: a pattern on the text, with why. */
const ALLOWED: Array<{ file: string; match: RegExp; why: string }> = [
  { file: "chat-brief.ts", match: /^You are Squeak, answering/, why: "the headless model's instructions" },
  {
    file: "chat-brief.ts",
    match: /^(current turn so far|its last message|earlier in this chat, oldest first):$/,
    why: "labels in the context block given to the model",
  },
  {
    file: "chat-brief.ts",
    match: /^(\uE000|CHAT\n|\uE000\n\nHow you sound)/,
    why: "the model's user message and persona wrapper",
  },
  {
    file: "fillers.ts",
    match: /^(You write the short spoken lines|HOW THE ASSISTANT SHOULD SOUND)/,
    why: "the instruction to the model that writes a custom persona's waiting lines",
  },
  {
    file: "call-in-session.ts",
    match: /^The message you phoned in for /,
    why: "a note shown in the apps when a phoned-in message failed, never said on the call",
  },
  {
    file: "natural-voice.ts",
    match:
      /^(That is not a voice (setting|engine|this engine has)|Turn the natural voice|Set up |That is not a Kokoro|Choose |This Mac could not save)/,
    why: "refusals of a voice setting, shown in the Settings sheet",
  },
];

describe("no sentence is written outside the catalog", () => {
  for (const file of sources.filter((name) => !(name in NOT_SPOKEN))) {
    it(`${file} holds no spoken sentence`, () => {
      const loose = literals(file).filter(
        ({ text }) => !ALLOWED.some((entry) => entry.file === file && entry.match.test(text)),
      );
      expect(loose.map(({ text, line }) => `${file}:${line} ${text.replace(/\uE000/g, "${}")}`)).toEqual([]);
    });
  }

  it("lists a reason for every file it skips, and only files that exist", () => {
    for (const [file, why] of Object.entries(NOT_SPOKEN)) {
      expect(sources, file).toContain(file);
      expect(why.length, file).toBeGreaterThan(10);
    }
  });
});

describe("every catalog export says how it is prepared", () => {
  it("has a ROUTES entry for each export, and none for something that is not exported", () => {
    const exported = Object.keys(catalog).filter((name) => name !== "ROUTES");
    expect(Object.keys(catalog.ROUTES).sort()).toEqual(exported.sort());
  });

  it("gives every `live` line a reason", () => {
    for (const [name, route] of Object.entries(catalog.ROUTES)) {
      if (route.route === "live") expect(route.why.length, name).toBeGreaterThan(10);
    }
  });
});

const directory = {
  v: 1,
  at: 0,
  version: "v",
  caller: "100",
  ask: true,
  items: [{ n: 1, label: "other" }],
  workspaces: [
    { n: 1, label: "squeak", newChat: 1, chats: [{ n: 1, label: "UI planning", choice: 1 }] },
    { n: 2, label: "empty", chats: [] },
  ],
} as unknown as DirectoryDoc;

describe("the prewarm lists are computed from the catalog", () => {
  it("uploads the catalog's own tiers", () => {
    for (const askPin of [true, false]) {
      expect(inboundPromptTiers(directory, askPin)).toEqual(catalog.callInTiers(directory, askPin));
      expect(inboundPrompts(directory, askPin)).toEqual([...new Set(catalog.callInTiers(directory, askPin).flat())]);
    }
  });

  it("puts every line of a group that is uploaded into the tiers of a directory that uses it", () => {
    const all = new Set(inboundPrompts(directory, true));
    for (const text of Object.values(catalog.SAYS)) expect(all, text).toContain(text);
  });

  it("records every Mac sentence, and the ones that name each chat", () => {
    expect(macFixedSays()).toEqual(catalog.macFixed());
    expect(macLabelSays("UI planning")).toEqual([catalog.couldNotFind("UI planning"), catalog.chatBusy("UI planning")]);
    for (const group of [catalog.REFUSED_SAYS, catalog.PARTS_SAYS, catalog.NEW_CHAT_SAYS]) {
      for (const text of Object.values(group)) expect(catalog.macSays(["x"]), text).toContain(text);
    }
  });

  it("makes the idle phrases from the catalog", () => {
    expect(naturalFixedPhrases()).toEqual(catalog.fixedPhrases());
  });
});
