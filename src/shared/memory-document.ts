// The Pond-level Memory document (`memory`/memory): the Owner's Mac publishes the Pond's Memory for Members and the web. Its
// shape and strict reader, Node-free like the other shared documents. Must not import node:*, src/flotilla or src/native.

const rec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The one document a Pond holds under kind `memory`. */
export const MEMORY_DOC_ID = "memory";
/** The caps the Owner's Mac keeps the Memory to (src/native/pond-notebook.ts); a reader holds to them too. */
export const MEMORY_DOC_MAX_ENTRIES = 40;
export const MEMORY_DOC_MAX_CHARS = 6000;
export const MEMORY_DOC_ENTRY_MAX = 300;
const NAME_MAX = 100;
const TITLE_MAX = 100;

export interface MemoryDocEntry {
  id: string;
  text: string;
  by: { kind: "person" | "duck"; name: string; taskTitle?: string };
  createdAt: number;
  lastUsedAt: number;
  pinned: boolean;
}

/** `memory`/memory: written only by the Owner's Mac; Members and Viewers read it. */
export interface MemoryDoc {
  v: 1;
  entries: MemoryDocEntry[];
  maxEntries: number;
  maxChars: number;
}

function readEntry(v: unknown): MemoryDocEntry | null {
  if (!rec(v) || typeof v.id !== "string" || !v.id || v.id.length > 80) return null;
  if (typeof v.text !== "string" || !v.text || v.text.length > MEMORY_DOC_ENTRY_MAX) return null;
  const by = v.by;
  if (
    !rec(by) ||
    (by.kind !== "person" && by.kind !== "duck") ||
    typeof by.name !== "string" ||
    by.name.length > NAME_MAX
  ) {
    return null;
  }
  if (!num(v.createdAt) || !num(v.lastUsedAt) || typeof v.pinned !== "boolean") return null;
  // The optional title drops by itself when wrong: the entry still reads.
  const title =
    typeof by.taskTitle === "string" && by.taskTitle && by.taskTitle.length <= TITLE_MAX ? by.taskTitle : null;
  return {
    id: v.id,
    text: v.text,
    by: { kind: by.kind, name: by.name, ...(title ? { taskTitle: title } : {}) },
    createdAt: v.createdAt,
    lastUsedAt: v.lastUsedAt,
    pinned: v.pinned,
  };
}

/** The strict reader: a malformed entry is dropped, the list is held to the caps (in order), anything else is null. */
export function readMemoryDoc(v: unknown): MemoryDoc | null {
  if (!rec(v) || v.v !== 1 || !Array.isArray(v.entries)) return null;
  const entries: MemoryDocEntry[] = [];
  let chars = 0;
  for (const raw of v.entries) {
    const e = readEntry(raw);
    if (!e) continue;
    if (entries.length >= MEMORY_DOC_MAX_ENTRIES || chars + e.text.length > MEMORY_DOC_MAX_CHARS) break;
    entries.push(e);
    chars += e.text.length;
  }
  return {
    v: 1,
    entries,
    maxEntries: num(v.maxEntries) ? v.maxEntries : MEMORY_DOC_MAX_ENTRIES,
    maxChars: num(v.maxChars) ? v.maxChars : MEMORY_DOC_MAX_CHARS,
  };
}

/** The Memory view the daemon already produces (`PondNotebook.memory`), as the document: the same entries, nothing added. */
export function memoryDocOf(view: { entries: MemoryDocEntry[]; maxEntries: number; maxChars: number }): MemoryDoc {
  return {
    v: 1,
    entries: view.entries.map((e) => ({
      id: e.id,
      text: e.text,
      by: { kind: e.by.kind, name: e.by.name, ...(e.by.taskTitle ? { taskTitle: e.by.taskTitle } : {}) },
      createdAt: e.createdAt,
      lastUsedAt: e.lastUsedAt,
      pinned: e.pinned,
    })),
    maxEntries: view.maxEntries,
    maxChars: view.maxChars,
  };
}
