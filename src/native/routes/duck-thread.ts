// The Room's thread panel for one Duck: what is in it (`duck-thread.ts` decides) and writing straight to that Duck's chat.
// The Mac only draws the first and only sends the second; the quote's Markdown is made here.
import { randomUUID } from "node:crypto";

import { HttpError, json } from "../../shared/router.js";
import type { Attention } from "../attention.js";
import { duckThread, quotedMessage, type ThreadPost, type ThreadQuote } from "../duck-thread.js";
import type { SessionHost } from "../host.js";
import { pondOf } from "../pond-of.js";
import type { Room } from "../room.js";
import type { NativeStore, RoomPostRow } from "../store.js";
import type { NativeRoutes } from "./http-adapter.js";

export interface DuckThreadRouteDeps {
  store: NativeStore;
  room: Room;
  host: SessionHost;
  attention: Attention;
  /** A Closed Duck given a message gets its working copy back (the same step the normal send takes). */
  restoreWoken(sessionId: string): Promise<void>;
  /** The Pond policy's verdict on writing straight to a Duck: `true`, or the refusal sentence. */
  mayMessageDuck(projectId: string): true | string;
}

const quoteScope = (sessionId: string): string => `duck-thread-quote:${sessionId}`;
/** The most of the Duck's chat a thread reads: its newest turns. */
const THREAD_TURNS = 30;

export function registerDuckThreadRoutes(routes: NativeRoutes, d: DuckThreadRouteDeps): void {
  const { store, room, host } = d;

  /** The Duck's chat when it belongs to this Pond; 404 for a project or chat that is not. */
  function sessionIn(projectId: string, sessionId: string) {
    const project = store.getProject(projectId);
    const s = store.getSession(sessionId);
    if (!project || !s) throw new HttpError(404, "no such duck");
    const pondId = store.duckBySession(sessionId)?.projectId ?? pondOf(store, s, { lenient: true })?.id;
    if (pondId !== projectId) throw new HttpError(404, "no such duck");
    return s;
  }

  const asPost = (r: RoomPostRow): ThreadPost => ({
    id: r.id,
    at: r.at,
    authorKind: r.authorKind === "agent" ? "duck" : r.authorKind,
    authorName: room.senderName(r),
    authorId: r.authorId ?? null,
    text: r.text,
    ...(r.deletedAt !== null ? { deleted: true } : {}),
  });

  routes.route("GET", "/native/projects/:id/room/ducks/:sessionId/thread", (c) => {
    const projectId = c.params.id!;
    const sessionId = c.params.sessionId!;
    const s = sessionIn(projectId, sessionId);
    const page = host.timelinePage(sessionId, { turns: THREAD_TURNS });
    const thread = room.threadOf(s);
    const duckId = store.duckBySession(sessionId)?.id ?? sessionId;

    const posts = new Map<string, ThreadPost>();
    const quotes = new Map<string, ThreadQuote>();
    const want = (postId: string | undefined): void => {
      if (!postId || posts.has(postId)) return;
      const row = store.roomPostById(postId);
      if (row && row.projectId === projectId) posts.set(postId, asPost(row));
    };
    const nonce = (v: unknown): void => {
      if (typeof v !== "string" || quotes.has(v)) return;
      const raw = store.idempotencyGet(quoteScope(sessionId), v);
      if (raw) quotes.set(v, JSON.parse(raw) as ThreadQuote);
    };
    for (const e of page.events) {
      if (e.type === "turn.started") {
        want(e.fromRoom?.postId);
        nonce(e.clientNonce);
      } else if (e.type === "step.added" && e.kind === "steer") {
        const detail = e.detail as { fromRoom?: { postId?: string }; clientNonce?: unknown } | undefined;
        want(detail?.fromRoom?.postId);
        nonce(detail?.clientNonce);
      }
    }
    const addressed = store
      .roomPostsTo(sessionId)
      .filter((r) => r.projectId === projectId)
      .map(asPost);

    const items = duckThread({
      events: page.events,
      requests: store.recentRequests(sessionId),
      posts,
      addressed,
      quotes,
      ownerName: room.ownerName(),
      duckName: thread.name,
    });
    return json({
      sessionId,
      duckName: thread.name,
      chatStatus: thread.chatStatus,
      items,
      latestSeq: page.lastSeq,
      // Additive: this thread's own readUpTo, unread and divider.
      attention: d.attention.read([`thread:${duckId}`])[`thread:${duckId}`],
    });
  });

  routes.route("POST", "/native/projects/:id/room/ducks/:sessionId/thread", async (c) => {
    const projectId = c.params.id!;
    const sessionId = c.params.sessionId!;
    sessionIn(projectId, sessionId);
    const b = await c.body();
    const unknown = Object.keys(b).find((k) => k !== "text" && k !== "quotePostId" && k !== "clientNonce");
    if (unknown) throw new HttpError(400, `unknown key: ${unknown}`);
    if (typeof b.text !== "string" || !b.text.trim()) throw new HttpError(400, "text is required");
    if (b.quotePostId !== undefined && typeof b.quotePostId !== "string")
      throw new HttpError(400, "quotePostId must be text");
    if (b.clientNonce !== undefined && typeof b.clientNonce !== "string")
      throw new HttpError(400, "clientNonce must be text");
    const refused = d.mayMessageDuck(projectId);
    if (refused !== true) throw new HttpError(403, refused);

    let text = b.text;
    let clientNonce = b.clientNonce?.slice(0, 80);
    if (b.quotePostId) {
      const row = store.roomPostById(b.quotePostId);
      if (!row || row.projectId !== projectId || row.deletedAt !== null) throw new HttpError(404, "no such post");
      const author = room.senderName(row);
      const own = b.text.trim();
      text = quotedMessage({ author, text: row.text }, own);
      // The Duck is given the Markdown; the thread draws the quote and the person's own words, so it remembers which post
      // this send quoted under the nonce the chat's timeline carries.
      clientNonce ??= randomUUID();
      const excerpt = row.text.replace(/\s+/g, " ").trim();
      const quote: ThreadQuote = {
        postId: row.id,
        text: excerpt.length > 280 ? `${excerpt.slice(0, 279)}…` : excerpt,
        author,
        own,
      };
      store.idempotencyPut(quoteScope(sessionId), clientNonce, JSON.stringify(quote), Date.now());
    }
    // Same path as the Mac's normal send (`POST /native/sessions/:id/messages`): a Closed Duck wakes, a working one is steered.
    if (room.presence.reopenForMessage(sessionId)) await d.restoreWoken(sessionId);
    // The person's reply in this Duck's thread: a thread turn, so it never opens or drives a Task (ADR 0016).
    const duckId = store.duckBySession(sessionId)?.id ?? sessionId;
    return json(
      await host.send(sessionId, text, {
        origin: { kind: "thread", duckId },
        mode: "steer",
        ...(clientNonce ? { clientNonce } : {}),
      }),
    );
  });
}
