// The Task suggester: one deep module that judges a Room conversation, not each message. After people stop posting for a
// pause (or at once on a clear order) it asks the model one question, "has this conversation landed on something to do?",
// and keeps at most ONE live Suggestion per Pond conversation: continued discussion revises the same Suggestion
// (version + 1) instead of making new cards. A Suggestion is not a Task until a person confirms it; this module only
// talks to the Task side through ports (propose / revise, and a read of what stands), so it is testable alone.
//
// Conversation: the Room messages since the previous Task (untaken Suggestions do not count), at most 2 h old, at most 60
// (`conversation` port; the wiring reads them with `discussionFor`).
//
// Drop rule (deterministic): after a Suggestion is dropped, the Pond stays quiet on that topic until BOTH hold: a person
// has posted after the drop, AND the model's new answer differs from the dropped one (word overlap of the two texts,
// Jaccard on `tokens`, below DROP_SAME_TOPIC). Same topic again = still quiet; a different request = a new Suggestion.

import { logger } from "../utils/logger.js";
import { TITLE_TIMEOUT_MS } from "./auto-title.js";
import { looksImperative, parseSuggestion, SUGGEST_SYSTEM, taskTitle, tokens, wordCount } from "./room-task-text.js";
import { carriedAuthors, MIN_WORDS, TASK_CHECK_PER_HOUR, type CarriedAuthor } from "./room-task-types.js";

/** Quiet time after the last person post before the conversation is checked. */
export const SUGGEST_QUIET_MS = 20_000;
/** A new answer whose words overlap a dropped Suggestion's this much or more is the same topic. */
export const DROP_SAME_TOPIC = 0.5;

export interface SuggesterMessage {
  id: string;
  /** The author's display name as the Room has it ("You" for the owner is a surface concern). */
  author: string;
  authorKind: "person" | "agent";
  /** The Pond owner wrote it (from the Room post's author id, never from the name). */
  byOwner?: true;
  text: string;
  at: number;
}

/** Where the Suggestion goes, as the Task side's routing picked it: an existing Duck by name, or a new one. */
export type GoesTo = { kind: "existing"; duckName: string } | { kind: "new" };

export interface Suggestion {
  /** Starts at 1; each revision adds one. */
  version: number;
  title: string;
  text: string;
  /** The messages that make it up, oldest first. */
  carried: string[];
  carries: { count: number; from: CarriedAuthor[] };
  goesTo?: GoesTo;
}

/** A Suggestion as the Task side holds it. */
export interface StandingSuggestion {
  id: string;
  /** The Room message the card hangs on (what a take-up names). */
  anchorId: string;
  suggestion: Suggestion;
  /** `open`: waiting for a person. `dropped`: a person dropped it (`droppedAt`). A taken one is a Task and is not listed. */
  status: "open" | "dropped";
  droppedAt?: number;
}

export interface SuggesterPorts {
  enabled(): boolean;
  now(): number;
  /** Runs `fn` after `ms`; returns the cancel. */
  schedule(fn: () => void, ms: number): () => void;
  /** One model call (the same plumbing as the title call). */
  ask(input: { prompt: string; system: string; signal: AbortSignal }): Promise<string>;
  /** The Pond's conversation now (see the header), oldest first. */
  conversation(pondId: string): SuggesterMessage[];
  /** The Suggestions of this conversation: the open one and any dropped. */
  standing(pondId: string): StandingSuggestion[];
  /** "(+2 images)" for a message with attachments, or "". Optional. */
  attachmentNote?(messageId: string): string;
  /** The routing pick for this text (the decider, rules only). Optional: the Suggestion then has no `goesTo`. */
  pick?(pondId: string, text: string): Promise<GoesTo | null>;
  /** Makes the Suggestion's card on `anchorId` (a `proposed` Task); returns its id. */
  propose(pondId: string, anchorId: string, s: Suggestion): string;
  /** The conversation moved: the same card is updated. */
  revise(id: string, s: Suggestion): void;
  timeoutMs?: number;
  quietMs?: number;
}

export interface SuggesterPost {
  id: string;
  projectId: string;
  text: string;
}

const GREETING =
  /^(?:hi|hii|hello|hey|yo|thanks|thank you|thx|ty|ok|okay|k|cool|nice|great|lol|gm|good (?:morning|evening|night))\b/i;

/** Small talk and bare acknowledgements: never work by themselves. */
function smallTalk(text: string): boolean {
  const t = text.trim();
  return GREETING.test(t) && wordCount(t) <= 5 && !looksImperative(t);
}

/** A question put to people ("who owns this?") is not work; an imperative that ends in "?" ("can you fix it?") still is. */
function askedOfPeople(text: string): boolean {
  return /\?\s*$/.test(text.trim()) && !looksImperative(text);
}

/** A message that could be part of a request. */
function couldBeWork(m: SuggesterMessage): boolean {
  if (m.authorKind !== "person") return false;
  if (smallTalk(m.text) || askedOfPeople(m.text)) return false;
  return wordCount(m.text) >= MIN_WORDS || looksImperative(m.text);
}

/** A clear order needs no pause: "write a text file called notes". */
export function clearOrder(text: string): boolean {
  const t = text.trim();
  return looksImperative(t) && wordCount(t) >= MIN_WORDS && !/\?\s*$/.test(t);
}

function overlap(a: string, b: string): number {
  const x = tokens(a);
  const y = tokens(b);
  if (x.size === 0 || y.size === 0) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}

