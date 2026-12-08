import { logger } from "../utils/logger.js";
import type { CliqLinks, LinkAuditEvent, LinkedCliqUser } from "./cliq-links.js";

/**
 * Settings, Account, "Linked accounts": the Cliq users linked to the signed-in person's Squeak account, how each was
 * verified, and what happened to them. The daemon writes every sentence; the Mac only draws them
 * (`GET /control/cliq/links`, `POST /control/cliq/links/unlink {id}`).
 */
export interface LinkedAccountRow {
  id: string;
  /** The Cliq user's name, as the card named them when they linked. */
  name: string;
  /** Where they are: the Zoho organisation and data centre, one line. */
  where: string;
  /** How it was verified, in words. */
  how: string;
  /** When it was linked, ISO. */
  at: string;
}

export interface LinkedAccountsView {
  /** False when Cliq is not set up two-way here (nothing to link). */
  enabled: boolean;
  /** Newest first. */
  links: LinkedAccountRow[];
  /** What happened to the account's links, newest first, as sentences. */
  history: Array<{ at: string; text: string }>;
  /** A fixed sentence when Squeak's cloud could not be asked. */
  note?: string;
}

const METHODS: Record<string, string> = {
  "cliq-confirm": "Signed in to Squeak, then confirmed in Cliq",
  "zoho-signin": "Signed in with Zoho",
};

const EVENTS: Record<string, (name: string) => string> = {
  "link-started": (n) => `${n} was opened for linking`,
  linked: (n) => `${n} was linked`,
  declined: (n) => `${n} said it was not them, nothing was linked`,
  unlinked: (n) => `${n} was unlinked from the Mac app`,
  "unlinked-from-cliq": (n) => `${n} unlinked themselves in Cliq`,
  replaced: (n) => `${n} linked to a different Squeak account instead`,
};

const iso = (ms: number): string => new Date(ms).toISOString();

const rowOf = (l: LinkedCliqUser): LinkedAccountRow => ({
  id: l.id,
  name: l.name || "A Cliq user",
  where: `Zoho organisation ${l.orgId}, ${l.dc}`,
  how: METHODS[l.method] ?? "Confirmed",
  at: iso(l.at),
});

const historyOf = (e: LinkAuditEvent): { at: string; text: string } => ({
  at: iso(e.at),
  text: (EVENTS[e.event] ?? ((n: string) => `${n}: ${e.event}`))(e.name || "A Cliq user"),
});

export class LinkedAccounts {
  constructor(private readonly links: () => CliqLinks | null) {}

  async view(): Promise<LinkedAccountsView> {
    const links = this.links();
    if (!links) return { enabled: false, links: [], history: [] };
    try {
      const r = await links.list();
      return {
        enabled: true,
        links: r.links.map(rowOf),
        history: r.audit.map(historyOf),
      };
    } catch (error) {
      logger.warn("cliq linked accounts failed", { error: error instanceof Error ? error.message : String(error) });
      return { enabled: true, links: [], history: [], note: "Squeak's cloud could not be asked just now." };
    }
  }

  async unlink(request: unknown): Promise<{ ok: boolean; reason?: string }> {
    const id = (request as { id?: unknown } | null)?.id;
    const links = this.links();
    if (!links || typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id))
      return { ok: false, reason: "bad request" };
    try {
      await links.unlink(id);
      return { ok: true };
    } catch {
      return { ok: false, reason: "Squeak's cloud could not unlink that just now." };
    }
  }
}
