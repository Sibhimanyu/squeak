import { macClientHeaders } from "../cloud/client-version.js";
import type { CloudLocation } from "../cloud/location.js";

/**
 * The Mac's side of "Connect Squeak" (relay `cliq-links.js`): which Cliq users are linked to which Squeak accounts. Every
 * call is the Mac's own key; the relay answers only about links made through this Mac's account. Nothing here logs a body.
 */
export interface LinkedCliqUser {
  id: string;
  name: string;
  orgId: string;
  dc: string;
  method: string;
  at: number;
}

export interface LinkedPondMember {
  accountId: string;
  cliqUserId: string;
  name: string;
}

export interface LinkAuditEvent {
  at: number;
  event: string;
  name: string;
  orgId: string;
  dc: string;
}

export type TicketStatus =
  | { state: "gone" }
  | { state: "waiting" }
  | { state: "pending"; email: string; cliqUserId: string };

export class CliqLinksError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = "CliqLinksError";
  }
}

/** A Zoho data centre's code from a Cliq host (`cliq.zoho.in` is `in`; `cliq.zohocloud.ca` is `ca`). */
export function dcOfCliqHost(host: string): string | null {
  const zoho = /^cliq\.zoho\.(com\.au|com\.cn|com|eu|in|jp|sa|uk)$/.exec(host);
  if (zoho) return zoho[1]!;
  return host === "cliq.zohocloud.ca" ? "ca" : null;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class CliqLinks {
  constructor(
    private readonly o: {
      cloud: () => CloudLocation | null;
      /** The Cliq data centre's code (`in`, `com`, ...). */
      dc: string;
      /** The relay channel the Cliq handlers post to (`SQUEAK_CLIQ_RELAY_ID`): the one this Mac registered its Cliq key for. */
      channel: string;
      /** The account origin the Connect page is opened on (the function: it holds the browser's session). */
      accountUrl: () => string | null;
      fetch?: FetchLike;
    },
  ) {}

  get dc(): string {
    return this.o.dc;
  }

  private async call<T>(method: string, route: string, body?: unknown): Promise<T> {
    const cloud = this.o.cloud();
    if (cloud?.provider !== "catalyst") throw new CliqLinksError("Squeak's cloud is not set up on this Mac.", null);
    let response: Response;
    try {
      response = await (this.o.fetch ?? fetch)(`${cloud.relayUrl}${route}`, {
        method,
        headers: { "content-type": "application/json", "x-squeak-mac-key": cloud.relayKey, ...macClientHeaders() },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new CliqLinksError("Squeak's cloud could not be reached.", null);
    }
    if (!response.ok) throw new CliqLinksError(`Squeak's cloud refused (${response.status}).`, response.status);
    return (await response.json().catch(() => ({}))) as T;
  }

  /** A single-use five-minute link for this Cliq user to open: the page that confirms and links. */
  async ticket(user: { cliqUserId: string; orgId: string; name: string }): Promise<{ nonce: string; url: string }> {
    const origin = this.o.accountUrl();
    if (!origin) throw new CliqLinksError("Sign in to Squeak on this Mac first.", null);
    const r = await this.call<{ nonce: string }>("POST", "/account/cliq/ticket", {
      channel: this.o.channel,
      dc: this.o.dc,
      ...user,
    });
    return { nonce: r.nonce, url: `${origin}/cliq/connect?t=${encodeURIComponent(r.nonce)}` };
  }

  status(nonce: string): Promise<TicketStatus> {
    return this.call("POST", "/account/cliq/status", { nonce });
  }

  confirm(
    nonce: string,
    cliqUserId: string,
    answer: "yes" | "no",
  ): Promise<{ ok: boolean; linked: boolean; name?: string }> {
    return this.call("POST", "/account/cliq/confirm", { nonce, cliqUserId, answer });
  }

  /** The Squeak account of each Cliq user (`"<org>:<user>"` to account id) among the links this Mac's account was given. */
  async lookup(users: Array<{ orgId: string; userId: string }>): Promise<Record<string, string>> {
    const r = await this.call<{ links?: Record<string, string> }>("POST", "/account/cliq/lookup", {
      dc: this.o.dc,
      users,
    });
    return r.links ?? {};
  }

  /** The same Cliq grants, restricted to current members of a Pond this account owns. */
  async pondDirectory(pondId: string): Promise<LinkedPondMember[]> {
    const result = await this.call<{ links: LinkedPondMember[] }>("POST", "/account/cliq/lookup", {
      dc: this.o.dc,
      pondId,
    });
    if (!Array.isArray(result.links)) throw new CliqLinksError("The relay did not return a Pond directory.", null);
    return result.links;
  }

  async unlinkFromCliq(user: { orgId: string; cliqUserId: string }): Promise<boolean> {
    const r = await this.call<{ unlinked?: boolean }>("POST", "/account/cliq/unlink-cliq", { dc: this.o.dc, ...user });
    return r.unlinked === true;
  }

  list(): Promise<{ links: LinkedCliqUser[]; audit: LinkAuditEvent[] }> {
    return this.call("GET", "/account/cliq/links");
  }

  async unlink(id: string): Promise<void> {
    await this.call("DELETE", `/account/cliq/links/${encodeURIComponent(id)}`);
  }
}
