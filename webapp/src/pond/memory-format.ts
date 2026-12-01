// How the web words the Pond's Memory: the order (newest first) and each entry's author and time line. Draws what the shared
// strict reader (`src/shared/memory-document.ts`) gave it; owns words only, edits nothing and reads no clock.

import { ago } from "../../../src/shared/words.js";
import type { MemoryDoc, MemoryDocEntry } from "../../../src/shared/memory-document.js";

/** The Memory newest first (every list is); ties keep the document's order. */
export const memoryEntries = (doc: MemoryDoc | null): MemoryDocEntry[] =>
  doc ? [...doc.entries].sort((a, b) => b.createdAt - a.createdAt) : [];

/** Who added it: "Upma, while doing "Zoom setup"", "Upma", the person's name, or "You" for the viewer's own entry. */
export function memoryAuthor(e: MemoryDocEntry, viewerName: string): string {
  if (e.by.kind === "duck") return e.by.taskTitle ? `${e.by.name}, while doing "${e.by.taskTitle}"` : e.by.name;
  const me = viewerName.trim().toLowerCase();
  return me && e.by.name.trim().toLowerCase() === me ? "You" : e.by.name;
}

/** "Upma, while doing "Zoom setup" · added 5h ago · used 1h ago". */
export function memoryLine(e: MemoryDocEntry, nowMs: number, viewerName: string): string {
  const since = (at: number): string => ago((nowMs - at) / 1000);
  return `${memoryAuthor(e, viewerName)} · added ${since(e.createdAt)} · used ${since(e.lastUsedAt)}`;
}

/** The spec's empty state, without "You can add your own too": a Member reads here, the Owner adds on the Mac. */
export const memoryEmptyLine = (): string =>
  "Your Ducks will note things worth remembering here, like how to run the app or what you prefer.";
