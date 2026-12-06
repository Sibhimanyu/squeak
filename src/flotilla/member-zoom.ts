import type { RouteContext } from "./mount.js";
import type { FlotillaService } from "./service.js";
import { FlotillaError, type PondThread, type ThreadEvent } from "./types.js";

/**
 * A Member reads an Owner's Duck read-only: the Duck's chat is the thread the Owner's Mac shared into the Pond, found by the
 * Duck's id, read through the same `threads`/`tevents` documents as any thread. This module only decides what the Member's
 * zoom may show and which way its composer talks; the Mac draws it.
 */

/** How the zoom's composer sends: into the Room as an @mention of the Duck, or straight to the Duck's thread. */
export interface ZoomComposer {
  mode: "room-mention" | "direct";
  /** `@Name` the Room post starts with (always set: it is also the fallback when a direct send is refused). */
  mention: string;
  /** False when this person may not post at all (a Viewer): the composer stays shut and says `refusal`. */
  canPost: boolean;
  /** Why the composer is in Room mode or shut: the Pond policy's own sentence. Absent when a direct message is allowed. */
  refusal?: string;
}

export interface MemberZoomAnswer {
  threadId: string;
  events: ThreadEvent[];
  lastSeq: number;
  gap: boolean;
  composer: ZoomComposer;
  /** When the Owner's Mac is away: the last time it published this chat (ms). Absent while it is on. */
  asOf?: number;
  ownerOffline?: boolean;
  /** The sentence to show beside the chat when the Owner's Mac is away, e.g. "Dana's Mac is offline. Showing the chat as of 10:42." */
  asOfLine?: string;
}

const clock = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** The one Duck thread a card's `duckId` means: the newest visible thread that carries it. */
export function threadOfDuck(threads: PondThread[], duckId: string): PondThread | null {
  const found = threads.filter((t) => t.duckId === duckId && !t.private).sort((a, b) => b.updatedAt - a.updatedAt);
  return found[0] ?? null;
}

export async function memberZoom(
  service: FlotillaService,
  pondId: string,
  duckId: string,
  after: number,
): Promise<MemberZoomAnswer> {
  const facts = await service.zoomFacts(pondId);
  if (facts.standing.owner) throw new FlotillaError("That is a Duck on your own Mac: open it here.", 409);
  const thread = threadOfDuck(facts.threads, duckId);
  if (!thread) throw new FlotillaError("This Duck's chat is not shared.", 404);
  const read = await service.readEvents(pondId, thread.id, after);
  const message = facts.standing.can("message-duck", { thread: { starter: thread.starter, private: false } });
  const canPost = facts.standing.can("post-room") === true;
  const direct = message === true && thread.asks !== false && canPost;
  const refusal =
    message !== true
      ? message
      : thread.asks === false
        ? "This Duck runs without asking: say it in the Room."
        : undefined;
  const composer: ZoomComposer = {
    mode: direct ? "direct" : "room-mention",
    mention: `@${thread.duckName ?? thread.title}`,
    canPost,
    ...(direct ? {} : refusal ? { refusal } : {}),
  };
  const offline = !facts.ownerOnline;
  return {
    threadId: thread.id,
    events: read.events,
    lastSeq: read.lastSeq,
    gap: read.gap,
    composer,
    ...(offline
      ? {
          ownerOffline: true as const,
          asOf: thread.updatedAt,
          asOfLine: `${facts.ownerName}'s Mac is offline. Showing the chat as of ${clock(thread.updatedAt)}.`,
        }
      : {}),
  };
}

/** `GET /ponds/<pondId>/ducks/<duckId>/timeline?after=<seq>`; true when it answered. Registered from `mount.ts`. */
export async function routeMemberZoom(ctx: RouteContext, service: FlotillaService, pondId: string): Promise<boolean> {
  const [, , b, duckId, d] = ctx.parts;
  if (b !== "ducks" || !duckId || d !== "timeline" || ctx.parts.length !== 5 || ctx.method !== "GET") return false;
  const after = Number(ctx.url.searchParams.get("after") ?? 0) || 0;
  ctx.json(200, await memberZoom(service, pondId, duckId, after));
  return true;
}
