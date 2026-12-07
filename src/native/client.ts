import fs from "node:fs";

import type { PondBoardRowWire, PondMemoryWire, PondStreamWire } from "../shared/shapes.js";
import type { RoomMoments } from "./room-moments.js";
import type { Resolution, SessionRow } from "./types.js";

export const NATIVE_HOST_DOWN = "Squeak's session host is not running.";

/** `down`: nothing was sent (connection refused). `timeout`: the host may or may not have acted. `http`: it answered no. */
export class NativeHostError extends Error {
  constructor(
    message: string,
    readonly kind: "down" | "timeout" | "http",
    readonly status: number | null = null,
  ) {
    super(message);
  }
}

export interface NativeHostClientOptions {
  baseUrl: string;
  /** The control token, or a function reading it (the file may appear after the daemon starts). */
  token: string | (() => string | null);
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** Reads the control token file the ingress and the host share; null while it does not exist. */
export function tokenFromFile(tokenPath: string): () => string | null {
  return () => {
    try {
      return fs.readFileSync(tokenPath, "utf8").trim() || null;
    } catch {
      return null;
    }
  };
}

/** The daemon's side of the session host's HTTP API (src/native/server.ts). Every call is bounded to 5 s. */
export class NativeHostClient {
  private readonly timeoutMs: number;
  private readonly doFetch: typeof fetch;

  constructor(private readonly options: NativeHostClientOptions) {
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.doFetch = options.fetch ?? fetch;
  }

  async listSessions(): Promise<SessionRow[]> {
    const body = await this.call("GET", "/native/sessions");
    return Array.isArray(body.sessions) ? (body.sessions as SessionRow[]) : [];
  }

  /** Every Pond's Streams from the host's cached snapshot (`/state.pondStreams`). */
  async pondStreams(): Promise<Record<string, PondStreamWire[]>> {
    const body = await this.call("GET", "/native/pond-streams");
    const value = body.pondStreams;
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, PondStreamWire[]>)
      : {};
  }

  /** Hands the Room mirror what a Cliq relay record carried (a mirrored chat's message, or a bridge result). */
  async mirrorInbound(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.call("POST", "/native/mirror/inbound", body);
  }

  /** Each Pond's unread and @mention counts for `/state.deskGlance.rooms` (19.7); empty when the host has it off. */
  async roomUnread(): Promise<Record<string, { unread: number; mentions: number }>> {
    const body = await this.call("GET", "/native/room/unread");
    const out: Record<string, { unread: number; mentions: number }> = {};
    if (!Array.isArray(body.ponds)) return out;
    const n = (v: unknown): number => (typeof v === "number" && v > 0 ? Math.floor(v) : 0);
    for (const p of body.ponds as Array<Record<string, unknown>>) {
      const id = p["projectId"];
      if (typeof id === "string") out[id] = { unread: n(p["unread"]), mentions: n(p["mentions"]) };
    }
    return out;
  }

  /** Duck entries each Pond's Memory has gained since the person last opened it (`/state.pondMemory`, 10.3). */
  async memoryUnseen(): Promise<Record<string, PondMemoryWire>> {
    const body = await this.call("GET", "/native/memory-unseen");
    const value = body.memoryUnseen;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([id, n]) => [
        id,
        { unseen: typeof n === "number" && n > 0 ? Math.floor(n) : 0 },
      ]),
    );
  }

  /** Every Pond's Board (`/state.pondBoard`, spec 30): rows the host computed, passed through as they are. */
  async board(): Promise<Record<string, PondBoardRowWire[]>> {
    const body = await this.call("GET", "/native/board");
    const value = body.board;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    return value as Record<string, PondBoardRowWire[]>;
  }

  async send(id: string, text: string, mode: "queue" | "steer" = "queue"): Promise<{ queued: boolean }> {
    const body = await this.call("POST", `/native/sessions/${encodeURIComponent(id)}/messages`, { text, mode });
    return { queued: body.queued === true };
  }

  /** The chat the Mac has in front right now (null when none or the Mac's word has expired). */
  async focus(): Promise<string | null> {
    const body = await this.call("GET", "/native/focus");
    return typeof body.sessionId === "string" ? body.sessionId : null;
  }

  async interrupt(id: string): Promise<void> {
    await this.call("POST", `/native/sessions/${encodeURIComponent(id)}/interrupt`, {});
  }

  /** Closes a chat (archive) or reopens it (unarchive): Ducks have no archive. A working chat is refused unless `stop`. */
  async archive(id: string, archived: boolean, stop = false): Promise<void> {
    await this.call(
      "POST",
      `/native/sessions/${encodeURIComponent(id)}/${archived ? "archive" : "unarchive"}`,
      archived && stop ? { stop: true } : {},
    );
  }

  /** Keeps (or starts) the chat's agent process warm while its window is open; safe to call again as a keep-alive. */
  async warm(id: string): Promise<{ warm: boolean; idleMs: number }> {
    const body = await this.call("POST", `/native/sessions/${encodeURIComponent(id)}/warm`, {});
    return { warm: body.warm === true, idleMs: typeof body.idleMs === "number" ? body.idleMs : 0 };
  }

  async respond(
    requestId: string,
    decision: Resolution["decision"] | "allowEditsForChat",
    message?: string,
  ): Promise<void> {
    await this.call("POST", `/native/requests/${encodeURIComponent(requestId)}`, {
      decision,
      ...(message ? { message } : {}),
    });
  }

  /** Every pond's id and name (`/native/projects`): what the Room moment cards watch. */
  async listProjects(): Promise<Array<{ id: string; name: string }>> {
    const body = await this.call("GET", "/native/projects");
    const rows = Array.isArray(body.projects) ? (body.projects as Array<{ id?: unknown; name?: unknown }>) : [];
    return rows.flatMap((p) =>
      typeof p.id === "string" ? [{ id: p.id, name: typeof p.name === "string" ? p.name : p.id }] : [],
    );
  }

  /** The Room moments that need a person since a post (`room-moments.ts`); read-only. */
  async roomMoments(projectId: string, since: number): Promise<RoomMoments> {
    return (await this.call(
      "GET",
      `/native/projects/${encodeURIComponent(projectId)}/room/moments?since=${since}`,
    )) as unknown as RoomMoments;
  }

  /** The host's own Task action (approve or drop); the host re-checks the Task and its state. */
  async actTask(projectId: string, taskId: string, action: "approve" | "drop"): Promise<void> {
    await this.call(
      "POST",
      `/native/projects/${encodeURIComponent(projectId)}/room/tasks/${encodeURIComponent(taskId)}`,
      {
        action,
      },
    );
  }

  private async call(method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
    const token = typeof this.options.token === "function" ? this.options.token() : this.options.token;
    if (!token) throw new NativeHostError(NATIVE_HOST_DOWN, "down");
    let response: Response;
    try {
      response = await this.doFetch(`${this.options.baseUrl}${path}`, {
        method,
        headers: { "x-squeak-token": token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      throw timedOut
        ? new NativeHostError("Squeak's session host did not answer in time.", "timeout")
        : new NativeHostError(NATIVE_HOST_DOWN, "down");
    }
    let parsed: Record<string, unknown> = {};
    try {
      parsed = (await response.json()) as Record<string, unknown>;
    } catch {
      // an empty or non-JSON body: only the status matters
    }
    if (!response.ok) {
      const reason = typeof parsed.error === "string" ? parsed.error : `host answered ${response.status}`;
      throw new NativeHostError(reason, "http", response.status);
    }
    return parsed;
  }
}
