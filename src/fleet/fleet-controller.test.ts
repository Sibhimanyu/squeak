import type { ReplyOutcome } from "./reply-types.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { TelegramClient } from "../telegram/client.js";
import type { TelegramInlineKeyboard, TelegramInlineKeyboardButton } from "../types.js";
import { type FleetReplier } from "../channels/chat-route.js";
import { FleetController, type FleetControllerDependencies } from "./fleet-controller.js";
import type { FleetMonitor } from "./fleet-monitor.js";
import { FleetStore } from "./fleet-store.js";
import type { AttentionItem, FleetSession } from "./types.js";
import { withHost } from "./host-fixtures.js";

/** The callback of a callback button; "" for a link button. */
function callbackData(button: TelegramInlineKeyboardButton | undefined): string {
  return button && "callback_data" in button ? button.callback_data : "";
}

const DECISION = [
  "**D1 — Arm device control on the farm?** (reply with a letter)",
  "",
  "Recommendation: A, because you asked twice.",
  "",
  "**A) Arm it now (recommended).** Completeness: 10/10.",
  "**B) Arm it later.** Completeness: 8/10.",
  "**C) Leave it off.** Completeness: 3/10.",
].join("\n");

function conductorSession(overrides: Partial<FleetSession> = {}): FleetSession {
  return withHost({
    key: "conductor:s1",
    source: "conductor",
    agent: "claude",
    origin: "conductor",
    sourceId: "s1",
    agentSessionId: "thread-1",
    hostSessionId: "s1",
    cwd: null,
    repoName: "farm",
    branch: "arm-control",
    title: "Farm",
    state: "finished",
    detail: "D1 — Arm device control on the farm?",
    lastActivityAt: "2026-09-23T02:29:51.000Z",
    transcriptPath: null,
    pid: null,
    alive: true,
    stateSource: "transcript",
    contextPercent: null,
    retired: false,
    baseRef: null,
    costUsd: null,
    git: null,
    ...overrides,
  } as FleetSession);
}

