import { describe, expect, it, vi } from "vitest";
import { handleIncoming, inboundPrompts, type InboundDependencies } from "./inbound-flow.js";
import { readBackSentence } from "./prompts.js";
import type { DirectoryDoc, DownMessage } from "./memo-protocol.js";
import type { IncomingCall, PhoneCall } from "./phone.js";

class FakeCall implements PhoneCall {
  open = true;
  readonly peer = "35210";
  readonly closed = new Promise<void>(() => undefined);
  said: string[] = [];
  hungUp = false;
  redactKeys = false;
  records: Array<{ durationMs: number; ended?: "key" | "limit" | "silence" | "no-speech" } | null>;
  constructor(
    private keys: Array<string | null>,
    records: Array<{ durationMs: number; ended?: "key" | "limit" | "silence" | "no-speech" } | null> = [
      { durationMs: 3000 },
    ],
  ) {
    this.records = records;
  }
  async say(text: string): Promise<void> {
    this.said.push(text);
  }
  async key(): Promise<string | null> {
    const next = this.keys.shift();
    return next === undefined ? null : next;
  }
  async beep(): Promise<void> {
    this.said.push("<beep>");
  }
  recordOptions: unknown[] = [];
  async record(options: unknown): Promise<{
    file: string;
    durationMs: number;
    ended: "key" | "limit" | "silence" | "no-speech";
  } | null> {
    this.recordOptions.push(options);
    const next = this.records.shift();
    return next ? { file: "/tmp/memo.wav", durationMs: next.durationMs, ended: next.ended ?? "key" } : null;
  }
  async hangup(): Promise<void> {
    this.hungUp = true;
    this.open = false;
  }
}

const directory: DirectoryDoc = {
  v: 1,
  at: Date.now(),
  version: "v1",
  caller: "35210",
  items: [
    { n: 1, label: "squeak · voice" },
    { n: 2, label: "blume · hub" },
  ],
};

function setup(call: FakeCall, overrides: Partial<InboundDependencies> = {}, peer = "35210") {
  const memos: Array<{ memoId: string; choice: number; dirVersion: string; bytes: number }> = [];
  const sends: string[] = [];
  const state = { rejected: false, answered: false };
  const incoming: IncomingCall = {
    peer,
    uri: `sip:${peer}@pbx`,
    answer: async () => {
      state.answered = true;
      return call;
    },
    reject: async () => {
      state.rejected = true;
    },
  };
  const deps: InboundDependencies = {
    pin: () => "4821",
    directory: async () => directory,
    encode: async () => Buffer.from("opus"),
    uplink: {
      memo: async (memoId, choice, dirVersion, audio): Promise<DownMessage | null> => {
        memos.push({ memoId, choice, dirVersion, bytes: Buffer.isBuffer(audio) ? audio.length : 0 });
        return { v: 1, id: memoId, at: 0, status: "transcript", text: "go with option B", label: "blume · hub" };
      },
      send: async (memoId): Promise<DownMessage | null> => {
        sends.push(memoId);
        return { v: 1, id: "x", at: 0, status: "sent" };
      },
      ask: async () => null,
      status: async () => null,
    },
    ...overrides,
  };
  return { incoming, deps, memos, sends, state };
}

const keys = (text: string): string[] => text.split("");

