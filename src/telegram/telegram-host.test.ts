import { describe, expect, it, vi } from "vitest";

import { TelegramStatus } from "../squeak/telegram-status.js";
import { TelegramHost } from "./telegram-host.js";

// Characterisation of Telegram's command replies (05.15a): what each command sends and which controller call it makes.
function rig() {
  const sent: string[] = [];
  const telegram = {
    getMe: vi.fn(async () => ({ username: "squeak_bot" })),
    setMyCommands: vi.fn(async () => undefined),
    sendMessage: vi.fn(async (_chat: number, text: string) => void sent.push(text)),
    answerCallbackQuery: vi.fn(async () => undefined),
  };
  const controller = {
    showRadar: vi.fn(async () => undefined),
    handleCallback: vi.fn<(location: unknown, data: string) => Promise<{ handled: boolean }>>(async () => ({
      handled: true,
    })),
    handleReplyMessage: vi.fn(async () => false),
  };
  const monitor = { refresh: vi.fn(async () => ({ sessions: [], active: [], attention: [] })) };
  const status = new TelegramStatus({ sender: {} as never, allowedChatIds: new Set([7]) });
  const host = new TelegramHost({
    telegram: telegram as never,
    allowedChatIds: new Set([7]),
    pollTimeoutSeconds: 1,
    status,
    controller: () => controller as never,
    monitor: () => monitor as never,
    claudeLimits: () => null,
    hookStatus: () => "**Hooks: installed**",
    stopped: () => true,
  });
  const say = (body: string) =>
    host.handleUpdate({
      update_id: 1,
      message: { message_id: 1, chat: { id: 7, type: "private" }, text: body },
    } as never);
  return { host, telegram, controller, sent, say };
}

describe("TelegramHost commands", () => {
  it("shows the radar for /start, /radar and /status", async () => {
    const t = rig();
    for (const word of ["/start", "/radar", "/status", "/radar@squeak_bot"]) await t.say(word);
    expect(t.controller.showRadar).toHaveBeenCalledTimes(4);
    expect(t.sent).toEqual([]);
  });

  it("snoozes everything for an hour with /snooze and /mute, and unmutes", async () => {
    const t = rig();
    await t.say("/snooze");
    await t.say("/mute");
    await t.say("/unmute");
    expect(t.controller.handleCallback.mock.calls.map((call) => call[1])).toEqual([
      "fleet:mute:60",
      "fleet:mute:60",
      "fleet:unmute",
    ]);
    expect(t.sent).toEqual(["Snoozed for an hour.", "Snoozed for an hour.", "Unmuted."]);
  });

  it("answers /usage, /hooks, /help and loose text", async () => {
    const t = rig();
    await t.say("/usage");
    await t.say("/hooks");
    await t.say("/help");
    await t.say("hello");
    expect(t.sent[0]).toMatch(/^\*\*Usage\*\*/);
    expect(t.sent[1]).toBe("**Hooks: installed**");
    expect(t.sent[2]).toContain("**Squeak** watches every coding agent");
    expect(t.sent[2]).not.toContain("Conductor");
    for (const command of ["/radar", "/snooze", "/unmute", "/usage", "/hooks"]) expect(t.sent[2]).toContain(command);
    expect(t.sent[3]).toBe(
      "To answer a chat, swipe left on its card and reply, or tap Reply. /radar shows what is running.",
    );
  });

  it("publishes the command menu", async () => {
    const t = rig();
    await t.host.start();
    expect(t.telegram.setMyCommands).toHaveBeenCalledWith([
      { command: "radar", description: "Show what every agent is doing right now" },
      { command: "snooze", description: "Silence alerts for an hour" },
      { command: "unmute", description: "Resume alerts" },
      { command: "usage", description: "Codex quota and Claude's estimated cost" },
      { command: "hooks", description: "Check whether live signal is wired up" },
      { command: "help", description: "What Squeak does" },
    ]);
  });
});