interface Sent {
  chatId: number;
  text: string;
  keyboard: TelegramInlineKeyboard | null;
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function fixture(
  options: {
    outcome?: ReplyOutcome;
    lastText?: string | null;
    phoneLink?: (id: string) => string | null;
    session?: FleetSession;
    canReply?: (session: FleetSession) => boolean;
    notify?: FleetControllerDependencies["notify"];
    nativeResponder?: FleetControllerDependencies["nativeResponder"];
    roomMoments?: FleetControllerDependencies["roomMoments"];
  } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-controller-"));
  dirs.push(dir);
  const store = new FleetStore(path.join(dir, "squeak.db"));

  const sessions = [options.session ?? conductorSession()];
  let push: ((items: AttentionItem[]) => void) | null = null;
  const monitor = {
    snapshot: { sessions, active: sessions, attention: [], generatedAt: "", codexUsage: null },
    onSnapshot: () => () => undefined,
    onPush: (listener: (items: AttentionItem[]) => void) => {
      push = listener;
      return () => undefined;
    },
    onQuotaAlert: () => () => undefined,
    start: () => undefined,
    stop: () => undefined,
    refresh: vi.fn(async () => monitor.snapshot),
  };

  const sent: Sent[] = [];
  let nextId = 100;
  const telegram = {
    sendMessage: vi.fn(
      async (chatId: number, text: string, opts?: { reply_markup?: { inline_keyboard: TelegramInlineKeyboard } }) => {
        sent.push({ chatId, text, keyboard: opts?.reply_markup?.inline_keyboard ?? null });
        return nextId++;
      },
    ),
    sendForceReply: vi.fn(async (chatId: number, text: string) => {
      sent.push({ chatId, text, keyboard: null });
      return nextId++;
    }),
    editMessageReplyMarkup: vi.fn(async () => undefined),
    editMessageText: vi.fn(async () => undefined),
  };

  const sends: Array<{ sessionId: string; text: string }> = [];
  const turn = { text: options.lastText === undefined ? DECISION : options.lastText };
  const replier: FleetReplier = {
    lastTurnText: () => turn.text,
    send: async (sessionId, text) => {
      sends.push({ sessionId, text });
      return options.outcome ?? { status: "started", via: "conductor" };
    },
    ...(options.canReply ? { canReply: options.canReply } : {}),
  };

  const controller = new FleetController({
    telegram: telegram as unknown as TelegramClient,
    store,
    monitor: monitor as unknown as FleetMonitor,
    ingress: null,
    openHostSession: null,
    replier,
    phoneLink: options.phoneLink ?? null,
    notify: options.notify ?? null,
    nativeResponder: options.nativeResponder ?? null,
    roomMoments: options.roomMoments ?? null,
    fallbackChatIds: [42],
  });
  await controller.start();

  const pushFinish = async (kind: AttentionItem["kind"] = "finished_unreviewed") => {
    push!([{ session: sessions[0]!, kind, since: "2026-09-23T02:29:51.000Z", score: 1 }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  return { controller, store, telegram, monitor, sent, sends, pushFinish, turn, sessions };
}

const location = { chatId: 42, messageThreadId: null };

describe("FleetController replies", () => {
  it("turns a lettered question into a decision card with one button per option", async () => {
    const { sent, pushFinish } = await fixture();
    await pushFinish();

    const card = sent[0]!;
    expect(card.text).toContain("needs a decision");
    expect(card.text).toContain("D1 — Arm device control on the farm?");
    expect(card.text).toContain("**C** · Leave it off");
    const buttons = card.keyboard!.flat();
    expect(buttons.map((button) => button.text)).toEqual(["A ★", "B", "C", "Reply", "Full message"]);
    // Callback data is capped at 64 bytes.
    for (const button of buttons) {
      expect(Buffer.byteLength(callbackData(button))).toBeLessThanOrEqual(64);
    }
  });

  it("sends the tapped letter to the chat and collapses the card's buttons", async () => {
    const { controller, telegram, sends, monitor, sent, pushFinish } = await fixture();
    await pushFinish();
    const pick = sent[0]!.keyboard!.flat().find((button) => button.text === "B")!;

    const result = await controller.handleCallback(location, callbackData(pick), 100);

    expect(sends).toEqual([{ sessionId: "s1", text: "B" }]);
    expect(result).toEqual({ handled: true });
    expect(telegram.editMessageReplyMarkup).toHaveBeenCalledWith(42, 100, [
      [expect.objectContaining({ text: "✓ Sent B in Conductor" })],
    ]);
    expect(monitor.refresh).toHaveBeenCalled();
  });

  it("refuses a letter tapped after the chat moved on and strips the card's buttons", async () => {
    const { controller, telegram, sends, turn, sent, pushFinish } = await fixture();
    await pushFinish();
    const pick = sent[0]!.keyboard!.flat().find((button) => button.text === "B")!;
    turn.text = null; // answered on the laptop: the chat is working again

    const result = await controller.handleCallback(location, callbackData(pick), 100);

    expect(sends).toEqual([]);
    expect(result.notice).toContain("moved on");
    expect(telegram.editMessageText).toHaveBeenCalledWith(42, 100, expect.stringContaining("settled"), []);
  });

  it("refuses a swipe-reply to a card whose turn has moved on", async () => {
    const { controller, sends, turn, sent, pushFinish } = await fixture();
    await pushFinish();
    turn.text = "A different question?";

    expect(await controller.handleReplyMessage(location, 100, "B")).toBe(true);

    expect(sends).toEqual([]);
    expect(sent.at(-1)!.text).toContain("moved on");
  });

  it("strips the buttons of a card whose session left the waiting states", async () => {
    const { controller, telegram, sessions, store, pushFinish } = await fixture();
    await pushFinish();
    expect(store.listLiveCards()).toHaveLength(1);
    sessions[0]!.state = "working";

    await (controller as unknown as { stripSettledCards(s: unknown): Promise<void> }).stripSettledCards({ sessions });

    expect(telegram.editMessageText).toHaveBeenCalledWith(42, 100, expect.stringContaining("settled"), []);
    expect(store.listLiveCards()).toHaveLength(0);
  });

  it("routes a swipe-reply on a card to that card's chat", async () => {
    const { controller, sends, sent, pushFinish } = await fixture();
    await pushFinish();

    const handled = await controller.handleReplyMessage(location, 100, "B, but only the shed light");

    expect(handled).toBe(true);
    expect(sends).toEqual([{ sessionId: "s1", text: "B, but only the shed light" }]);
    expect(sent.at(-1)!.text).toContain("Sent to");
  });

  it("routes text typed into a Reply prompt", async () => {
    const { controller, sends, sent, pushFinish } = await fixture();
    await pushFinish();
    const reply = sent[0]!.keyboard!.flat().find((button) => button.text === "Reply")!;

    await controller.handleCallback(location, callbackData(reply), 100);
    const promptId = 101;
    expect(sent.at(-1)!.text).toContain("Reply to");

    expect(await controller.handleReplyMessage(location, promptId, "go ahead")).toBe(true);
    expect(sends).toEqual([{ sessionId: "s1", text: "go ahead" }]);
  });

  it("sends the whole last message on request, still answerable", async () => {
    const { controller, sent, pushFinish } = await fixture();
    await pushFinish();
    const full = sent[0]!.keyboard!.flat().find((button) => button.text === "Full message")!;

    await controller.handleCallback(location, callbackData(full), 100);

    const message = sent.at(-1)!;
    expect(message.text).toContain("Completeness: 10/10");
    expect(message.keyboard!.flat().map((button) => button.text)).toContain("C");
  });
});

function terminalSession(overrides: Partial<FleetSession> = {}): FleetSession {
  return conductorSession({
    key: "claude-transcript:thread-9",
    source: "claude-transcript",
    origin: "terminal",
    sourceId: "thread-9",
    agentSessionId: "thread-9",
    hostSessionId: null,
    transcriptPath: "/tmp/thread-9.jsonl",
    repoName: "farm",
    branch: "shed",
    state: "awaiting_input",
    ...overrides,
  });
}

describe("FleetController replies to a terminal agent", () => {
  it("offers Reply on a terminal session waiting for input, addressed by its fleet key", async () => {
    const { controller, sends, sent, pushFinish } = await fixture({
      session: terminalSession(),
      lastText: "Which shed light should I wire first?",
      canReply: () => true,
      outcome: { status: "started", via: "terminal" },
    });
    await pushFinish("blocked_question");

    const buttons = sent[0]!.keyboard!.flat().map((button) => button.text);
    expect(buttons).toContain("Reply");
    expect(buttons).toContain("Full message");
    // Conductor-only actions stay off a terminal card.
    expect(buttons).not.toContain("Open Chat");

    expect(await controller.handleReplyMessage(location, 100, "the north one")).toBe(true);
    expect(sends).toEqual([{ sessionId: "claude-transcript:thread-9", text: "the north one" }]);
    expect(sent.at(-1)!.text).toContain("in its terminal");
  });

  it("offers nothing when the replier cannot answer that session", async () => {
    const { sent, pushFinish } = await fixture({ session: terminalSession(), canReply: () => false });
    await pushFinish("blocked_question");

    expect(sent[0]!.keyboard?.flat().some((button) => button.text === "Reply") ?? false).toBe(false);
  });
});

describe("FleetController notification settings", () => {
  it("holds back a push the settings refuse, and sends the rest", async () => {
    const { sent, pushFinish } = await fixture({
      notify: { item: (item) => item.kind !== "finished_unreviewed", quota: () => true },
    });
    await pushFinish("finished_unreviewed");
    expect(sent).toEqual([]);
    await pushFinish("blocked_approval");
    expect(sent).toHaveLength(1);
  });
});

describe("FleetController native approvals", () => {
  const nativeSession = (overrides: Partial<FleetSession> = {}) =>
    conductorSession({
      key: "squeak-native:n1",
      source: "squeak-native",
      origin: "squeak",
      hostSessionId: null,
      state: "awaiting_approval",
      stateSource: "squeak",
      detail: "Bash: rm -rf build",
      nativeRequest: { id: "11111111-2222-3333-4444-555555555555", kind: "tool", summary: "Bash: rm -rf build" },
      ...overrides,
    });
  const pushBlocked = async (
    f: Awaited<ReturnType<typeof fixture>>,
    kind: AttentionItem["kind"] = "blocked_approval",
  ) => {
    f.sessions[0] = f.sessions[0]!;
    await f.pushFinish(kind);
  };

  it("puts Allow and Deny on an approval card, with callback data inside 64 bytes, and Reply too", async () => {
    const f = await fixture({
      session: nativeSession(),
      canReply: () => true,
      nativeResponder: { respond: async () => undefined },
    });
    await pushBlocked(f);
    const card = f.sent[0]!;
    expect(card.text).toContain("needs approval");
    expect(card.text).toContain("Bash: rm -rf build");
    const buttons = card.keyboard!.flat();
    expect(buttons.map((b) => b.text)).toEqual(expect.arrayContaining(["Allow", "Deny", "Reply"]));
    for (const b of buttons) expect(Buffer.byteLength(callbackData(b))).toBeLessThanOrEqual(64);
    expect(callbackData(buttons.find((b) => b.text === "Allow"))).toMatch(/^fleet:allow:\d+:1111/);
  });

  it("answers Already answered, and changes nothing, when the request is no longer the open one", async () => {
    const respond = vi.fn(async () => undefined);
    const f = await fixture({ session: nativeSession(), canReply: () => true, nativeResponder: { respond } });
    await pushBlocked(f);
    const allow = f.sent[0]!.keyboard!.flat().find((b) => b.text === "Allow")!;
    f.sessions[0] = nativeSession({ nativeRequest: { id: "other", kind: "tool", summary: "x" } });
    const result = await f.controller.handleCallback(location, callbackData(allow), 100);
    expect(result.notice).toBe("Already answered");
    expect(respond).not.toHaveBeenCalled();
  });
});

describe("FleetController Room moment cards", () => {
  it("draws a card with Approve and Drop whose button runs the Task decision and clears the buttons", async () => {
    const decide = vi.fn(async (_handle: number, approve: boolean) => (approve ? "Approved: Add" : "Dropped: Add"));
    const f = await fixture({ roomMoments: { decide } });
    await f.controller.pushRoomCard("**Shop** · Aarav's task needs your OK\nAdd", [
      { label: "Approve", action: "approve", handle: 7 },
      { label: "Drop", action: "drop", handle: 7 },
    ]);
    const buttons = f.sent[0]!.keyboard!.flat();
    expect(buttons.map((b) => callbackData(b))).toEqual(["fleet:room:a:7", "fleet:room:d:7"]);
    const result = await f.controller.handleCallback(location, "fleet:room:d:7", 100);
    expect(decide).toHaveBeenCalledWith(7, false);
    expect(result).toEqual({ handled: true, notice: "Dropped: Add" });
    expect(f.telegram.editMessageReplyMarkup).toHaveBeenCalledWith(42, 100, []);
    expect((await f.controller.handleCallback(location, "fleet:room:x:7", 100)).notice).toMatch(/no longer/);
  });
});
