import { describe, expect, it } from "vitest";

import { CallDialog, type CallScript } from "./dialog.js";
import { readDigits, runDialog, type PhoneCall } from "./phone.js";

function fakeCall(keys: Array<string | null>): PhoneCall & { said: string[]; hungUp: boolean } {
  const call = {
    peer: "35210",
    open: true,
    said: [] as string[],
    hungUp: false,
    closed: new Promise<void>(() => undefined),
    async say(text: string) {
      call.said.push(text);
    },
    async key() {
      const next = keys.shift();
      return next === undefined ? null : next;
    },
    async beep() {},
    async record() {
      return null;
    },
    async hangup() {
      call.hungUp = true;
      call.open = false;
    },
  };
  return call;
}

const script: CallScript = {
  greeting: "Squeak. x has a question.",
  question: "Which? Press 1 for A. Press 2 for B.",
  options: [
    { letter: "A", title: "a" },
    { letter: "B", title: "b" },
  ],
};

describe("readDigits", () => {
  it("reads up to hash, lets star start over, and ignores non-digits", async () => {
    expect(await readDigits(fakeCall("12*4821#".split("")), { maxLength: 12, timeoutMs: 1 })).toBe("4821");
    expect(await readDigits(fakeCall(["1", "x", "2", "#"]), { maxLength: 12, timeoutMs: 1 })).toBe("12");
    expect(await readDigits(fakeCall(["1", "2", null]), { maxLength: 12, timeoutMs: 1 })).toBeNull();
  });
});

describe("runDialog", () => {
  it("runs the outbound dialog on a call: PIN, then the key", async () => {
    const call = fakeCall([..."4821#".split(""), "2"]);
    const result = await runDialog(call, new CallDialog(script, "4821"));
    expect(result).toEqual({ status: "answered", letter: "B" });
    expect(call.said[0]).toContain("enter your PIN");
    expect(call.said.at(-1)).toBe("Sent B. Goodbye.");
    expect(call.hungUp).toBe(true);
  });

  it("hangs up when nobody presses anything", async () => {
    const call = fakeCall([null]);
    expect(await runDialog(call, new CallDialog(script, "4821"))).toEqual({ status: "answered", letter: null });
    expect(call.hungUp).toBe(true);
  });
});

describe("runDialog trace", () => {
  it("traces what is said and the key chosen, never a PIN digit", async () => {
    const lines: string[] = [];
    const call = fakeCall([..."4821#".split(""), "2"]);
    const result = await runDialog(call, new CallDialog(script, "4821"), (line) => lines.push(line));
    expect(result).toEqual({ status: "answered", letter: "B" });
    expect(lines).toContain("key: B chosen");
    expect(lines.filter((l) => l.startsWith("said: ")).length).toBeGreaterThan(1);
    expect(lines.some((l) => l.includes("4821"))).toBe(false);
    expect(lines.filter((l) => l.startsWith("key: ")).every((l) => !/\d/.test(l))).toBe(true);
  });
});

describe("runDialog voice first", () => {
  const voice: CallScript = {
    ...script,
    question: "Which? Just tell me.",
    voice: true,
    followUp: { label: "squeak" },
    keypad: "Which? Press 1 for A. Press 2 for B.",
  };

  it("hangs up when the conversation ended the call, without reading the keypad", async () => {
    const call = fakeCall([]);
    const result = await runDialog(call, new CallDialog(voice, null, false), undefined, undefined, async () => "ended");
    expect(result).toEqual({ status: "answered", letter: null });
    expect(call.hungUp).toBe(true);
    expect(call.said).toEqual([`${voice.greeting} ${voice.question}`]);
  });
});
