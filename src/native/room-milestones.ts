import { ROOM_CARD_LIMITS, type RoomCard, type RoomCardStatus } from "../shared/pond-documents.js";
import type { TaskMilestoneCard } from "../shared/room-documents.js";
import { check } from "./room-voice.js";

/**
 * Milestones (spec 29): what Squeak notices a Duck did, from what happens and not from the Duck remembering to post.
 * A plan step done, a pull request merged, a push to the default branch, a release. Pure: no I/O, no clock.
 */

export type Milestone = { kind: "merge"; pr?: string } | { kind: "push" } | { kind: "release"; tag: string };

/** A shell command split into its simple commands (`a && b; c | d`), each as words without quotes. */
export function commandWords(command: string): string[][] {
  return command
    .split(/&&|\|\||;|\||\n/)
    .map((part) =>
      part
        .split(/\s+/)
        .map((w) => w.replace(/^["'`(]+|["'`)]+$/g, ""))
        .filter(Boolean),
    )
    .filter((words) => words.length > 0);
}

const looksLikeVersion = (name: string): boolean => /^v?\d+(?:\.\d+)+(?:[-+.\w]*)$/.test(name);

/** Flags of `git tag` that take a value, so the value is not mistaken for the tag. */
const TAG_VALUE_FLAGS = new Set(["-m", "-F", "-u", "--message", "--file", "--local-user", "-c", "--cleanup"]);

function milestoneOfWords(words: string[], defaultBranch: string): Milestone | null {
  const at = (...seq: string[]): number => words.findIndex((_, i) => seq.every((w, j) => words[i + j] === w));
  const pr = at("gh", "pr", "merge");
  if (pr >= 0) {
    const rest = words.slice(pr + 3);
    // `--auto` only queues the merge for later: nothing has merged yet.
    if (rest.includes("--auto")) return null;
    const ref = rest.find((w) => !w.startsWith("-"));
    const number = ref?.match(/^#?(\d+)$/)?.[1] ?? ref?.match(/\/pull\/(\d+)/)?.[1];
    return number ? { kind: "merge", pr: number } : { kind: "merge" };
  }
  const release = at("gh", "release", "create");
  if (release >= 0) {
    const tag = words.slice(release + 3).find((w) => !w.startsWith("-"));
    return tag ? { kind: "release", tag } : null;
  }
  const git = words.indexOf("git");
  if (git < 0) return null;
  const sub = words.findIndex((w, i) => i > git && (w === "push" || w === "tag"));
  if (sub < 0) return null;
  if (words[sub] === "tag") {
    const rest = words.slice(sub + 1);
    if (rest.some((w) => ["-d", "-l", "-v", "--delete", "--list", "--verify"].includes(w))) return null;
    let tag: string | undefined;
    for (let i = 0; i < rest.length; i++) {
      const w = rest[i]!;
      if (TAG_VALUE_FLAGS.has(w)) i++;
      else if (!w.startsWith("-")) {
        tag = w;
        break;
      }
    }
    return tag && looksLikeVersion(tag) ? { kind: "release", tag } : null;
  }
  const rest = words.slice(sub + 1);
  if (rest.includes("--delete") || rest.includes("-d") || rest.includes("--dry-run") || rest.includes("-n"))
    return null;
  const refspecs = rest.filter((w) => !w.startsWith("-")).slice(1); // the first word is the remote
  for (const spec of refspecs) {
    const target = (spec.includes(":") ? spec.slice(spec.lastIndexOf(":") + 1) : spec)
      .replace(/^\+/, "")
      .replace(/^refs\/(?:heads|tags)\//, "");
    if (looksLikeVersion(target) || spec.startsWith("refs/tags/")) return { kind: "release", tag: target };
    if (target === defaultBranch) return { kind: "push" };
  }
  return null;
}

/** The Milestones one shell command makes (a chain such as `git tag v1 && git push origin v1` makes one release). */
export function milestonesOfCommand(command: string, defaultBranch: string): Milestone[] {
  const out: Milestone[] = [];
  for (const words of commandWords(command)) {
    const m = milestoneOfWords(words, defaultBranch);
    if (m && !out.some((x) => milestoneKey(x) === milestoneKey(m))) out.push(m);
  }
  return out;
}

/** Two Milestones with one key are one: a tag made and then pushed is one release. */
export function milestoneKey(m: Milestone): string {
  return m.kind === "merge" ? `merge:${m.pr ?? ""}` : m.kind === "release" ? `release:${m.tag}` : "push";
}

/** Milestones of a kind that can happen more than once under the same key (a push). Each shows once per command. */
export const isRepeatable = (m: Milestone): boolean => m.kind === "push" || (m.kind === "merge" && !m.pr);

/** The fixed wording of a Milestone, plain words (the fallback when no model words it). */
export function milestoneLine(m: Milestone): string {
  switch (m.kind) {
    case "merge":
      return m.pr ? `Pull request #${m.pr} is merged` : "A pull request is merged";
    case "push":
      return "New work reached the main version";
    case "release":
      return `Version ${m.tag.replace(/^v/i, "")} is released`;
  }
}

const GENERIC_STEP = "A step of the plan is done";

/** A plan step done, in one short line a non-engineer can read (a label that reads like code gets the generic one). */
export function stepLine(label: string): string {
  const flat = label
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!?]+$/, "");
  if (!flat) return GENERIC_STEP;
  const text = `Done: ${flat}`;
  const chars = [...text];
  const clipped =
    chars.length > ROOM_CARD_LIMITS.point
      ? `${chars
          .slice(0, ROOM_CARD_LIMITS.point - 1)
          .join("")
          .trimEnd()}…`
      : text;
  return check(clipped).ok ? clipped : GENERIC_STEP;
}

/** A headline from the work (the person's request): one short line, or `fallback` when it reads like code. */
export function headlineOf(request: string, fallback: string): string {
  const first = request
    .split(/\r?\n/)
    .find((l) => l.trim())
    ?.replace(/\s+/g, " ")
    .trim();
  if (!first) return fallback;
  const chars = [...first];
  const text =
    chars.length > ROOM_CARD_LIMITS.headline
      ? `${chars
          .slice(0, ROOM_CARD_LIMITS.headline - 1)
          .join("")
          .trimEnd()}…`
      : first;
  return check(text).ok ? text : fallback;
}

/** A model's one-line wording of a Milestone, kept only when it is one short checked line. */
export function usableLine(text: string | null | undefined): string | null {
  const flat = text
    ?.replace(/\s+/g, " ")
    .trim()
    .replace(/^[-*•]\s+/, "");
  if (!flat || [...flat].length > ROOM_CARD_LIMITS.point || !check(flat).ok) return null;
  return flat;
}

/** Plans are the same plan when they share the first step, or half of the shorter one's steps. */
export function samePlan(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  if (a[0] === b[0]) return true;
  const shared = a.filter((x) => b.includes(x)).length;
  return shared * 2 >= Math.min(a.length, b.length);
}

export interface CardParts {
  headline: string;
  status: RoomCardStatus;
  /** Every Milestone so far, oldest first. */
  milestones: string[];
  /** The step still open ("Next: ..."), when the work has a plan with one. */
  next?: string;
}

/**
 * The card for a piece of work: the newest Milestones (at most four points in all, the open step taking one), older ones
 * folded into Details. `readRoomCard` refuses more than four points, so Next costs a Milestone's place.
 */
export function cardOf(p: CardParts): RoomCard {
  const room = ROOM_CARD_LIMITS.points - (p.next ? 1 : 0);
  const shown = p.milestones.slice(-room);
  const points = [...shown, ...(p.next ? [p.next] : [])];
  const card: RoomCard = { headline: p.headline, status: p.status, points };
  if (p.milestones.length > shown.length) {
    // Details is capped: the newest lines that fit.
    let details = "";
    for (const line of [...p.milestones].reverse()) {
      const next = details ? `${line}\n${details}` : line;
      if ([...next].length > ROOM_CARD_LIMITS.details) break;
      details = next;
    }
    card.details = details;
  }
  return card;
}

/** A Task card's Milestones as it draws them (spec 29): the same rule as a Room card, so one function (`cardOf`) decides it. */
export function taskMilestoneCard(milestones: string[], next?: string): TaskMilestoneCard | undefined {
  if (milestones.length === 0) return undefined;
  const { points, details } = cardOf({
    headline: "Task",
    status: "In progress",
    milestones,
    ...(next ? { next } : {}),
  });
  return { points, ...(details ? { details } : {}) };
}

/** "Next: ..." for an open plan step; a step that reads like code is named plainly. */
export function nextLine(label: string): string {
  const flat = label
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!?]+$/, "");
  const text = `Next: ${flat}`;
  const chars = [...text];
  const clipped =
    chars.length > ROOM_CARD_LIMITS.point
      ? `${chars
          .slice(0, ROOM_CARD_LIMITS.point - 1)
          .join("")
          .trimEnd()}…`
      : text;
  return flat && check(clipped).ok ? clipped : "Next: the next step of the plan";
}
