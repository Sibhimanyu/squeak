// The page's calls to the relay (cli/docs/api.md, "A person in a browser"). Every call carries the account token as
// `x-squeak-account` and omits cookies. Only a clean 401 means signed out; a relay that cannot be reached, or answers
// anything unexpected, is `unreachable` and keeps the session.

import type { Invite, Me, Member, Pond, PondEvent, PondState } from "./types.js";

export type Result<T> =
  | { status: "ok"; value: T }
  | { status: "unauthorized" }
  | { status: "refused"; code: string; message: string }
  | { status: "unreachable" };

/** A parsed relay answer; the shapes are cli/docs/api.md's and are trusted as documented. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export interface Api {
  me(): Promise<Result<Me>>;
  ponds(): Promise<Result<Pond[]>>;
  pond(id: string): Promise<Result<{ pond: Pond; members: Member[]; invites?: Invite[] }>>;
  state(id: string): Promise<Result<PondState>>;
  events(
    id: string,
    after: number,
    limit?: number,
    waitSeconds?: number,
  ): Promise<Result<{ events: PondEvent[]; seq: number }>>;
  post(id: string, body: Record<string, unknown>): Promise<Result<PondEvent>>;
  invite(id: string, email: string): Promise<Result<{ invite: Invite; pasteLine: string; mailed: boolean }>>;
  cancelInvite(id: string, email: string): Promise<Result<null>>;
  removeMember(id: string, userId: string): Promise<Result<null>>;
}

export function createApi(base: string, token: string, fetchImpl: typeof fetch = fetch): Api {
  async function call<T>(method: string, path: string, body?: unknown, pick?: (json: Json) => T): Promise<Result<T>> {
    let r: Response;
    try {
      r = await fetchImpl(`${base}${path}`, {
        method,
        credentials: "omit",
        headers: { "x-squeak-account": token, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      return { status: "unreachable" };
    }
    if (r.status === 401) return { status: "unauthorized" };
    const text = await r.text().catch(() => "");
    let json: Json | undefined;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      return { status: "unreachable" };
    }
    if (r.ok) return { status: "ok", value: (pick ? pick(json) : json) as T };
    if (r.status >= 400 && r.status < 500 && json && typeof json.error === "string")
      return { status: "refused", code: json.error, message: String(json.message ?? "That did not work.") };
    return { status: "unreachable" };
  }
  const p = (id: string) => `/cli/ponds/${encodeURIComponent(id)}`;
  return {
    me: () => call("GET", "/me"),
    ponds: () => call("GET", "/cli/ponds", undefined, (j) => j.ponds as Pond[]),
    pond: (id) => call("GET", p(id)),
    state: (id) => call("GET", `${p(id)}/state`),
    events: (id, after, limit = 200, waitSeconds = 0) =>
      call("GET", `${p(id)}/events?after=${after}&limit=${limit}${waitSeconds ? `&wait=${waitSeconds}` : ""}`),
    post: (id, body) => call("POST", `${p(id)}/events`, body, (j) => j.event as PondEvent),
    invite: (id, email) => call("POST", `${p(id)}/invites`, { email }),
    cancelInvite: (id, email) => call("DELETE", `${p(id)}/invites/${encodeURIComponent(email)}`, undefined, () => null),
    removeMember: (id, userId) =>
      call("DELETE", `${p(id)}/members/${encodeURIComponent(userId)}`, undefined, () => null),
  };
}
