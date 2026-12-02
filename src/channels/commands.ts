// The chat-app command layer both Telegram and Cliq run (05.15a): ONE command list, ONE snooze length, the help text
// and Telegram's menu generated from it, and what each command answers. A channel supplies a `ChatCommandContext`
// (how to draw the radar, how to mute, what the clock says) and sends the reply its own way. A word that is not a
// command returns null, so the channel keeps its own fallback (Telegram: how to answer a chat; Cliq: the assistant).

/** How long `/snooze` and a card's Snooze button silence alerts. */
export const SNOOZE_MS = 60 * 60_000;

export interface ChatCommandSpec {
  name: string;
  /** Other words that run the same command. Not shown in the menu or help. */
  aliases: string[];
  /** The line in Telegram's command menu. */
  description: string;
  /** The line in the help text, after the command word. Defaults to the description. */
  help?: string;
}

export const CHAT_COMMANDS: readonly ChatCommandSpec[] = [
  {
    name: "radar",
    aliases: ["status", "start"],
    description: "Show what every agent is doing right now",
    help: "what is running right now",
  },
  // /mute still works — it is what the button and the older habit say — but one of the two is enough in the menu.
  // The command silences every alert; the Snooze button on a card silences only that chat.
  {
    name: "snooze",
    aliases: ["mute"],
    description: "Silence alerts for an hour",
    help: "silence all alerts for an hour (a card's Snooze button silences just that chat)",
  },
  { name: "unmute", aliases: [], description: "Resume alerts", help: "resume alerts" },
  { name: "usage", aliases: [], description: "Codex quota and Claude's estimated cost" },
  {
    name: "hooks",
    aliases: [],
    description: "Check whether live signal is wired up",
    help: "check live-signal wiring",
  },
  { name: "help", aliases: [], description: "What Squeak does" },
];

/** The menu Telegram's `setMyCommands` publishes. */
export function telegramMenu(): Array<{ command: string; description: string }> {
  return CHAT_COMMANDS.map((spec) => ({
    command: spec.name,
    description: spec.description,
  }));
}

/** What a channel gives the layer. Everything a command needs from outside it. */
export interface ChatCommandContext {
  /** Telegram commands need their slash; Cliq users may type the bare word. */
  requireSlash: boolean;
  /** Whether plain-words questions work here, so the help can say so. */
  assistant: boolean;
  /** Draws the radar. Returns its text, or null when the channel has already sent it (Telegram's radar has buttons). */
  radar(): Promise<string | null>;
  /** Silences every alert for the span. */
  snooze(durationMs: number): Promise<void>;
  unmute(): Promise<void>;
  usage(): Promise<string>;
  hooks(): string;
}

export interface ChatCommandResult {
  /** Null when the channel has already shown the answer. */
  reply: string | null;
}

/** The command word of a message: `/Radar@bot now` is `radar`. Null when a slash is required and missing. */
export function commandWord(text: string, requireSlash: boolean): string | null {
  const first = text.trim().split(/\s+/, 1)[0] ?? "";
  if (requireSlash && !first.startsWith("/")) {
    return null;
  }
  return (first.replace(/^\//, "").split("@", 1)[0] ?? "").toLowerCase();
}

export function helpText(assistant: boolean): string {
  const lines = [
    "**Squeak** watches every coding agent on the Mac and messages you when one of them wants something.",
    "",
    "It messages you when a session:",
    "· is blocked waiting for your approval",
    "· is blocked waiting for an answer",
    "· is a chat and has finished",
    "",
    "**Answering a finished chat**",
    "· tap a letter when it asked you to pick one",
    "· tap Reply, or reply to the card, and type",
    "Either way the answer comes back here as a new card.",
    "",
    "Everything else — errors, sessions running low on context — waits on the radar.",
  ];
  if (assistant) {
    lines.push(
      "",
      "**Or just ask**",
      '"anything need me?" · "what did the parser chat change?" · "mute for two hours"',
      '"tell squeak · main to go with B" — I show you the exact message and send it only when you tap Send.',
    );
  }
  lines.push(
    "",
    ...CHAT_COMMANDS.filter((spec) => spec.name !== "help").map(
      (spec) => `/${spec.name}  ${spec.help ?? spec.description}`,
    ),
  );
  return lines.join("\n");
}

export async function runChatCommand(text: string, ctx: ChatCommandContext): Promise<ChatCommandResult | null> {
  const word = commandWord(text, ctx.requireSlash);
  const spec = word
    ? CHAT_COMMANDS.find((candidate) => candidate.name === word || candidate.aliases.includes(word))
    : undefined;
  switch (spec?.name) {
    case "radar":
      return { reply: await ctx.radar() };
    case "snooze":
      await ctx.snooze(SNOOZE_MS);
      return { reply: "Snoozed for an hour." };
    case "unmute":
      await ctx.unmute();
      return { reply: "Unmuted." };
    case "usage":
      return { reply: await ctx.usage() };
    case "hooks":
      return { reply: ctx.hooks() };
    case "help":
      return { reply: helpText(ctx.assistant) };
    default:
      return null;
  }
}
