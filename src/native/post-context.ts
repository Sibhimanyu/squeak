// What a person had open when they wrote a Room post: the Stage's artifact, file or diff. The Mac's prompt bar posts to the
// Room (no Duck chosen) and names the open work here, so the router and whichever Duck takes the message know what "this" is.
// JSON in `room_posts.context`; `{kind, path, title?}` on the wire. Additive and nullable; anything malformed reads as none.

export const POST_CONTEXT_KINDS = ["artifact", "file", "diff"] as const;
export type PostContextKind = (typeof POST_CONTEXT_KINDS)[number];

export interface PostContext {
  kind: PostContextKind;
  /** The work's path (a remote pond's wire id for a remote artifact). */
  path: string;
  title?: string;
}

const PATH_MAX = 1000;
const TITLE_MAX = 200;

/** A request's `context`, checked: exactly `{kind, path, title?}`. Throws a sentence for a refusal; undefined/null is none. */
export function checkPostContext(raw: unknown): PostContext | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("context must be an object");
  const o = raw as Record<string, unknown>;
  const extra = Object.keys(o).find((k) => k !== "kind" && k !== "path" && k !== "title");
  if (extra) throw new Error(`unknown key in context: ${extra}`);
  if (typeof o.kind !== "string" || !(POST_CONTEXT_KINDS as readonly string[]).includes(o.kind)) {
    throw new Error("context kind must be artifact, file or diff");
  }
  if (typeof o.path !== "string" || !o.path.trim() || o.path.length > PATH_MAX) {
    throw new Error("context path must be text");
  }
  if (o.title !== undefined && typeof o.title !== "string") throw new Error("context title must be text");
  const title = typeof o.title === "string" ? o.title.replace(/\s+/g, " ").trim().slice(0, TITLE_MAX) : "";
  return { kind: o.kind as PostContextKind, path: o.path.trim(), ...(title ? { title } : {}) };
}

/** The stored JSON read back; anything malformed reads as none. */
export function readPostContext(raw: string | null): PostContext | null {
  if (!raw) return null;
  try {
    return checkPostContext(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

/** The one line a Duck and the router read: "The person had this artifact open when they wrote this: Plan (/p/plan.html)". */
export function postContextLine(c: PostContext | null): string | null {
  if (!c) return null;
  return `The person had this ${c.kind} open when they wrote this: ${c.title ? `${c.title} (${c.path})` : c.path}`;
}
