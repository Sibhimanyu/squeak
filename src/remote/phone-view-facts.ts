// Reads what one chat's row needs from the daemon's readers (its last message, steps, question, background work, failure,
// the newest thing typed), each once per change of the chat's activity. These are the only reads of the phone view that
// are per chat and cached; the pure builder (phone-view.ts) is handed their results. Must not shape the view itself.
import type { ParsedChoices } from "../fleet/choices.js";
import { parseChoices } from "../fleet/choices.js";
import type { PhoneNativeRequest } from "../fleet/native-phone.js";
import type { QuestionPrompt } from "../fleet/pending-question.js";
import type { FleetSession } from "../fleet/types.js";
import { logger } from "../utils/logger.js";
import type { PhoneBackgroundTask, RemoteBridgeDependencies } from "./remote-bridge.js";

/** A pending question as the phone gets it: its prompts, or (for ExitPlanMode) the plan's text. */
export type PhoneQuestion = { toolUseId: string; questions: QuestionPrompt[]; plan?: string };

/** What the phone gets of a turn: no timestamps, fewer and shorter steps. */
export interface PhoneActivity {
  total: number;
  steps: Array<{ kind: string; text: string }>;
}

export const MESSAGE_MAX_CHARS = 8_000;
/** An errored row's reason: one or two lines on the phone. */
const FAILURE_MAX_CHARS = 200;
export const LAST_USER_CHARS = 200;
/**
 * The phone gets less of a turn than the Mac window does: what leaves the Mac
 * is only what the phone must render (docs/remote-channel.md), so the newest
 * few steps, each clipped, and only while the session works.
 */
const PHONE_ACTIVITY_STEPS = 6;
const PHONE_ACTIVITY_STEP_CHARS = 200;

export class PhoneSessionReader {
  private readonly nativeRequestCache = new Map<string, PhoneNativeRequest | null>();
  private readonly messageCache = new Map<string, { text: string | null; choices: ParsedChoices | null }>();
  private readonly failureCache = new Map<string, string | null>();
  private readonly activityCache = new Map<string, PhoneActivity | null>();
  private readonly questionCache = new Map<string, PhoneQuestion | null>();
  private readonly lastUserCache = new Map<string, { text: string; at: string | null } | null>();

  constructor(private readonly deps: RemoteBridgeDependencies) {}

