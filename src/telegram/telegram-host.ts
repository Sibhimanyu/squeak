// Telegram's side of the daemon (05.12): the bot's command menu, the long-poll loop, and what a command or a button
// tap does. It decides nothing about chats: the fleet controller does, this only routes what Telegram sends.
import { ClaudeLimitsStore } from "../fleet/claude-limits.js";
import { FleetController } from "../fleet/fleet-controller.js";
import { renderUsage } from "../fleet/radar.js";
import { TelegramStatus } from "../squeak/telegram-status.js";
import { TelegramClient, isTransientTelegramError, summarizeTelegramError } from "./client.js";
import type { TelegramChat, TelegramConversationTarget, TelegramUpdate } from "../types.js";
import { logger } from "../utils/logger.js";
import { normalizeTelegramCommand } from "../utils/telegram-command.js";
import { splitMarkdown } from "../utils/tg-format.js";
import type { FleetMonitor } from "../fleet/fleet-monitor.js";

const COMMANDS = [
  { command: "radar", description: "Show what every agent is doing right now" },
  // /mute still works — it is what the button and the older habit say — but one
  // of the two is enough in the menu.
  { command: "snooze", description: "Silence alerts for an hour" },
  { command: "unmute", description: "Resume alerts" },
  { command: "usage", description: "Codex quota and Claude's estimated cost" },
  { command: "hooks", description: "Check whether live signal is wired up" },
  { command: "help", description: "What Squeak does" },
];

function helpText(): string {
  return [
    "**Squeak** watches every coding agent on the Mac and squeaks when one of them",
    "wants something.",
    "",
    "It messages you when a session:",
    "· is blocked waiting for your approval",
    "· is blocked waiting for an answer",
    "· is a Conductor chat and has finished",
    "",
    "**Answering a finished Conductor chat**",
    "· tap a letter when it asked you to pick one",
    "· tap Reply, or swipe left on the card, and type",
    "It is typed into Conductor's own window, so it shows there live. If the",
    "Mac is locked or the chat is not open as a tab, it runs in the background",
    "instead and Conductor shows it on its next reload. Either way the answer",
    "comes back here as a new card.",
    "",
    "Everything else — errors, sessions running low on context — waits on the radar.",
    "",
    "/radar  what is running right now",
    "/snooze  silence for an hour · /unmute  resume",
    "/usage  Codex quota and Claude's estimated cost",
    "/hooks  check live-signal wiring",
  ].join("\n");
}

export interface TelegramHostDeps {
  telegram: TelegramClient;
  allowedChatIds: Set<number> | null;
  pollTimeoutSeconds: number;
  status: TelegramStatus;
  /** Built after this host, so read when used. */
  controller: () => FleetController;
  monitor: () => FleetMonitor;
  claudeLimits: () => ReturnType<ClaudeLimitsStore["latest"]>;
  /** The text `/hooks` answers with. */
  hookStatus: () => string;
  /** True once the daemon is stopping: the poll loop ends. */
  stopped: () => boolean;
}

export class TelegramHost {
  private lastUpdateId = 0;
  private readonly telegram: TelegramClient;
  private readonly status: TelegramStatus;

  constructor(private readonly deps: TelegramHostDeps) {
    this.telegram = deps.telegram;
    this.status = deps.status;
  }

  private get controller(): FleetController {
    return this.deps.controller();
  }

  async start(): Promise<void> {
    const telegram = this.telegram;
    if (!this.deps.allowedChatIds) {
      logger.warn("SQUEAK_ALLOWED_CHAT_IDS is not set: every chat that messages the bot is trusted");
    }
    try {
      this.status.setBot((await telegram.getMe()).username);
    } catch (error) {
      this.status.setBot(null);
      this.status.pollFailed(summarizeTelegramError(error).message);
    }
    await telegram.setMyCommands(COMMANDS).catch((error) => {
      logger.warn("could not publish squeak commands", { error: summarizeTelegramError(error) });
    });
  }