describe("call-in flow", () => {
  it("asks nothing and takes a message when the pin is turned off (pin() is null, calling in allowed)", async () => {
    const call = new FakeCall(["1", "1"]);
    const t = setup(call, { pin: () => null, allowed: () => true });
    await handleIncoming(t.incoming, t.deps);
    expect(call.said.join(" ")).not.toMatch(/pin/i);
    expect(t.sends).toHaveLength(1);
  });

  it("refuses a call in, unanswered, when no pin was ever set", async () => {
    const call = new FakeCall(["1", "1"]);
    const t = setup(call, { pin: () => null, allowed: () => false });
    await handleIncoming(t.incoming, t.deps);
    expect(t.state).toEqual({ rejected: true, answered: false });
    expect(t.memos).toEqual([]);
  });

  it("refuses a caller that is not the one extension allowed, without answering", async () => {
    const call = new FakeCall([]);
    const t = setup(call, {}, "99999");
    await handleIncoming(t.incoming, t.deps);
    expect(t.state).toEqual({ rejected: true, answered: false });
  });

  it("takes a PIN, a chat, a message, reads it back and sends on 1", async () => {
    const call = new FakeCall([...keys("4821#"), "2", "1"]);
    const t = setup(call);
    await handleIncoming(t.incoming, t.deps);
    expect(t.memos).toEqual([{ memoId: expect.any(String), choice: 2, dirVersion: "v1", bytes: 4 }]);
    // "Send it" names the memo, never text.
    expect(t.sends).toEqual([t.memos[0]!.memoId]);
    expect(call.said.join(" | ")).toContain("Press 1 for squeak · voice. Press 2 for blume · hub.");
    expect(call.said.join(" | ")).toContain("I heard: go with option B. Press 1 to send it to blume · hub");
    expect(call.said.at(-1)).toBe("Done. Your message was sent to blume · hub. Goodbye.");
    expect(call.hungUp).toBe(true);
  });

  it("hangs up after two wrong PINs and never reaches the Mac", async () => {
    const call = new FakeCall([...keys("1111#"), ...keys("2222#")]);
    const t = setup(call);
    await handleIncoming(t.incoming, t.deps);
    expect(call.said.at(-1)).toBe("That PIN is not right. Goodbye.");
    expect(t.memos).toEqual([]);
  });

  it("records again on 2, and sends nothing on hash", async () => {
    const call = new FakeCall([...keys("4821#"), "1", "2", "#"], [{ durationMs: 3000 }, { durationMs: 4000 }]);
    const t = setup(call);
    await handleIncoming(t.incoming, t.deps);
    expect(t.memos).toHaveLength(2);
    expect(t.sends).toEqual([]);
    expect(call.said.at(-1)).toBe("Cancelled. Goodbye.");
  });

  it("says so when the Mac does not answer, and when there is no chat", async () => {
    const quiet = new FakeCall([...keys("4821#"), "1"]);
    const a = setup(quiet, {
      uplink: { memo: async () => null, send: async () => null, ask: async () => null, status: async () => null },
    });
    await handleIncoming(a.incoming, a.deps);
    expect(quiet.said.at(-1)).toBe("I could not reach your Mac. Goodbye.");

    const empty = new FakeCall(keys("4821#"));
    const b = setup(empty, { directory: async () => ({ ...directory, items: [] }) });
    await handleIncoming(b.incoming, b.deps);
    expect(empty.said.at(-1)).toBe("No chat can take a message right now. Goodbye.");
  });

  it("relays the Mac's reason when it refuses the send", async () => {
    const call = new FakeCall([...keys("4821#"), "1", "1"]);
    const t = setup(call);
    t.deps.uplink.send = async () => ({
      v: 1,
      id: "x",
      at: 0,
      status: "refused",
      reason: "blume · hub is busy right now. Send it from the app.",
    });
    await handleIncoming(t.incoming, t.deps);
    expect(call.said.at(-2)).toContain("is busy right now");
    expect(call.said.at(-1)).toBe("Goodbye.");
  });

  it("gives the phone the Mac's clip of a refusal before saying it, and only for the exact words", async () => {
    const call = new FakeCall([...keys("4821#"), "1", "1"]);
    const seeded: string[] = [];
    const t = setup(call, { seed: (clips) => seeded.push(...clips.map((clip) => clip.text)) });
    const reason = "blume · hub is busy right now. Send it from the app.";
    t.deps.uplink.send = async () => ({
      v: 1,
      id: "x",
      at: 0,
      status: "refused",
      reason,
      audio: { text: reason, mulaw: "AAAA" },
    });
    await handleIncoming(t.incoming, t.deps);
    expect(seeded).toEqual([reason]);
    expect(call.said.at(-2)).toBe(reason);

    const other = new FakeCall([...keys("4821#"), "1", "1"]);
    const again: string[] = [];
    const u = setup(other, { seed: (clips) => again.push(...clips.map((clip) => clip.text)) });
    u.deps.uplink.send = async () => ({
      v: 1,
      id: "x",
      at: 0,
      status: "refused",
      reason,
      audio: { text: "something else", mulaw: "AAAA" },
    });
    await handleIncoming(u.incoming, u.deps);
    expect(again).toEqual([]);
  });

  it("walks workspaces, chats and the 0 menu with star, saying only listed texts", async () => {
    const dir: DirectoryDoc = {
      ...directory,
      workspaces: [
        {
          n: 1,
          label: "Blume",
          chats: [
            { n: 1, label: "hub" },
            { n: 2, label: "api" },
          ],
        },
        { n: 2, label: "Empty", chats: [] },
      ],
    } as DirectoryDoc;
    const call = new FakeCall([...keys("4821#"), "*", "2", "1", "*", "2", "1"]);
    const t = setup(call, { directory: async () => dir });
    await handleIncoming(t.incoming, t.deps);
    const ready = new Set(inboundPrompts(dir, true));
    const late = call.said.filter((s) => s !== "<beep>" && !ready.has(s));
    expect(late).toEqual([readBackSentence("go with option B", "blume · hub")]);
    expect(call.said).toContain("Nothing in Empty can take a message right now.");
    expect(call.said).toContain(
      "Blume. Which chat? Press 1 for hub. Press 2 for api. Press star to hear this again, or hash to go back.",
    );
    expect(call.said[0]).toBe(
      "Hello, this is Squeak. Please enter your PIN, then press hash. Press star to start over.",
    );
    expect(call.said.some((s) => s.startsWith("api. Speak your message after the beep"))).toBe(true);
    const other = new FakeCall([...keys("4821#"), "0", "*", "1", "1"]);
    const u = setup(other, { directory: async () => dir });
    await handleIncoming(u.incoming, u.deps);
    const late2 = other.said.filter((s) => s !== "<beep>" && !ready.has(s));
    expect(late2).toEqual([readBackSentence("go with option B", "blume · hub")]);
    expect(other.said.filter((s) => s.startsWith("Which chat?"))).toHaveLength(2);
  });

  it("says Still working on it once when the Mac is slow", async () => {
    vi.useFakeTimers();
    try {
      const call = new FakeCall([...keys("4821#"), "1", "#"]);
      const t = setup(call);
      t.deps.uplink.memo = () =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ v: 1, id: "x", at: 0, status: "transcript", text: "hi", label: "squeak · voice" }),
            15_000,
          ),
        );
      const done = handleIncoming(t.incoming, t.deps);
      await vi.advanceTimersByTimeAsync(20_000);
      await done;
      expect(call.said.filter((s) => s === "Still working on it.")).toHaveLength(1);
      expect(call.said).toContain("One moment.");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("recording ends", () => {
  it("says it has to stop at the cap, then carries on with what was recorded", async () => {
    const call = new FakeCall(["2", "1"], [{ durationMs: 60_000, ended: "limit" }]);
    const t = setup(call, { pin: () => null });
    await handleIncoming(t.incoming, t.deps);
    const stop = call.said.indexOf("I have to stop there.");
    expect(stop).toBeGreaterThan(-1);
    expect(call.said.indexOf("One moment.")).toBeGreaterThan(stop);
    expect(t.memos).toHaveLength(1);
  });
});

describe("the chat used last", () => {
  const withLast: DirectoryDoc = { ...directory, last: { choice: 2, label: "blume · hub" } };

  it("offers it first, with the greeting when there is no PIN, and key 1 goes straight to the message", async () => {
    const call = new FakeCall(["1", "1"]);
    const t = setup(call, { pin: () => null, directory: async () => withLast });
    await handleIncoming(t.incoming, t.deps);
    expect(call.said[0]).toContain("Hello, this is Squeak. Press 1 for blume · hub, the last one you used.");
    expect(call.said.join(" ")).not.toContain("Which chat?");
    expect(t.memos).toEqual([{ memoId: expect.any(String), choice: 2, dirVersion: "v1", bytes: 4 }]);
    expect(t.sends).toHaveLength(1);
  });
});

describe("an unclear recording", () => {
  const heardAs =
    (text: string, count = { n: 0 }) =>
    async (memoId: string): Promise<DownMessage> => {
      count.n++;
      return { v: 1, id: memoId, at: 0, status: "transcript", text, label: "blume · hub" };
    };
  const uplinkFor = (memo: ReturnType<typeof heardAs>, sends: string[]) => ({
    memo,
    send: async (memoId: string): Promise<DownMessage | null> => {
      sends.push(memoId);
      return { v: 1, id: "x", at: 0, status: "sent" } as DownMessage;
    },
    ask: async () => null,
    status: async () => null,
  });

  it("never auto-sends a very short transcript: offers 3 first with a Mac that answers, and sends only on 1", async () => {
    const sends: string[] = [];
    const call = new FakeCall(["1", "1", "1"]);
    const t = setup(call, {
      pin: () => null,
      directory: async () => ({ ...directory, ask: true }),
      uplink: uplinkFor(heardAs("uh"), sends),
    });
    await handleIncoming(t.incoming, t.deps);
    expect(call.said).toContain(
      "I only heard: uh. Press 3 to record again, 1 to send it anyway, star to hear it again, or hash to cancel.",
    );
    expect(call.said.join(" ")).not.toContain("I heard:");
    expect(sends).toHaveLength(1);
  });

  it("says nothing was heard for Whisper's silence strings, and offers to record again", async () => {
    for (const text of ["you", "Thank you.", "."]) {
      const sends: string[] = [];
      const call = new FakeCall(["1", "1", "#"]);
      const t = setup(call, {
        pin: () => null,
        directory: async () => ({ ...directory, ask: true }),
        uplink: uplinkFor(heardAs(text), sends),
      });
      await handleIncoming(t.incoming, t.deps);
      expect(call.said).toContain("I didn't hear anything. Press 3 to record again, or hash to cancel.");
      expect(sends).toHaveLength(0);
    }
  });
});
