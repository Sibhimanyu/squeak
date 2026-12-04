// Which Stream a Duck's Room-level done post was written from, so the Pond Dashboard can link the post to its Stream and
// pull request. Decided here (the surface only draws): the chat's workspace, or Main when it runs in none.
import { pondOf } from "./pond-of.js";
import type { NativeStore } from "./store.js";
import type { SessionRow } from "./types.js";

/** The `{streamId, branch, pr?}` a done post records (JSON in `room_posts.stream_ref`; `streamId`/`branch`/`pr` on the wire). */
export interface PostStreamRef {
  /** The Stream's workspace id, or "main" for the Pond's own folder. */
  streamId: string;
  branch: string;
  /** The branch's pull request number, when one was known at post time. */
  pr?: number;
}

/**
 * The Stream of the chat at post time. `prOf` is the host's cached pull-request answer for a folder (never a network
 * call: a done post must not wait): the number rides along only when it is already known. null for a chat in no Pond or
 * a plain-folder Pond (no Streams there).
 */
export function postStreamRef(
  store: NativeStore,
  session: SessionRow,
  prOf: (folder: string) => { number: number } | null,
): PostStreamRef | null {
  const ws = session.workspaceId ? store.getWorkspace(session.workspaceId) : null;
  if (ws) {
    const pr = prOf(ws.path);
    return { streamId: ws.id, branch: ws.branch, ...(pr ? { pr: pr.number } : {}) };
  }
  const pond = pondOf(store, session, { lenient: true });
  if (!pond || pond.kind !== "git") return null;
  const pr = prOf(pond.rootPath);
  return { streamId: "main", branch: pond.defaultBranch, ...(pr ? { pr: pr.number } : {}) };
}

/** The stored JSON read back; anything that is not a well-formed ref reads as none. */
export function readStreamRef(raw: string | null): PostStreamRef | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (typeof v.streamId !== "string" || typeof v.branch !== "string" || !v.streamId) return null;
    const pr = typeof v.pr === "number" && Number.isInteger(v.pr) && v.pr > 0 ? v.pr : undefined;
    return { streamId: v.streamId, branch: v.branch, ...(pr ? { pr } : {}) };
  } catch {
    return null;
  }
}