  /** The open request's display fields, read once per request id (the request never changes once asked). */
  nativeRequestView(session: FleetSession): { nativeRequest?: PhoneNativeRequest } {
    const request = session.nativeRequest;
    const native = this.deps.native;
    if (!request || !native || !session.sourceId) {
      return {};
    }
    const cached = this.nativeRequestCache.get(request.id);
    if (cached !== undefined) {
      return cached ? { nativeRequest: cached } : {};
    }
    let value: PhoneNativeRequest | null = null;
    try {
      value = native.detail(session.sourceId, request);
    } catch (error) {
      logger.debug("could not read a native request", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (this.nativeRequestCache.size > 100) {
      this.nativeRequestCache.clear();
    }
    this.nativeRequestCache.set(request.id, value);
    return value ? { nativeRequest: value } : {};
  }

  /** Read once per change: the key moves with the session's activity. */
  questionFor(session: FleetSession): PhoneQuestion | null {
    const read = this.deps.question;
    if (!read) {
      return null;
    }
    const key = `${session.key}|${session.lastActivityAt}`;
    if (this.questionCache.has(key)) {
      return this.questionCache.get(key) ?? null;
    }
    let value: PhoneQuestion | null = null;
    try {
      const found = read(session);
      // toolUseId lets the phone answer exactly this question (kind "answer"); a plan carries its text.
      value = found
        ? { toolUseId: found.toolUseId, questions: found.questions, ...(found.plan ? { plan: found.plan } : {}) }
        : null;
    } catch (error) {
      logger.debug("could not read a pending question", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (this.questionCache.size > 100) {
      this.questionCache.clear();
    }
    this.questionCache.set(key, value);
    return value;
  }

  /** Read once per step: the key moves with the session's activity. */
  backgroundFor(session: FleetSession): { background?: PhoneBackgroundTask[] } {
    if (session.state !== "working" || !this.deps.background) return {};
    try {
      const tasks = this.deps.background(session);
      if (tasks.length === 0) return {};
      return {
        background: tasks.map((task) => ({
          id: task.id,
          kind: task.kind,
          label: task.label,
          status: task.status,
          ...(task.background ? { background: true } : {}),
          ...(task.startedAt ? { startedAt: task.startedAt } : {}),
          ...(task.endedAt ? { endedAt: task.endedAt } : {}),
          ...(task.summary ? { summary: task.summary } : {}),
          ...(task.agentId ? { agentId: task.agentId } : {}),
          ...(task.hasSteps ? { hasSteps: true as const } : {}),
        })),
      };
    } catch (error) {
      logger.debug("could not read background work for the phone", {
        error: error instanceof Error ? error.message : String(error),
      });
      return {};
    }
  }

  activityFor(session: FleetSession): PhoneActivity | null {
    const read = this.deps.activity;
    if (!read) {
      return null;
    }
    const key = `${session.key}|${session.lastActivityAt}`;
    if (this.activityCache.has(key)) {
      return this.activityCache.get(key) ?? null;
    }
    let value: PhoneActivity | null = null;
    try {
      const activity = read(session);
      if (activity && activity.steps.length > 0) {
        value = {
          total: activity.total,
          steps: activity.steps.slice(-PHONE_ACTIVITY_STEPS).map((step) => ({
            kind: step.kind,
            text:
              step.text.length > PHONE_ACTIVITY_STEP_CHARS
                ? `${step.text.slice(0, PHONE_ACTIVITY_STEP_CHARS - 1).trimEnd()}…`
                : step.text,
          })),
        };
      }
    } catch (error) {
      logger.debug("could not read activity for the phone", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (this.activityCache.size > 200) {
      this.activityCache.clear();
    }
    this.activityCache.set(key, value);
    return value;
  }

  failure(sessionId: string, activity: string): string | null {
    const key = `${sessionId}|${activity}`;
    if (this.failureCache.has(key)) {
      return this.failureCache.get(key) ?? null;
    }
    const full = this.deps.replier.lastTurnError?.(sessionId) ?? null;
    const value = full && full.length > FAILURE_MAX_CHARS ? `${full.slice(0, FAILURE_MAX_CHARS)}…` : full;
    if (this.failureCache.size > 200) {
      this.failureCache.clear();
    }
    this.failureCache.set(key, value);
    return value;
  }

  /** `{ lastUser }` for a chat, read once per change of its activity; nothing when it can't be read or has none. */
  lastUserFor(sessionId: string, activity: string): { lastUser?: { text: string; at: string | null } } {
    const read = this.deps.replier.transcript;
    if (!read) {
      return {};
    }
    const key = `${sessionId}|${activity}`;
    let value = this.lastUserCache.get(key);
    if (value === undefined) {
      value = null;
      try {
        const messages = read.call(this.deps.replier, sessionId, 4).messages;
        const user = [...messages].reverse().find((message) => message.role === "user");
        if (user) {
          value = {
            text:
              user.text.length > LAST_USER_CHARS ? `${user.text.slice(0, LAST_USER_CHARS - 1).trimEnd()}…` : user.text,
            at: user.at,
          };
        }
      } catch {
        value = null;
      }
      if (this.lastUserCache.size > 200) {
        this.lastUserCache.clear();
      }
      this.lastUserCache.set(key, value);
    }
    return value ? { lastUser: value } : {};
  }

  message(sessionId: string, activity: string): { text: string | null; choices: ParsedChoices | null } {
    const key = `${sessionId}|${activity}`;
    const cached = this.messageCache.get(key);
    if (cached) {
      return cached;
    }
    const full = this.deps.replier.lastTurnText(sessionId);
    const text = full && full.length > MESSAGE_MAX_CHARS ? `${full.slice(0, MESSAGE_MAX_CHARS)}…` : full;
    const value = { text, choices: parseChoices(full, { prose: true }) };
    if (this.messageCache.size > 200) {
      this.messageCache.clear();
    }
    this.messageCache.set(key, value);
    return value;
  }
}
