import { CliError } from "./errors.js";
import { harnessLabel } from "./harness.js";
import type { DuckRef, EventRec, InboxItem, Warning } from "./types.js";

const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

export function ownerName(d: DuckRef | undefined): string {
  if (!d) return "";
  return typeof d.owner === "string" ? d.owner : (d.owner?.name ?? "");
}

/** `Ember (Sibhi's Claude Code)`. */
export function duckLabel(d: DuckRef | undefined): string {
  if (!d) return "A person";
  const owner = ownerName(d);
  const what = harnessLabel(d.harness ?? "unknown");
  return owner ? `${d.name} (${owner}'s ${what})` : d.name;
}

export function who(v: DuckRef | string | undefined): string {
  if (!v) return "someone";
  return typeof v === "string" ? v : v.name;
}

export function clock(at: number | string | undefined): string {
  if (at === undefined) return "";
  const d = new Date(typeof at === "string" && /^\d+$/.test(at) ? Number(at) : at);
  return Number.isNaN(d.getTime()) ? "" : d.toTimeString().slice(0, 5);
}

/** One Room line. Every line names who did it. */
export function eventLine(e: EventRec): string {
  const by = e["notice"] === true ? "Squeak" : duckLabel(e.duck);
  const n = e["task"] ?? e["n"];
  switch (e.kind) {
    case "say":
      return `${by}: ${str(e["text"])}`;
    case "hello":
      return `${by} said hello${e["intent"] ? `: ${str(e["intent"])}` : ""}.`;
    case "bye":
      return `${by} said goodbye.`;
    case "task.add": {
      const to = e["to"] ? ` and gave it to ${who(e["to"] as DuckRef | string)}` : "";
      return `${by} added Task #${str(n)}: ${str(e["title"])}${to}.`;
    }
    case "task.give":
      return `${by} gave Task #${str(n)} to ${who(e["to"] as DuckRef | string)}.`;
    case "task.take":
      return `${by} took Task #${str(n)}.`;
    case "task.release":
      return `${by} put Task #${str(n)} back to open.`;
    case "task.block":
      return `${by} blocked Task #${str(n)}: ${str(e["reason"])}`;
    case "task.done":
      return `${by} finished Task #${str(n)}${e["summary"] ? `: ${str(e["summary"])}` : "."}${e["branch"] ? ` On branch ${str(e["branch"])}.` : ""}${e["pr"] ? ` ${str(e["pr"])}` : ""}`;
    case "task.edit":
      return `${by} edited Task #${str(n)}${e["title"] ? `: ${str(e["title"])}` : "."}`;
    case "claim":
      return `${by} claimed ${((e["paths"] as string[] | undefined) ?? []).join(", ")}.`;
    case "unclaim":
      return `${by} cleared their claim.`;
    case "goal":
      return `${by} is working on: ${str(e["text"])}`;
    case "ask":
      return `${by} asked ${who(e["to"] as string)}: ${str(e["text"])} (q${str(e["question"] ?? e["n"])})`;
    case "answer":
      return `${by} answered q${str(e["question"])}: ${str(e["text"])}`;
    case "milestone":
      return `${by}: ${str(e["what"]).replace("pr.", "pull request ")} - ${str(e["text"])}${e["pr"] ? ` ${str(e["pr"])}` : ""}`;
    case "paused":
      return "Ducks paused: waiting for a person to say something.";
    default:
      return `${by}: ${e.kind}${e["text"] ? ` ${str(e["text"])}` : ""}`;
  }
}

export function inboxLine(item: InboxItem): string {
  const e = item.event;
  const by = e.duck ? duckLabel(e.duck) : "A person";
  switch (item.why) {
    case "question":
      return `Question for your person from ${by} (q${str(e["question"] ?? e["n"])}): ${str(e["text"])}`;
    case "answer":
      return `${by} answered your question q${str(e["question"])}: ${str(e["text"])}`;
    case "mention":
      return `${by} mentioned you: ${str(e["text"])}`;
    case "task":
      return eventLine(e);
    case "claim":
      return `${by} claimed ${((e["paths"] as string[] | undefined) ?? []).join(", ")}, over your paths.`;
    case "joined":
      return `${by} joined.`;
    case "access":
    case "access_given":
      return `Squeak: ${str(e["text"])}`;
    case "paused":
      return eventLine({ ...e, kind: "paused" });
    default:
      return eventLine(e);
  }
}

export function warningLine(w: Warning): string {
  if (w.kind === "overlap") {
    const claim = ([] as string[]).concat(w.claim ?? []).join(", ");
    return `${duckLabel(w.duck)} claimed ${claim}, which covers ${w.path ?? "these paths"}. Agree in the Room before you change it.`;
  }
  if (w.kind === "paused") return "Ducks are paused after 8 wake-ups in a row. A person needs to say something.";
  return `Warning: ${w.kind}`;
}

export function taskNumber(text: string | undefined): number {
  const n = Number((text ?? "").replace(/^#/, ""));
  if (!Number.isInteger(n) || n < 1) {
    throw new CliError(
      `"${text ?? ""}" isn't a Task number.`,
      "Use the number from `squeak task list`, like 3 or #3.",
      "bad_task",
    );
  }
  return n;
}

/** The `Next:` for any warning that another Duck holds paths you are about to change. */
export const OVERLAP_NEXT = 'squeak say "@name ..."; more: squeak guide overlap';
