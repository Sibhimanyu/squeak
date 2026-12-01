import type { Room, RoomThread } from "../native/room.js";
import type { NativeStore, RoomPostRow } from "../native/store.js";
import type { FlotillaBridge, RoomAskNote } from "./bridge.js";

/**
 * How soon a chat's thread says the person is needed: its ask, else nothing. A thread holds an ask exactly while the Room
 * lists it in the Needs-you order (`Room.needsYouOrder`), so the document and the order never disagree.
 */
export const askNoteOf = (thread: Pick<RoomThread, "ask">): RoomAskNote | null =>
  thread.ask ? { urgency: thread.ask.urgency } : null;

/**
 * Carries the Room's typed asks to the Duck documents (13.7c): when a chat's thread changes, or a Duck posts a `needs`
 * line, the bridge is told how soon the person is needed, so the document the web reads says it too. Returns the stop.
 */
export function watchRoomAsks(room: Room, store: Pick<NativeStore, "getSession">, bridge: FlotillaBridge): () => void {
  const onThread = (f: { thread: RoomThread }): void => {
    if (f.thread.sessionId) bridge.noteAsk(f.thread.sessionId, askNoteOf(f.thread));
  };
  // The ask is stored just after its post is emitted: read the thread once the post call has finished.
  const onPost = (row: RoomPostRow): void => {
    if (row.kind !== "needs" || !row.sessionId) return;
    const sessionId = row.sessionId;
    queueMicrotask(() => {
      const s = store.getSession(sessionId);
      if (s) bridge.noteAsk(sessionId, askNoteOf(room.threadOf(s)));
    });
  };
  room.on("thread", onThread);
  room.on("post", onPost);
  return () => {
    room.off("thread", onThread);
    room.off("post", onPost);
  };
}