  async pollLoop(): Promise<void> {
    const telegram = this.telegram;
    while (!this.deps.stopped()) {
      try {
        const updates = await telegram.getUpdates(this.lastUpdateId + 1, this.deps.pollTimeoutSeconds);
        this.status.pollOk();
        for (const update of updates) {
          this.lastUpdateId = Math.max(this.lastUpdateId, update.update_id);
          await this.handleUpdate(update);
        }
      } catch (error) {
        this.status.pollFailed(summarizeTelegramError(error).message);
        if (!isTransientTelegramError(error)) {
          logger.error("squeak poll failed", { error: summarizeTelegramError(error) });
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }

  /** A chat that is not allowed is remembered for the app to offer, never acted on. */
  private authorized(chat: TelegramChat): boolean {
    this.status.noteChat(chat);
    return this.status.isAllowed(chat.id);
  }

  async handleUpdate(update: TelegramUpdate): Promise<void> {
    if (update.callback_query) {
      const message = update.callback_query.message;
      if (!message || !this.authorized(message.chat)) {
        return;
      }
      const location: TelegramConversationTarget = {
        chatId: message.chat.id,
        messageThreadId: message.message_thread_id ?? null,
      };
      await this.telegram.answerCallbackQuery(update.callback_query.id).catch(() => undefined);
      const result = await this.controller.handleCallback(
        location,
        update.callback_query.data ?? "",
        message.message_id,
      );
      if (result.notice) {
        await this.send(location, result.notice);
      }
      return;
    }

    const message = update.message;
    if (message && !message.text) {
      this.authorized(message.chat);
    }
    if (!message?.text || !this.authorized(message.chat)) {
      return;
    }
    const location: TelegramConversationTarget = {
      chatId: message.chat.id,
      messageThreadId: message.message_thread_id ?? null,
    };

    // A swipe-reply to a card, or text typed into a Reply prompt, is an answer
    // for that card's chat — even if it happens to start with a slash.
    const replyTo = message.reply_to_message?.message_id;
    if (replyTo !== undefined && (await this.controller.handleReplyMessage(location, replyTo, message.text))) {
      return;
    }

    const command = normalizeTelegramCommand(message.text.trim());
    switch (command) {
      case "/start":
      case "/radar":
      case "/status":
        await this.controller.showRadar(location);
        return;
      case "/snooze":
      case "/mute":
        await this.controller.handleCallback(location, "fleet:mute:60");
        await this.send(location, "Snoozed for an hour.");
        return;
      case "/unmute":
        await this.controller.handleCallback(location, "fleet:unmute");
        await this.send(location, "Unmuted.");
        return;
      case "/usage":
        await this.send(
          location,
          renderUsage(await this.deps.monitor().refresh(), Date.now(), this.deps.claudeLimits()),
        );
        return;
      case "/hooks":
        await this.send(location, this.deps.hookStatus());
        return;
      case "/help":
        await this.send(location, helpText());
        return;
      default:
        // Loose text has no addressee: there may be several chats waiting, and
        // guessing which one it was for would put words in the wrong chat.
        await this.send(
          location,
          replyTo !== undefined
            ? "That message is not one I can answer through. Reply to a card, or tap its Reply button."
            : "To answer a chat, swipe left on its card and reply, or tap Reply. /radar shows what is running.",
        );
    }
  }

  private async send(location: TelegramConversationTarget, text: string): Promise<void> {
    const telegram = this.telegram;
    for (const chunk of splitMarkdown(text)) {
      await telegram
        .sendMessage(location.chatId, chunk, {
          ...(location.messageThreadId !== null ? { message_thread_id: location.messageThreadId } : {}),
        })
        .catch((error) => {
          logger.warn("squeak send failed", { error: summarizeTelegramError(error) });
        });
    }
  }
}
