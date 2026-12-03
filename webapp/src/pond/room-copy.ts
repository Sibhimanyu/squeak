// The Room's own words on the web, in one table (the twin of macos/Sources/SqueakMacCore/Room/RoomCopy.swift): plain,
// sentence case, no machine words. A Task's state is never drawn raw ("Task: working"); `taskWords` is the one place that
// turns it into a sentence. Pure, so a test can scan every string for the words a person should never read here.

import type { TaskState } from "./room-format.js";

export const SENDING = "Sending…";
export const SENT = "Sent";
export const NOT_SENT = "Not sent";
export const RETRY = "Retry";
export const JUMP_TO_LATEST = "Jump to latest";
export const NEW_DIVIDER = "New";

/** "Asha is typing…" for one, two names for two, a plain count line beyond. First names only. */
export function typingLine(names: readonly string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  return "Several people are typing…";
}
export const hereLabel = (names: readonly string[]): string => `Here now: ${names.join(", ")}`;
export const NO_ONE_CALLED_TITLE = "Mention someone";

/** Under a Member's message the Owner's Mac has not answered yet. `owner` is the Owner's first name, when known. */
export const waitingForMac = (owner?: string | null): string => {
  const name = owner?.trim();
  return name ? `Waiting for ${name}’s Mac` : "Waiting for the Owner’s Mac";
};

/** The mention list when what was typed matches no Duck and no person. */
export const noOneCalled = (typed: string): string => `No one called “${typed}”`;

/** "3 new messages" on the jump-to-latest button; none new is the plain "Jump to latest". */
export const newMessages = (n: number): string =>
  n <= 0 ? JUMP_TO_LATEST : n === 1 ? "1 new message" : `${n} new messages`;

export interface TaskWordsInput {
  state: TaskState;
  /** The Duck holding the Task, when known: "Pixel is on it". */
  holder?: string | null | undefined;
  /** The Owner (first name) who has not approved a Member's Task yet. */
  approver?: string | null | undefined;
  /** Who stopped the Duck holding it. */
  stoppedBy?: string | null | undefined;
  /** 19.18: a person paused it (held until Resume). */
  paused?: boolean | undefined;
  /** 21.15: the Duck's plan waits for approval. */
  planReady?: boolean | undefined;
}

/** A Task's state as a person reads it (sentence case). */
export function taskWords(t: TaskWordsInput): string {
  if (t.paused && (t.state === "waiting" || t.state === "working")) return "Paused";
  if (t.planReady && t.state === "working") return "Plan ready";
  if (t.state === "waiting") return t.approver ? `Waiting for ${t.approver} to approve` : "Waiting to start";
  if (t.state === "working") {
    if (t.stoppedBy) return `Stopped by ${t.stoppedBy}`;
    return t.holder ? `${t.holder} is on it` : "On it";
  }
  if (t.state === "blocked") return "Blocked";
  if (t.state === "done") return "Done";
  return "Dropped";
}

/** The attachment chip's second line: what it is and how big. */
export function attachmentSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export const DELETED_LINE = "Message deleted";
export const EDITED_MARK = "(edited)";
export const THREAD_TITLE = "Thread";
export const REPLY_IN_THREAD = "Reply in thread";
export const CLOSE_THREAD = "Close thread";
export const NO_REPLIES_YET = "No replies yet";

/** "2 replies" and "1 reply", then the names of who replied: "2 replies · Upma, Asha". */
export function threadLine(count: number, names: readonly string[]): string {
  const base = count === 1 ? "1 reply" : `${count} replies`;
  return names.length > 0 ? `${base} · ${names.join(", ")}` : base;
}

/** "Failed once", "Failed twice", or the host's reason once three in a row need a person; null with no failure (same words as the Mac card). */
export function taskFailureLine(t: { state: TaskState; failures: number; needsYou: string | null }): string | null {
  if (t.state === "done" || t.state === "dropped") return null;
  if (t.needsYou) return t.needsYou;
  if (t.failures < 1) return null;
  return t.failures === 1 ? "Failed once" : t.failures === 2 ? "Failed twice" : `Failed ${t.failures} times`;
}

/** "3 files: a.md, b.md, c.md" (at most three names, then "and 2 more"); null with none. */
export function taskFilesLine(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const more = names.length > 3 ? ` and ${names.length - 3} more` : "";
  return `${names.length === 1 ? "1 file" : `${names.length} files`}: ${names.slice(0, 3).join(", ")}${more}`;
}
