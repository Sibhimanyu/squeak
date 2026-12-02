// Owns what each person chose to be notified about (`notification-choices.json` in the support dir; spec 19.14) and the
// rule that maps a notice to a choice. Must not touch the store's schema, make a notice or change what one says: a choice
// that is off means no notice, never a different one.
import fs from "node:fs";
import path from "node:path";
import { flag } from "../squeak/flags.js";
import { writeJsonAtomic } from "../utils/json-file.js";
import { LOCAL_PERSON } from "./memory-seen.js";

export const NOTIFICATION_CHOICE_KEYS = ["mentions", "needsYou", "myTasksFinishing", "anyTaskFinishing"] as const;
export type NotificationChoiceKey = (typeof NOTIFICATION_CHOICE_KEYS)[number];
export type NotificationChoices = Record<NotificationChoiceKey, boolean>;

/** Spec 19: mentions, Needs you and my Tasks finishing are on; any Task finishing is off. */
export const DEFAULT_NOTIFICATION_CHOICES: NotificationChoices = {
  mentions: true,
  needsYou: true,
  myTasksFinishing: true,
  anyTaskFinishing: false,
};

/** The three kinds of notice the daemon decides: an @mention, a chat that needs you, a chat that finished. */
export type NoticeClass = "mention" | "needs-you" | "finished";

/** A bad choices body; the route answers 400 with the message. */
export class NotificationChoicesError extends Error {}

/**
 * Whether a person with these choices gets a notice of this class. `finished` is a Task of this Mac's person finishing,
 * so it needs "my Tasks" or "any Task" (the daemon sees no one else's Tasks finish; "any" only widens it once it does).
 */
export function noticeWanted(choices: NotificationChoices, kind: NoticeClass): boolean {
  if (kind === "mention") return choices.mentions;
  if (kind === "needs-you") return choices.needsYou;
  return choices.myTasksFinishing || choices.anyTaskFinishing;
}

/** Checks a patch: an object whose keys are all known and whose values are all booleans. */
export function parseChoicesPatch(body: unknown): Partial<NotificationChoices> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new NotificationChoicesError("body must be an object of booleans");
  }
  const patch: Partial<NotificationChoices> = {};
  for (const [key, value] of Object.entries(body)) {
    if (!(NOTIFICATION_CHOICE_KEYS as readonly string[]).includes(key)) {
      throw new NotificationChoicesError(`unknown choice: ${key}`);
    }
    if (typeof value !== "boolean") throw new NotificationChoicesError(`${key} must be true or false`);
    patch[key as NotificationChoiceKey] = value;
  }
  return patch;
}

type ChoicesFile = Record<string, Partial<NotificationChoices>>;

export class NotificationChoicesStore {
  private readonly file: string;

  constructor(supportDir: string) {
    this.file = path.join(supportDir, "notification-choices.json");
  }

  private read(): ChoicesFile {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as unknown;
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as ChoicesFile) : {};
    } catch {
      return {};
    }
  }

  /** The person's choices over the defaults; a missing or damaged file gives the defaults. */
  get(person: string = LOCAL_PERSON): NotificationChoices {
    const saved = this.read()[person];
    const out = { ...DEFAULT_NOTIFICATION_CHOICES };
    if (typeof saved !== "object" || saved === null) return out;
    for (const key of NOTIFICATION_CHOICE_KEYS) if (typeof saved[key] === "boolean") out[key] = saved[key];
    return out;
  }

  /** Applies a validated patch and returns the person's choices. */
  set(body: unknown, person: string = LOCAL_PERSON): NotificationChoices {
    const patch = parseChoicesPatch(body);
    const next = { ...this.get(person), ...patch };
    const all = this.read();
    all[person] = next;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeJsonAtomic(this.file, all, { mode: 0o600 });
    return next;
  }

  /** What the notice makers read: the person's choices, or null (nothing filtered) while the flag is off. */
  active(person: string = LOCAL_PERSON): NotificationChoices | null {
    return flag("notificationChoices") ? this.get(person) : null;
  }
}