export class TaskSuggester {
  private readonly timers = new Map<string, () => void>();
  private readonly running = new Set<string>();
  private readonly again = new Set<string>();
  /** The conversation's shape the last check saw, so an unchanged conversation is never asked about twice. */
  private readonly seen = new Map<string, string>();
  private readonly checks = new Map<string, number[]>();
  private readonly inflight = new Set<Promise<void>>();

  constructor(private readonly p: SuggesterPorts) {}

  /** A person posted in the Room (a plain message the Conversation's table gave no route). Never throws. */
  onPost(post: SuggesterPost): void {
    try {
      if (!this.p.enabled()) return;
      const pond = post.projectId;
      this.timers.get(pond)?.();
      this.timers.delete(pond);
      if (clearOrder(post.text)) this.start(pond);
      else this.arm(pond);
    } catch (error) {
      logger.warn("task suggester post failed", { error: String(error) });
    }
  }

  /** Resolves when the checks so far are done (tests). */
  idle(): Promise<void> {
    return Promise.all([...this.inflight]).then(() => undefined);
  }

  /** Stops the pending pauses. */
  stop(): void {
    for (const cancel of this.timers.values()) cancel();
    this.timers.clear();
  }

  private arm(pond: string): void {
    this.timers.set(
      pond,
      this.p.schedule(() => {
        this.timers.delete(pond);
        this.start(pond);
      }, this.p.quietMs ?? SUGGEST_QUIET_MS),
    );
  }

  private start(pond: string): void {
    // One check at a time per Pond: people who post while it runs get another pause after it.
    if (this.running.has(pond)) {
      this.again.add(pond);
      return;
    }
    this.running.add(pond);
    const run: Promise<void> = this.check(pond)
      .catch((error) => logger.warn("task suggester check failed", { error: String(error) }))
      .finally(() => {
        this.running.delete(pond);
        this.inflight.delete(run);
        if (this.again.delete(pond)) this.arm(pond);
      });
    this.inflight.add(run);
  }

  private prompt(msgs: SuggesterMessage[]): string {
    const lines = msgs.map(
      (m, i) =>
        `${i + 1}. ${m.author}${m.authorKind === "agent" ? " (agent)" : ""}: ${m.text.replace(/\s+/g, " ").trim().slice(0, 600)}${this.p.attachmentNote?.(m.id) ?? ""}`,
    );
    return `Discussion:\n${lines.join("\n")}\n\nJSON:`;
  }

  private async check(pond: string): Promise<void> {
    const msgs = this.p.conversation(pond);
    if (!msgs.some(couldBeWork)) return;
    const standing = this.p.standing(pond);
    const open = standing.find((s) => s.status === "open");
    const dropped = standing
      .filter((s) => s.status === "dropped")
      .sort((a, b) => (b.droppedAt ?? 0) - (a.droppedAt ?? 0))[0];
    const shape = msgs.map((m) => m.id).join(",");
    if (this.seen.get(pond) === shape) return;
    // After a drop, nothing is asked until a person has said something new.
    if (!open && dropped && !msgs.some((m) => m.authorKind === "person" && m.at > (dropped.droppedAt ?? 0))) return;
    const now = this.p.now();
    const recent = (this.checks.get(pond) ?? []).filter((t) => t > now - 3_600_000);
    this.checks.set(pond, recent);
    if (recent.length >= TASK_CHECK_PER_HOUR) return;
    recent.push(now);
    this.seen.set(pond, shape);

    const answer = await this.askModel(this.prompt(msgs));
    if (!answer?.task) return;
    // The conversation may have moved on (a Task was made) while the call ran: the answer is stale.
    if (this.p.conversation(pond)[0]?.id !== msgs[0]!.id) return;
    const carried = answer.carries.map((n) => msgs[n - 1]).filter((m): m is SuggesterMessage => !!m);
    const cited = carried.length > 0 ? carried : [msgs[msgs.length - 1]!];
    const text = (answer.text || cited.map((m) => m.text).join(" ")).replace(/\s+/g, " ").trim().slice(0, 500);
    const title = (answer.title ? taskTitle(answer.title) : taskTitle(text)) || "New task";
    if (!open && dropped && overlap(text, dropped.suggestion.text) >= DROP_SAME_TOPIC) return;

    const current = this.p.standing(pond).find((s) => s.status === "open");
    const goesTo = (await this.p.pick?.(pond, text).catch(() => null)) ?? undefined;
    const carriedIds = cited.map((m) => m.id);
    const next: Suggestion = {
      version: (current?.suggestion.version ?? 0) + 1,
      title,
      text,
      carried: carriedIds,
      carries: { count: cited.length, from: carriedAuthors(cited) },
      ...(goesTo ? { goesTo } : {}),
    };
    if (current) {
      const was = current.suggestion;
      if (was.text === text && was.title === title && was.carried.join() === carriedIds.join()) return;
      this.p.revise(current.id, next);
    } else {
      this.p.propose(pond, cited[cited.length - 1]!.id, next);
    }
  }

  private async askModel(prompt: string): Promise<ReturnType<typeof parseSuggestion>> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.p.timeoutMs ?? TITLE_TIMEOUT_MS);
    try {
      const timedOut = new Promise<never>((_, reject) =>
        abort.signal.addEventListener("abort", () => reject(new Error("suggestion check timed out")), { once: true }),
      );
      const raw = await Promise.race([this.p.ask({ prompt, system: SUGGEST_SYSTEM, signal: abort.signal }), timedOut]);
      return parseSuggestion(raw);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
