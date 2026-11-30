import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { MAX_PIN_TRIES } from "./dialog.js";
import { PIN_FORMAT as RELAY_PIN_FORMAT } from "./relay-protocol.js";
import * as constants from "./voice-constants.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (file: string): string => fs.readFileSync(path.join(here, file), "utf8");

describe("voice constants", () => {
  it("keeps the values people hear and the line carries", () => {
    expect(constants.PIN_TRIES).toBe(2);
    expect(constants.PIN_MIN_LENGTH).toBe(4);
    expect(constants.PIN_MAX_LENGTH).toBe(12);
    expect(constants.CALL_HOLD_MAX_MS).toBe(11 * 60_000);
    expect(constants.MEMO_HOLD_MAX_MS).toBe(10 * 60_000);
    expect(constants.CALL_HOLD_POLL_MS).toBe(10_000);
    expect(constants.LINE_RATE).toBe(8000);
    expect(constants.STT_RATE).toBe(16000);
    expect(constants.NATURAL_SOURCE_RATE).toBe(24000);
  });

  it("keeps the call and memo hold maxima as two separate values", () => {
    expect(constants.CALL_HOLD_MAX_MS).not.toBe(constants.MEMO_HOLD_MAX_MS);
  });

  it("builds the same PIN format as the old literal", () => {
    expect(constants.PIN_FORMAT.source).toBe(/^\d{4,12}$/.source);
    expect(RELAY_PIN_FORMAT).toBe(constants.PIN_FORMAT);
    expect(constants.PIN_FORMAT.test("123")).toBe(false);
    expect(constants.PIN_FORMAT.test("1234")).toBe(true);
    expect(constants.PIN_FORMAT.test("123456789012")).toBe(true);
    expect(constants.PIN_FORMAT.test("1234567890123")).toBe(false);
  });

  it("is the one source of the PIN tries for the dialog and the inbound flow", () => {
    expect(MAX_PIN_TRIES).toBe(constants.PIN_TRIES);
    expect(source("inbound-flow.ts")).toMatch(/import \{[^}]*\bPIN_TRIES\b[^}]*\} from "\.\/voice-constants\.js"/);
    expect(source("inbound-flow.ts")).not.toMatch(/const PIN_TRIES\b/);
  });

  it("leaves no bare copy of a replaced literal in the files that now use the constants", () => {
    const bare: Record<string, RegExp[]> = {
      "dialog.ts": [/MAX_PIN_TRIES = 2\b/, /PIN_LENGTH = 12\b/],
      "inbound-flow.ts": [/PIN_TRIES = 2\b/, /\/ 8000\b/],
      "talk-flow.ts": [/HOLD_MAX_MS = 11 \*/, /HOLD_POLL_MS = 10_000/],
      "memo-inbox.ts": [/HOLD_MAX_MS = 10 \*/],
      "config.ts": [/\\d\{4,12\}/],
      "relay-protocol.ts": [/\\d\{4,12\}/],
      "up-stream.ts": [/= 8000\b/],
      "tts.ts": [/= 8000\b/],
      "clips.ts": [/= 8000\b/],
      "sip-phone.ts": [/= 8000\b/],
      "natural-cache.ts": [/LINE_RATE = 8_000/],
      "natural-voice.ts": [/RATE = 24_000/],
      "transcribe.ts": [/\b16000\b/, /\b32000\b/],
    };
    for (const [file, patterns] of Object.entries(bare)) {
      for (const pattern of patterns) expect(source(file), `${file} ${pattern}`).not.toMatch(pattern);
    }
  });

  it("imports nothing, so the gateway bundle cannot reach fleet or Cliq through it", () => {
    expect(source("voice-constants.ts")).not.toMatch(/^\s*(import|export\s.*\sfrom)\b/m);
  });
});
