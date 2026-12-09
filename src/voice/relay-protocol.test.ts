import crypto from "node:crypto";
import { describe, expect, it } from "vitest";

import { generateChannel } from "../remote/remote-crypto.js";
import type { CallRequest } from "./relay-protocol.js";
import { readPinControl, readRequest, readResult, sealPinControl, sealRequest, sealResult } from "./relay-protocol.js";

const { key } = generateChannel();
const NOW = 1_800_000_000_000;
const request: CallRequest = {
  v: 1,
  id: "abc",
  at: NOW,
  expiresAt: NOW + 60_000,
  answerable: true,
  script: { greeting: "hi", question: "q", options: [{ letter: "A", title: "yes" }] },
};

describe("requests", () => {
  it("round-trips, and the box hides the question", () => {
    const doc = sealRequest(key, request);
    expect(doc.box).not.toContain("yes");
    expect(readRequest(key, "abc", doc, NOW + 1000)).toEqual({ ok: true, request });
  });

  it("rejects another key, a doc filed under another id, and a tampered signature", () => {
    const doc = sealRequest(key, request);
    expect(readRequest(generateChannel().key, "abc", doc, NOW).ok).toBe(false);
    expect(readRequest(key, "other", doc, NOW).ok).toBe(false);
    expect(readRequest(key, "abc", { ...doc, sig: "0".repeat(64) }, NOW).ok).toBe(false);
  });

  it("rejects an expired request and one from the future", () => {
    const doc = sealRequest(key, request);
    expect(readRequest(key, "abc", doc, NOW + 10 * 60_000)).toEqual({ ok: false, reason: "expired" });
    const future = sealRequest(key, { ...request, at: NOW + 60 * 60_000, expiresAt: NOW + 61 * 60_000 });
    expect(readRequest(key, "abc", future, NOW).ok).toBe(false);
  });
});

describe("results", () => {
  const offered = ["A", "B"];

  it("is not accepted without the signature, even if the box opens", () => {
    const doc = sealResult(key, { v: 1, id: "abc", at: NOW, status: "unanswered" });
    const forged = { box: doc.box, sig: crypto.randomBytes(32).toString("hex") };
    expect(readResult(key, "abc", forged, offered)).toBeNull();
  });
});

describe("pinctl", () => {
  const base = { v: 1 as const, id: "c1", at: NOW, expiresAt: NOW + 25_000, kind: "pinctl" as const };

  it("round-trips each action and hides the pin in the box", () => {
    for (const action of [
      { action: "status" as const },
      { action: "disable" as const, current: "4821" },
      { action: "enable" as const, next: "135790" },
      { action: "reset" as const, next: null },
      { action: "reset" as const, next: "135790" },
      { action: "policy" as const, outgoing: "skip" as const, incoming: "ask" as const },
    ]) {
      const doc = sealPinControl(key, { ...base, ...action });
      expect(doc.box).not.toContain("4821");
      expect(readPinControl(key, "c1", doc, NOW + 1000)).toEqual({ ok: true, request: { ...base, ...action } });
    }
  });
});

describe("a voice-first script", () => {
  const voiceRequest = (script: Record<string, unknown>): CallRequest =>
    ({ ...request, script: { ...request.script, ...script } }) as CallRequest;

  it("round-trips voice and keypad", () => {
    const sent = voiceRequest({ voice: true, keypad: "Options. 1, yes.", followUp: { label: "squeak" } });
    expect(readRequest(key, "abc", sealRequest(key, sent), NOW)).toEqual({ ok: true, request: sent });
  });
});
