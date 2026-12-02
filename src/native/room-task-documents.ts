// 19.12: the documents a Task card lists beside its Ducks: its plan card and the Pads it made. Titles and times only; the
// bodies open elsewhere. Research notes and Changes have no source the daemon can read synchronously yet (see docs).

import { TASK_DOCUMENTS_MAX, type TaskDocumentRef } from "../shared/room-documents.js";
import type { RoomPostRow } from "./store.js";

const TITLE_MAX = 120;

const clip = (text: string): string => {
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
};

/** The canvas cards on a done line (`RoomCanvasCard[]` as JSON): id and title of each, wrong entries dropped. */
function padsOf(raw: string | null): { id: string; title: string }[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) return [];
    return v.flatMap((c: unknown) => {
      const r = c as { id?: unknown; title?: unknown; slug?: unknown } | null;
      return r && typeof r.id === "string" && r.id
        ? [{ id: r.id, title: clip(typeof r.title === "string" && r.title ? r.title : String(r.slug ?? "Pad")) }]
        : [];
    });
  } catch {
    return [];
  }
}

/** The Task's documents, newest first: each plan card, and each Pad once (at its latest done line). */
export function taskDocuments(posts: RoomPostRow[]): TaskDocumentRef[] {
  const byKey = new Map<string, TaskDocumentRef>();
  for (const p of posts) {
    if (p.kind === "plan") {
      byKey.set(`plan:${p.id}`, { kind: "plan", id: p.id, title: clip(p.text) || "Plan", updatedAt: p.at });
    } else if (p.kind === "done") {
      for (const pad of padsOf(p.canvases)) {
        const prior = byKey.get(`pad:${pad.id}`);
        if (!prior || prior.updatedAt <= p.at) byKey.set(`pad:${pad.id}`, { kind: "pad", ...pad, updatedAt: p.at });
      }
    }
  }
  return [...byKey.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    .slice(0, TASK_DOCUMENTS_MAX);
}
