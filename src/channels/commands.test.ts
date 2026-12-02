import { describe, expect, it, vi } from "vitest";

import {
  CHAT_COMMANDS,
  SNOOZE_MS,
  commandWord,
  helpText,
  runChatCommand,
  telegramMenu,
  type ChatCommandContext,
} from "./commands.js";

function ctx(
  overrides: Partial<ChatCommandContext> = {},
): ChatCommandContext & Record<string, ReturnType<typeof vi.fn>> {
  return {
    requireSlash: false,
    assistant: false,
    radar: vi.fn(async () => "RADAR"),
    snooze: vi.fn(async () => undefined),
    unmute: vi.fn(async () => undefined),
    usage: vi.fn(async () => "USAGE"),
    hooks: vi.fn(() => "HOOKS"),
    ...overrides,
  } as never;
}

describe("commandWord", () => {
  it("takes the first word, drops the slash and the @bot, lowercases", () => {
    expect(commandWord("  /Radar@squeak_bot now", false)).toBe("radar");
    expect(commandWord("snooze", false)).toBe("snooze");
  });
  it("needs the slash when asked to", () => {
    expect(commandWord("radar", true)).toBeNull();
    expect(commandWord("/radar", true)).toBe("radar");
  });
});

describe("runChatCommand", () => {
  it("answers radar, status and start with the radar", async () => {
    for (const word of ["radar", "/status", "START"]) {
      expect(await runChatCommand(word, ctx())).toEqual({ reply: "RADAR" });
    }
  });
  it("passes through a radar the channel already sent", async () => {
    expect(await runChatCommand("/radar", ctx({ radar: async () => null }))).toEqual({ reply: null });
  });
  it("snoozes everything for one hour for snooze and mute, and unmutes", async () => {
    const c = ctx();
    for (const word of ["snooze", "/mute"])
      expect(await runChatCommand(word, c)).toEqual({ reply: "Snoozed for an hour." });
    expect(c.snooze).toHaveBeenCalledTimes(2);
    expect(c.snooze).toHaveBeenCalledWith(SNOOZE_MS);
    expect(SNOOZE_MS).toBe(3_600_000);
    expect(await runChatCommand("unmute", c)).toEqual({ reply: "Unmuted." });
    expect(c.unmute).toHaveBeenCalledOnce();
  });
  it("answers usage, hooks and help", async () => {
    expect(await runChatCommand("usage", ctx())).toEqual({ reply: "USAGE" });
    expect(await runChatCommand("hooks", ctx())).toEqual({ reply: "HOOKS" });
    expect(await runChatCommand("help", ctx({ assistant: true }))).toEqual({ reply: helpText(true) });
  });
  it("returns null for anything else, and for a bare word where a slash is needed", async () => {
    expect(await runChatCommand("please keep it", ctx())).toBeNull();
    const c = ctx({ requireSlash: true });
    expect(await runChatCommand("radar", c)).toBeNull();
    expect(c.radar).not.toHaveBeenCalled();
  });
});

describe("the command list", () => {
  it("builds Telegram's menu from the list", () => {
    expect(telegramMenu().map((entry) => entry.command)).toEqual(CHAT_COMMANDS.map((spec) => spec.name));
  });
  it("names every listed command in the help, and the assistant only where there is one", () => {
    const help = helpText(false);
    for (const spec of CHAT_COMMANDS.filter((candidate) => candidate.name !== "help"))
      expect(help).toContain(`/${spec.name}`);
    expect(help).not.toContain("Or just ask");
    expect(helpText(true)).toContain("Or just ask");
  });
  it("is neutral about the host app and tells the command from the card button", () => {
    const help = helpText(true);
    expect(help).not.toContain("Conductor");
    expect(help).toContain("silence all alerts for an hour");
    expect(help).toContain("Snooze button silences just that chat");
  });
});
