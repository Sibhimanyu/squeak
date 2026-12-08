import { logger } from "../utils/logger.js";
import type { CliqAnyButton } from "./client.js";
import type { CliqLinks } from "./cliq-links.js";

/**
 * "Connect Squeak" in Cliq (docs/cliq.md, "Linking people"): the bot's side of making a Cliq user one Squeak account.
 * The bot DMs a card whose button opens the relay's confirm page (a single-use five-minute link, never a code to type),
 * and after the person pressed Link asks in the same DM "Was this you? Yes / No". Only that Cliq user's Yes links.
 * Never in a channel: the link is private to the one person it was made for.
 */

/** A Cliq user, as the handlers' signed record names them. */
export interface CliqPerson {
  cliqUserId: string;
  orgId: string;
  name: string;
}

export interface ConnectDeps {
  links: Pick<CliqLinks, "ticket" | "status" | "confirm" | "unlinkFromCliq">;
  /** Sends one private message (with buttons) to one Cliq user, as the bot. */
  dm(userId: string, text: string, buttons?: CliqAnyButton[]): Promise<void>;
  /** The Cliq function the bot's buttons run (`squeakbutton`). */
  buttonFunction: { name: string; owner: string };
  now?: () => number;
  /** Waits between status checks; tests pass an instant one. */
  sleep?: (ms: number) => Promise<void>;
  /** Stops a test's watcher loops. */
  pollMs?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const TICKET_MS = 5 * 60 * 1000;
const POLL_MS = 4000;
const OPEN_MAX = 200;
const NUDGED_MAX = 2000;

export const NEEDS_NEW_HANDLERS =
  "I need the newer Cliq handlers to do that. Ask the owner to paste them again in Squeak, Settings, Zoho Cliq.";

type Command = "connect" | "unlink";

/** What a message to the bot asks for: "connect", "/squeak connect", "unlink", "/squeak unlink-me". Anything else: null. */
export function connectCommand(body: string): Command | null {
  const text = body
    .trim()
    .toLowerCase()
    .replace(/^\/+/, "")
    .replace(/^squeak\s+/, "");
  if (text === "connect") return "connect";
  if (text === "unlink-me" || text === "unlink me" || text === "unlink") return "unlink";
  return null;
}

/** The answer buttons' keys: `link:yes:<nonce>`. */
export const LINK_ANSWER = /^link:(yes|no):([A-Za-z0-9_-]{32})$/;

interface Open {
  cliqUserId: string;
  orgId: string;
  name: string;
  email?: string;
  asked: boolean;
  at: number;
}

export class CliqConnect {
  private readonly open = new Map<string, Open>();
  /** Who was offered Connect after speaking in a channel, and on which day: once a person per day. */
  private readonly nudged = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly d: ConnectDeps) {
    this.now = d.now ?? Date.now;
  }

  private button(label: string, key: string): CliqAnyButton {
    return { label, key, function: this.d.buttonFunction };
  }

  /** One plain private message to a person; a failure is logged. */
  async say(userId: string, text: string): Promise<void> {
    await this.d.dm(userId, text).catch((error) => logger.warn("cliq dm failed", { error: String(error) }));
  }

  /** The Connect card to this person's DM. Never throws: a failure is logged, the person can type `connect`. */
  async offer(person: CliqPerson): Promise<void> {
    try {
      const { nonce, url } = await this.d.links.ticket(person);
      this.remember(nonce, { ...person, asked: false, at: this.now() });
      await this.d.dm(
        person.cliqUserId,
        "Connect Squeak to your account to post in this Room from Cliq. The link works once and for five minutes.",
        [{ label: "Connect Squeak", url }],
      );
      void this.watch(nonce);
    } catch (error) {
      logger.warn("cliq connect offer failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  /**
   * Someone who is not linked spoke in a mirrored channel: offer Connect, but only once a day per person, and never
   * to a person who already has a card open.
   */
  async nudge(person: CliqPerson): Promise<void> {
    const key = `${person.orgId}:${person.cliqUserId}`;
    const day = Math.floor(this.now() / DAY_MS);
    if (this.nudged.get(key) === day) return;
    for (const o of this.open.values()) if (o.cliqUserId === person.cliqUserId && this.now() - o.at < TICKET_MS) return;
    this.nudged.set(key, day);
    if (this.nudged.size > NUDGED_MAX) this.nudged.delete(this.nudged.keys().next().value as string);
    await this.offer(person);
  }

  /** `unlink` typed to the bot: that Cliq user's own link goes (the relay checks it was made through this Mac). */
  async unlink(person: CliqPerson): Promise<void> {
    try {
      const gone = await this.d.links.unlinkFromCliq({ orgId: person.orgId, cliqUserId: person.cliqUserId });
      await this.d.dm(
        person.cliqUserId,
        gone ? "Disconnected. Type connect to link again." : "Squeak had no link for you.",
      );
    } catch (error) {
      logger.warn("cliq unlink failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** The Yes/No button: only the Cliq user the card was made for is heard; the relay checks it again. */
  async answer(arg: string, cliqUserId: string): Promise<void> {
    const m = LINK_ANSWER.exec(arg);
    if (!m) return;
    const nonce = m[2]!;
    const entry = this.open.get(nonce);
    if (!entry || entry.cliqUserId !== cliqUserId || this.now() - entry.at > TICKET_MS * 2) {
      logger.warn("cliq link answer ignored");
      return;
    }
    this.open.delete(nonce);
    try {
      const r = await this.d.links.confirm(nonce, cliqUserId, m[1] as "yes" | "no");
      await this.d.dm(
        cliqUserId,
        m[1] === "no"
          ? "Cancelled. Nothing was linked."
          : r.linked
            ? `Connected${entry.email ? ` as ${entry.email}` : ""}. You can post in the Room from Cliq now.`
            : "That did not link. Type connect to try again.",
      );
    } catch {
      await this.d.dm(cliqUserId, "That link expired. Type connect to try again.").catch(() => undefined);
    }
  }

  private remember(nonce: string, entry: Open): void {
    this.open.set(nonce, entry);
    if (this.open.size > OPEN_MAX) this.open.delete(this.open.keys().next().value as string);
  }

  /** Until the person presses Link on the page (or the ticket runs out), then asks in Cliq whether it was them. */
  private async watch(nonce: string): Promise<void> {
    const sleep = this.d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const gap = this.d.pollMs ?? POLL_MS;
    const entry = this.open.get(nonce);
    if (!entry) return;
    while (this.now() - entry.at < TICKET_MS + gap && this.open.get(nonce) === entry) {
      await sleep(gap);
      let status;
      try {
        status = await this.d.links.status(nonce);
      } catch {
        continue;
      }
      if (status.state === "gone") {
        // Spent or expired with no Yes asked: nothing is left to answer.
        if (!entry.asked) this.open.delete(nonce);
        return;
      }
      if (status.state === "pending" && !entry.asked && status.cliqUserId === entry.cliqUserId) {
        entry.asked = true;
        entry.email = status.email;
        await this.d
          .dm(entry.cliqUserId, `Did you just connect Squeak as ${status.email}?`, [
            this.button("Yes", `link:yes:${nonce}`),
            this.button("No", `link:no:${nonce}`),
          ])
          .catch((error) => logger.warn("cliq link question failed", { error: String(error) }));
        return;
      }
    }
    if (!entry.asked) this.open.delete(nonce);
  }
}
