// The agent's last finished message, read from its transcript tail. Core reads it (the phone card text); it must not
// type into or inspect any terminal: that is the external add-ons' terminal replier.
import type { AgentKind } from "./types.js";
import { asArray, asRecord, asString, parseJsonLines, readTailLines } from "./observers/tail.js";

/**
 * The agent's last message, in full, once its turn has ended; null while a
 * turn is in flight, so an answer never lands on a question already moved
 * past.
 */
export function lastAgentMessage(agent: AgentKind, transcriptPath: string): string | null {
  const entries = parseJsonLines(readTailLines(transcriptPath));
  return agent === "claude" ? lastClaudeMessage(entries) : lastCodexMessage(entries);
}

function lastClaudeMessage(entries: Record<string, unknown>[]): string | null {
  let text: string | null = null;
  let ended = false;
  for (const entry of entries) {
    const type = asString(entry.type);
    if ((type !== "user" && type !== "assistant") || entry.isSidechain === true) {
      continue;
    }
    const message = asRecord(entry.message);
    if (type === "user") {
      // Tool results arrive as user entries too; only a real prompt starts a turn.
      if (message && claudeUserText(message) !== null) {
        text = null;
        ended = false;
      }
      continue;
    }
    ended = asString(message?.stop_reason) === "end_turn";
    for (const block of asArray(message?.content)) {
      const record = asRecord(block);
      const blockText = record && asString(record.type) === "text" ? asString(record.text) : null;
      if (blockText) {
        text = blockText;
      }
    }
  }
  return ended ? text : null;
}

function lastCodexMessage(entries: Record<string, unknown>[]): string | null {
  let text: string | null = null;
  let ended = false;
  for (const entry of entries) {
    const payload = asRecord(entry.payload);
    const kind = asString(payload?.type);
    if (asString(entry.type) === "response_item" && kind === "message") {
      const role = asString(payload!.role);
      const body = codexMessageText(payload!);
      if (role === "user" && body !== null && !body.startsWith("<")) {
        text = null;
        ended = false;
      } else if (role === "assistant" && body) {
        text = body;
      }
    } else if (asString(entry.type) === "event_msg" && kind === "task_started") {
      ended = false;
    } else if (asString(entry.type) === "event_msg" && kind === "task_complete") {
      ended = true;
      text = asString(payload!.last_agent_message) ?? text;
    }
  }
  return ended ? text : null;
}

export function claudeUserText(message: Record<string, unknown>): string | null {
  if (typeof message.content === "string") {
    return message.content;
  }
  const parts = asArray(message.content)
    .map((block) => asRecord(block))
    .filter((block) => block && asString(block.type) === "text")
    .map((block) => asString(block!.text) ?? "");
  return parts.length > 0 ? parts.join("\n") : null;
}

export function codexMessageText(payload: Record<string, unknown>): string | null {
  const parts = asArray(payload.content)
    .map((block) => asRecord(block))
    .map((block) => (block ? asString(block.text) : null))
    .filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join("\n") : null;
}
