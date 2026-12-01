import type { RoomPostRow } from "./store.js";
import type { MessageAuthor } from "./types.js";

/**
 * Who a Room post's delivery is from, as a chat item's author (21.8): a person's mention is stored as theirs, a Duck's as
 * the Duck's, Squeak's own line as the Room's. The owner's own post carries none (no author reads as the owner).
 */
export function authorOfPost(row: Pick<RoomPostRow, "authorKind" | "authorId" | "authorName">): {
  author?: MessageAuthor;
} {
  if (row.authorKind === "person") {
    if (!row.authorId || row.authorId === "owner") return {};
    return { author: { kind: "person", id: row.authorId, name: row.authorName } };
  }
  const kind = row.authorKind === "agent" ? "duck" : "room";
  return {
    author: { kind, id: row.authorId ?? kind, name: row.authorName || (kind === "room" ? "Squeak" : "A Duck") },
  };
}
