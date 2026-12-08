import { describe, expect, it, vi } from "vitest";

import { withHost } from "../fleet/host-fixtures.js";
import type { FleetSnapshot } from "../fleet/fleet-monitor.js";
import type { AssistantAnswer } from "../fleet/assistant.js";
import type { AttentionItem, FleetSession } from "../fleet/types.js";
import { textStamp as turnStamp } from "../channels/chat-route.js";
import { CliqChannel, type CliqInbound } from "./channel.js";
import type { NotifyFilter } from "../fleet/notify-settings.js";
import type { CliqButton } from "./client.js";
import type { CliqInboxRecord } from "./inbox.js";

const now = Date.parse("2026-09-20T12:00:00.000Z");
const OWNER = "60073992757";
const TURN = "Which one?\n\nA) Keep it\nB) Drop it\n\nRecommendation: A";

function session(overrides: Partial<FleetSession> = {}): FleetSession {
  return withHost({
    key: "conductor:abc",
    source: "conductor",
    agent: "claude",
    origin: "conductor",
    sourceId: "abc",
    agentSessionId: "abc",
    hostSessionId: "abc",
    cwd: null,
    repoName: "squeak",
    branch: "main",
    title: "Fix the parser",
    state: "idle",
    detail: "Done. Which one?",
    lastActivityAt: "2026-09-20T11:58:00.000Z",
    transcriptPath: null,
    pid: null,
    alive: true,
    stateSource: "host",
    contextPercent: null,
    retired: false,
    baseRef: null,
    costUsd: null,
    git: null,
    ...overrides,
  });
}

function finished(overrides: Partial<FleetSession> = {}): AttentionItem {
  return { session: session(overrides), kind: "finished_unreviewed", score: 500, since: "2026-09-20T11:58:00.000Z" };
}

function record(overrides: Partial<CliqInboxRecord> = {}): CliqInboxRecord {
  return {
    id: "r1",
    kind: "message",
    arg: "",
    msgid: null,
    body: "",
    userId: OWNER,
    sentAt: now - 1_000,
    ...overrides,
  };
}

