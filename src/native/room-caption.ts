// The sidebar caption of a Duck's chat (Room v3): one daemon-worded line under its name, so every surface says the same
// thing. Pure; the Room page's `threads[]` and `GET /native/sessions` both call it.

import { plainStep } from "./room-work-card.js";

export interface CaptionInput {
  state: "working" | "waiting" | "idle" | "error";
  /** Raw label of the newest running step (the timeline's own words, "Run swift test"). */
  step?: string | undefined;
  /** What it waits on, when it does. */
  asking?: "approval" | "question" | "plan" | undefined;
  failure?: string | undefined;
  /** A settled Task's fold line ("PR #214 merged"): shown on an idle chat whose newest Task is done. */
  settled?: string | undefined;
  /** The last turn finished. */
  finished?: boolean | undefined;
  /** When it last did anything (ms). */
  idleSince?: number | undefined;
  now: number;
}

const ago = (ms: number): string => {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
};

export function captionOf(i: CaptionInput): string {
  if (i.state === "waiting") return `Needs you: ${i.asking ?? "approval"}`;
  if (i.state === "error") {
    const why = i.failure?.trim().split("\n")[0]?.slice(0, 80);
    return why ? `Failed: ${why}` : "Failed";
  }
  if (i.state === "working") return i.step ? `now: ${plainStep(i.step)}…` : "now: Working…";
  if (i.settled) return i.settled.startsWith("Failed") ? i.settled : `Done · ${i.settled}`;
  if (i.finished) return "Done";
  return i.idleSince !== undefined
    ? `Idle · ${ago(Math.max(0, i.now - i.idleSince))}. Mention to wake`
    : "Idle. Mention to wake";
}