function setup(
  options: {
    turn?: string | null;
    inbound?: boolean;
    ask?: (question: string) => Promise<AssistantAnswer>;
    notify?: NotifyFilter;
    onOwnerRecord?: () => void;
    onRoom?: (record: CliqInboxRecord) => void;
    onRoomCard?: (record: CliqInboxRecord) => void;
    onRoomReply?: (record: CliqInboxRecord) => Promise<boolean>;
    onResult?: (record: CliqInboxRecord) => void;
    onLink?: (record: CliqInboxRecord) => Promise<boolean>;
    roomMoments?: { decide(handle: number, approve: boolean): Promise<string> };
  } = {},
) {
  let push: ((items: AttentionItem[]) => void) | null = null;
  let quota: (() => void) | null = null;
  const cards = new Map<string, { target: string; label: string; turn: string }>();
  const pending = new Map<string, string>();
  let postCount = 0;
  const webhook = {
    post: vi.fn<(text: string, options?: { buttons?: CliqButton[] }) => Promise<string | null>>(
      async () => `m${++postCount}`,
    ),
  };
  const monitor = {
    onPush: vi.fn((listener: (items: AttentionItem[]) => void) => {
      push = listener;
      return () => (push = null);
    }),
    onQuotaAlert: vi.fn((listener: () => void) => {
      quota = listener;
      return () => undefined;
    }),
    refresh: vi.fn(
      async () =>
        ({
          generatedAt: new Date(now).toISOString(),
          sessions: [],
          active: [],
          attention: [],
        }) as unknown as FleetSnapshot,
    ),
  };
  const cardStore = {
    setCliqCard: vi.fn((id: string, card: { target: string; label: string; turn: string }) => cards.set(id, card)),
    getCliqCard: vi.fn((id: string) => cards.get(id) ?? null),
    setCliqPending: vi.fn((id: string, text: string) => pending.set(id, text)),
    takeCliqPending: vi.fn((id: string) => {
      const text = pending.get(id) ?? null;
      pending.delete(id);
      return text;
    }),
  };
  const store = { setMute: vi.fn(), clearMute: vi.fn() };
  const records: CliqInboxRecord[] = [];
  const inbox = {
    list: vi.fn(async () => records.splice(0)),
    delete: vi.fn(async () => undefined),
  };
  let turn = options.turn === undefined ? TURN : options.turn;
  const replier = {
    lastTurnText: vi.fn(() => turn),
    send: vi.fn(async () => ({ status: "started" as const, via: "conductor" as const })),
  };
  const inbound: CliqInbound = {
    inbox,
    replier,
    ownerId: OWNER,
    ownerEmail: "owner@example.com",
    ...(options.onOwnerRecord ? { onOwnerRecord: options.onOwnerRecord } : {}),
    ...(options.onRoom ? { onRoom: options.onRoom } : {}),
    ...(options.onRoomCard ? { onRoomCard: options.onRoomCard } : {}),
    ...(options.onRoomReply ? { onRoomReply: options.onRoomReply } : {}),
    ...(options.onResult ? { onResult: options.onResult } : {}),
    ...(options.onLink ? { onLink: options.onLink } : {}),
    hookStatus: () => "**Hooks: installed**",
    ask: options.ask ?? null,
    sessions: () => [session()],
  };
  const channel = new CliqChannel({
    webhook,
    monitor,
    store,
    cards: cardStore,
    inbound: options.inbound === false ? null : inbound,
    notify: options.notify ?? null,
    roomMoments: options.roomMoments ?? null,
    now: () => now,
  });
  channel.listen();
  return {
    channel,
    webhook,
    store,
    inbox,
    replier,
    records,
    cards,
    monitor,
    quota: async () => {
      quota?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    setTurn: (next: string | null) => (turn = next),
    push: async (items: AttentionItem[]) => {
      push?.(items);
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

function lastPost(webhook: { post: ReturnType<typeof vi.fn> }): string {
  return String(webhook.post.mock.calls.at(-1)?.[0] ?? "");
}

describe("CliqChannel owner records", () => {
  it("tells the setup page about a record from the owner, and not about anyone else's", async () => {
    const seen = vi.fn();
    const t = setup({ onOwnerRecord: seen });
    t.records.push(record({ kind: "button", arg: "pick:B", msgid: "m1", userId: "someone-else" }));
    await t.channel.pollOnce();
    expect(seen).not.toHaveBeenCalled();
    t.records.push(record({ kind: "button", arg: "pick:B", msgid: "m1" }));
    await t.channel.pollOnce();
    expect(seen).toHaveBeenCalledOnce();
  });
});

describe("CliqChannel linking records", () => {
  it("offers a message or a button from anyone to the link handler first, and stops there when it was about linking", async () => {
    const onLink = vi.fn(async (r: CliqInboxRecord) => r.body === "connect" || r.arg.startsWith("link:"));
    const owner = vi.fn();
    const t = setup({ onLink, onOwnerRecord: owner });
    t.records.push(record({ kind: "message", body: "connect", userId: "someone-else" }));
    t.records.push(record({ id: "r2", kind: "button", arg: "link:yes:abc", userId: "someone-else" }));
    await t.channel.pollOnce();
    expect(onLink).toHaveBeenCalledTimes(2);
    // Heard from a stranger, and neither a card command nor an owner record.
    expect(owner).not.toHaveBeenCalled();
    expect(t.webhook.post).not.toHaveBeenCalled();
  });

  it("falls through to the owner rules when the handler says it was not about linking", async () => {
    const owner = vi.fn();
    const t = setup({ onLink: async () => false, onOwnerRecord: owner });
    t.records.push(record({ kind: "message", body: "radar", userId: "someone-else" }));
    t.records.push(record({ id: "r2", kind: "message", body: "radar" }));
    await t.channel.pollOnce();
    // The stranger is dropped as before; the owner is answered.
    expect(owner).toHaveBeenCalledOnce();
  });

  it("without a link handler a stranger's message is dropped exactly as before", async () => {
    const t = setup();
    t.records.push(record({ kind: "message", body: "connect", userId: "someone-else" }));
    await t.channel.pollOnce();
    expect(t.webhook.post).not.toHaveBeenCalled();
  });
});

describe("CliqChannel Room-card taps", () => {
  it("hands a tap on a Room card's button to the card seam whoever tapped, with no ten-minute limit and no owner check", async () => {
    const onRoomCard = vi.fn();
    const owner = vi.fn();
    const t = setup({ onRoomCard, onOwnerRecord: owner });
    t.records.push(
      record({
        kind: "button",
        arg: "rc:s:g:t1:2",
        userId: "a-member",
        msgid: "5_5",
        sentAt: now - 3 * 24 * 3_600_000,
      }),
    );
    await t.channel.pollOnce();
    expect(onRoomCard).toHaveBeenCalledOnce();
    expect(owner).not.toHaveBeenCalled();
    expect(t.webhook.post).not.toHaveBeenCalled();
  });

  it("a push card's own button still needs the owner and the ten minutes", async () => {
    const onRoomCard = vi.fn();
    const t = setup({ onRoomCard });
    t.records.push(record({ kind: "button", arg: "pick:A", userId: "a-member", msgid: "5_5" }));
    await t.channel.pollOnce();
    expect(onRoomCard).not.toHaveBeenCalled();
  });
});

describe("CliqChannel Room-card reply forms", () => {
  it("hands a reply form's text on a Room card to the card seam, whoever sent it, and sends nothing to a chat", async () => {
    const onRoomReply = vi.fn(async () => true);
    const t = setup({ onRoomReply });
    t.records.push(
      record({ kind: "reply", body: "use dev", userId: "a-member", msgid: "7_7", sentAt: now - 3 * 24 * 3_600_000 }),
    );
    await t.channel.pollOnce();
    expect(onRoomReply).toHaveBeenCalledOnce();
    expect(t.replier.send).not.toHaveBeenCalled();
    expect(t.webhook.post).not.toHaveBeenCalled();
  });

  it("a reply to one of its own push cards never goes to the Room seam", async () => {
    const onRoomReply = vi.fn(async () => true);
    const t = setup({ onRoomReply });
    await t.push([finished()]);
    t.records.push(record({ id: "r1", kind: "reply", body: "Keep it", msgid: "m1" }));
    await t.channel.pollOnce();
    expect(onRoomReply).not.toHaveBeenCalled();
    expect(t.replier.send).toHaveBeenCalledOnce();
  });

  it("a reply the Room seam says is no Room card falls through to the old answer", async () => {
    const t = setup({ onRoomReply: async () => false });
    t.records.push(record({ body: "keep it", msgid: "not-a-card" }));
    await t.channel.pollOnce();
    expect(lastPost(t.webhook)).toContain("not one I can answer through");
  });
});

describe("CliqChannel Room mirror records", () => {
  it("hands a room record to the mirror whoever sent it (the mirror decides who may speak), and does not run it as a command", async () => {
    const onRoom = vi.fn();
    const owner = vi.fn();
    const t = setup({ onRoom, onOwnerRecord: owner });
    t.records.push(record({ kind: "room", body: "radar", userId: "someone-else" }));
    await t.channel.pollOnce();
    expect(onRoom).toHaveBeenCalledOnce();
    expect(owner).not.toHaveBeenCalled();
    expect(t.webhook.post).not.toHaveBeenCalled();
    expect(t.inbox.delete).toHaveBeenCalledWith("r1");
  });

  it("drops a room record when no mirror is wired, and passes a result to its waiter", async () => {
    const quiet = setup();
    quiet.records.push(record({ kind: "room", body: "hello" }));
    await quiet.channel.pollOnce();
    expect(quiet.webhook.post).not.toHaveBeenCalled();

    const onResult = vi.fn();
    const t = setup({ onResult });
    t.records.push(record({ kind: "result", body: "{}", cmdId: "c1", userId: "" }));
    await t.channel.pollOnce();
    expect(onResult).toHaveBeenCalledOnce();
  });
});

describe("CliqChannel cards", () => {
  it("puts letters, Reply and Full message on a finished card and remembers its turn", async () => {
    const t = setup();
    await t.push([finished()]);

    const [text, options] = t.webhook.post.mock.calls[0]!;
    expect(text).toContain("squeak · main");
    expect(options!.buttons!.map((b) => b.key)).toEqual(["pick:A", "pick:B", "reply", "full"]);
    expect(options!.buttons![0]!.label).toBe("A ★");
    expect(t.cards.get("m1")).toEqual({ target: "abc", label: "squeak · main", turn: turnStamp(TURN) });
  });

  it("sends no buttons when one-way, or when the turn cannot be read", async () => {
    const oneWay = setup({ inbound: false });
    await oneWay.push([finished()]);
    expect(oneWay.webhook.post.mock.calls[0]![1]).toEqual({ buttons: [] });

    const unknown = setup({ turn: null });
    await unknown.push([finished()]);
    expect(unknown.webhook.post.mock.calls[0]![1]).toEqual({ buttons: [] });
    expect(unknown.cards.size).toBe(0);
  });

  it("gives a blocked Conductor chat no buttons: Conductor's own process holds it", async () => {
    const t = setup();
    await t.push([{ ...finished({ state: "awaiting_approval" }), kind: "blocked_approval" }]);
    expect(t.webhook.post.mock.calls[0]![1]).toEqual({ buttons: [] });
  });
});

describe("CliqChannel inbox", () => {
  it("sends the tapped letter to the card's chat", async () => {
    const t = setup();
    await t.push([finished()]);
    t.records.push(record({ kind: "button", arg: "pick:B", msgid: "m1" }));
    await t.channel.pollOnce();

    expect(t.replier.send).toHaveBeenCalledWith("abc", "B", expect.any(Function));
    expect(lastPost(t.webhook)).toContain("Sent **B** to **squeak · main** in Conductor");
  });

  it("sends a reply form's text and a swipe-reply's text", async () => {
    const t = setup();
    await t.push([finished()]);
    t.records.push(record({ id: "r1", kind: "reply", body: "Keep it, and add a test", msgid: "m1" }));
    t.records.push(record({ id: "r2", kind: "message", body: "also rename it", msgid: "m1" }));
    await t.channel.pollOnce();

    expect(t.replier.send.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
      "Keep it, and add a test",
      "also rename it",
    ]);
  });

  it("refuses a tap on a card whose chat has moved on to a new turn", async () => {
    const t = setup();
    await t.push([finished()]);
    t.setTurn("A different question now.\n\nA) Yes\nB) No");
    t.records.push(record({ kind: "button", arg: "pick:A", msgid: "m1" }));
    await t.channel.pollOnce();

    expect(t.replier.send).not.toHaveBeenCalled();
    expect(lastPost(t.webhook)).toContain("has moved on since that card");
  });

  it("ignores a record written for anyone but the owner", async () => {
    const t = setup();
    await t.push([finished()]);
    t.records.push(record({ kind: "button", arg: "pick:A", msgid: "m1", userId: "someone-else" }));
    await t.channel.pollOnce();

    expect(t.replier.send).not.toHaveBeenCalled();
  });

  it("does not act on a record older than ten minutes, or with no time at all", async () => {
    const t = setup();
    await t.push([finished()]);
    t.records.push(record({ id: "old", kind: "button", arg: "pick:A", msgid: "m1", sentAt: now - 11 * 60_000 }));
    t.records.push(record({ id: "none", kind: "button", arg: "pick:A", msgid: "m1", sentAt: null }));
    // The Room's 7-day catch-up never reaches a tap or a card reply: two hours old is still refused.
    t.records.push(record({ id: "2h", kind: "button", arg: "pick:A", msgid: "m1", sentAt: now - 2 * 60 * 60_000 }));
    t.records.push(record({ id: "reply", kind: "reply", body: "yes", msgid: "m1", sentAt: now - 2 * 60 * 60_000 }));
    await t.channel.pollOnce();

    expect(t.replier.send).not.toHaveBeenCalled();
    expect(lastPost(t.webhook)).toContain("did not act on it");
  });

  it("deletes a record before acting on it, and skips one it could not delete", async () => {
    const t = setup();
    await t.push([finished()]);
    t.inbox.delete.mockRejectedValueOnce(new Error("Cliq returned 500"));
    t.records.push(record({ id: "r1", kind: "button", arg: "pick:A", msgid: "m1" }));
    await t.channel.pollOnce();
    expect(t.replier.send).not.toHaveBeenCalled();

    t.records.push(record({ id: "r1", kind: "button", arg: "pick:A", msgid: "m1" }));
    await t.channel.pollOnce();
    expect(t.inbox.delete).toHaveBeenLastCalledWith("r1");
    expect(t.replier.send).toHaveBeenCalledOnce();
  });

  it("says why when the replier refuses", async () => {
    const t = setup();
    await t.push([finished()]);
    t.replier.send.mockResolvedValueOnce({ status: "refused", reason: "That chat is working." } as never);
    t.records.push(record({ kind: "reply", body: "go", msgid: "m1" }));
    await t.channel.pollOnce();

    expect(lastPost(t.webhook)).toBe("That chat is working.");
  });

  it("answers loose text with commands, never by guessing a chat", async () => {
    const t = setup();
    t.records.push(record({ id: "a", body: "radar" }));
    t.records.push(record({ id: "b", body: "/snooze" }));
    t.records.push(record({ id: "c", body: "unmute" }));
    t.records.push(record({ id: "u", body: "usage" }));
    t.records.push(record({ id: "d", body: "please keep it" }));
    await t.channel.pollOnce();

    expect(t.monitor.refresh).toHaveBeenCalled();
    expect(t.store.setMute).toHaveBeenCalledWith("*", new Date(now + 60 * 60_000).toISOString());
    expect(t.store.clearMute).toHaveBeenCalledWith("*");
    expect(t.webhook.post.mock.calls.some(([text]) => text.startsWith("**Usage**"))).toBe(true);
    expect(t.replier.send).not.toHaveBeenCalled();
    expect(lastPost(t.webhook)).toContain("reply to its card or tap Reply");
  });

  it("refuses a reply to a message that is not one of its cards", async () => {
    const t = setup();
    t.records.push(record({ body: "keep it", msgid: "not-a-card" }));
    await t.channel.pollOnce();

    expect(t.replier.send).not.toHaveBeenCalled();
    expect(lastPost(t.webhook)).toContain("not one I can answer through");
  });

  it("shows the full message as a new card bound to the same turn", async () => {
    const t = setup();
    await t.push([finished()]);
    t.records.push(record({ kind: "button", arg: "full", msgid: "m1" }));
    await t.channel.pollOnce();

    expect(lastPost(t.webhook)).toContain("Recommendation: A");
    expect(t.cards.get("m2")?.turn).toBe(turnStamp(TURN));
  });
});

describe("CliqChannel conversation", () => {
  it("answers a question in plain words", async () => {
    const ask = vi.fn(async () => ({ reply: "One chat is done: squeak · main.", action: { type: "none" as const } }));
    const t = setup({ ask });
    t.records.push(record({ body: "anything need me?" }));
    await t.channel.pollOnce();

    expect(ask).toHaveBeenCalledWith("anything need me?");
    expect(lastPost(t.webhook)).toBe("One chat is done: squeak · main.");
  });

  it("mutes when asked to", async () => {
    const t = setup({ ask: async () => ({ reply: "Muted for two hours.", action: { type: "mute", minutes: 120 } }) });
    t.records.push(record({ body: "quiet for 2h please" }));
    await t.channel.pollOnce();

    expect(t.store.setMute).toHaveBeenCalledWith("*", new Date(now + 120 * 60_000).toISOString());
  });

  it("turns an instruction into a Send card, and types nothing until Send", async () => {
    const t = setup({
      ask: async () => ({
        reply: "I'll tell it to go with B.",
        action: { type: "send", sessionKey: "conductor:abc", text: "Go with B." },
      }),
    });
    t.records.push(record({ id: "q", body: "tell the squeak chat to go with B" }));
    await t.channel.pollOnce();

    expect(t.replier.send).not.toHaveBeenCalled();
    const [text, options] = t.webhook.post.mock.calls.at(-1)!;
    expect(text).toContain("Send to **squeak · main**:\n> Go with B.");
    expect(options!.buttons!.map((b) => b.key)).toEqual(["confirm", "cancel"]);

    t.records.push(record({ id: "c", kind: "button", arg: "confirm", msgid: "m1" }));
    await t.channel.pollOnce();
    expect(t.replier.send).toHaveBeenCalledWith("abc", "Go with B.", expect.any(Function));

    // A second tap on the same Send finds nothing left to send.
    t.records.push(record({ id: "c2", kind: "button", arg: "confirm", msgid: "m1" }));
    await t.channel.pollOnce();
    expect(t.replier.send).toHaveBeenCalledOnce();
    expect(lastPost(t.webhook)).toContain("already sent or cancelled");
  });

  it("sends nothing after Cancel", async () => {
    const t = setup({
      ask: async () => ({ reply: "Sending.", action: { type: "send", sessionKey: "conductor:abc", text: "Go." } }),
    });
    t.records.push(record({ id: "q", body: "tell it go" }));
    await t.channel.pollOnce();
    t.records.push(record({ id: "x", kind: "button", arg: "cancel", msgid: "m1" }));
    t.records.push(record({ id: "c", kind: "button", arg: "confirm", msgid: "m1" }));
    await t.channel.pollOnce();

    expect(t.replier.send).not.toHaveBeenCalled();
  });

  it("refuses a Send once the chat has moved on", async () => {
    const t = setup({
      ask: async () => ({ reply: "Sending.", action: { type: "send", sessionKey: "conductor:abc", text: "Go." } }),
    });
    t.records.push(record({ id: "q", body: "tell it go" }));
    await t.channel.pollOnce();
    t.setTurn("Something newer.");
    t.records.push(record({ id: "c", kind: "button", arg: "confirm", msgid: "m1" }));
    await t.channel.pollOnce();

    expect(t.replier.send).not.toHaveBeenCalled();
    expect(lastPost(t.webhook)).toContain("has moved on");
  });

  it("says so when the assistant fails", async () => {
    const t = setup({
      ask: async () => {
        throw new Error("the assistant took too long");
      },
    });
    t.records.push(record({ body: "what's up" }));
    await t.channel.pollOnce();

    expect(lastPost(t.webhook)).toContain("the assistant took too long");
  });
});

describe("CliqChannel with a streamed inbox", () => {
  it("runs a pass as soon as a record lands, not on the next poll", async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      let wake: (() => void) | null = null;
      const inbox = t.inbox as typeof t.inbox & { watch: (onChange: () => void) => () => void };
      inbox.watch = (onChange) => {
        wake = onChange;
        return () => (wake = null);
      };
      t.channel.start();
      await vi.advanceTimersByTimeAsync(0);
      const passes = t.inbox.list.mock.calls.length;
      wake!();
      await vi.advanceTimersByTimeAsync(100);
      expect(t.inbox.list.mock.calls.length).toBe(passes + 1);
      // Streamed, the safety poll is a minute, not five seconds.
      await vi.advanceTimersByTimeAsync(30_000);
      expect(t.inbox.list.mock.calls.length).toBe(passes + 1);
      t.channel.stop();
      expect(wake).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("CliqChannel notification settings", () => {
  it("holds back a card and a quota alert the settings refuse", async () => {
    const t = setup({ notify: { item: (item) => item.kind === "blocked_approval", quota: () => false } });
    await t.push([finished()]);
    expect(t.webhook.post).not.toHaveBeenCalled();
    await t.push([{ ...finished(), kind: "blocked_approval" }]);
    expect(t.webhook.post).toHaveBeenCalledTimes(1);
    await t.quota();
    expect(t.webhook.post).toHaveBeenCalledTimes(1);
  });
});

describe("CliqChannel Room moment cards", () => {
  it("puts Approve and Drop on a card when two-way, none when one-way", async () => {
    const t = setup();
    await t.channel.pushRoomCard("**Shop** · Aarav's task needs your OK\nAdd", [
      { label: "Approve", action: "approve", handle: 4 },
      { label: "Drop", action: "drop", handle: 4 },
    ]);
    expect(t.webhook.post.mock.calls[0]![1]!.buttons!.map((b) => [b.label, b.key])).toEqual([
      ["Approve", "room:approve:4"],
      ["Drop", "room:drop:4"],
    ]);
    const oneWay = setup({ inbound: false });
    await oneWay.channel.pushRoomCard("card", [{ label: "Approve", action: "approve", handle: 4 }]);
    expect(oneWay.webhook.post.mock.calls[0]![1]).toEqual({ buttons: [] });
  });

  it("runs the Task decision for a pressed button, and says so when nothing is wired", async () => {
    const decide = vi.fn(async (_h: number, approve: boolean) => (approve ? "Approved: Add" : "Dropped: Add"));
    const t = setup({ roomMoments: { decide } });
    t.records.push(record({ kind: "button", arg: "room:drop:4", msgid: "m9" }));
    await t.channel.pollOnce();
    expect(decide).toHaveBeenCalledWith(4, false);
    expect(lastPost(t.webhook)).toBe("Dropped: Add");

    const bare = setup();
    bare.records.push(record({ kind: "button", arg: "room:approve:4", msgid: "m9" }));
    await bare.channel.pollOnce();
    expect(lastPost(bare.webhook)).toBe("That task is no longer waiting.");
  });
});

describe("CliqChannel quick commands (characterisation, 05.15a)", () => {
  async function say(body: string, options: Parameters<typeof setup>[0] = {}) {
    const t = setup(options);
    t.records.push(record({ body }));
    await t.channel.pollOnce();
    return t;
  }
  const posts = (t: ReturnType<typeof setup>) => t.webhook.post.mock.calls.map(([text]) => text);

  it("answers radar, status and start (with or without a slash) with the radar", async () => {
    for (const word of ["radar", "/status", "Start"]) {
      const t = await say(word);
      expect(t.monitor.refresh).toHaveBeenCalled();
      expect(posts(t)).toHaveLength(1);
    }
  });

  it("snoozes and mutes everything for an hour, and unmutes", async () => {
    for (const word of ["snooze", "/mute"]) {
      const t = await say(word);
      expect(t.store.setMute).toHaveBeenCalledWith("*", new Date(now + 60 * 60_000).toISOString());
      expect(posts(t)).toEqual(["Snoozed for an hour."]);
    }
    const t = await say("unmute");
    expect(t.store.clearMute).toHaveBeenCalledWith("*");
    expect(posts(t)).toEqual(["Unmuted."]);
  });

  it("answers usage and hooks, and says how to answer a chat for anything else", async () => {
    expect(posts(await say("usage"))[0]).toMatch(/^\*\*Usage\*\*/);
    expect(posts(await say("hooks"))).toEqual(["**Hooks: installed**"]);
    expect(posts(await say("please keep it"))).toEqual([
      "To answer a chat, reply to its card or tap Reply. Type *radar* to see what is running.",
    ]);
  });

  it("answers help with what Squeak does and the quick commands", async () => {
    const [help] = posts(await say("help", { ask: async () => ({ reply: "", action: { type: "none" as const } }) }));
    expect(help).toContain("Or just ask");
    expect(help).toContain("**Squeak** watches every coding agent");
    expect(help).not.toContain("Conductor");
    expect(help).toContain("radar");
    expect(help).toContain("snooze");
    expect(help).toContain("unmute");
    expect(help).toContain("usage");
    expect(help).toContain("hooks");
  });
});
