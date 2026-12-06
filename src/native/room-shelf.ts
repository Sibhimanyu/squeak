// The Shelf (Room v3): what a Pond's Ducks made, newest first, each linked to the card of the Task it came out of.
// Built by the daemon so every surface only draws it; `RoomTasks.shelf()` gathers the facts and the Room page carries the
// result as `shelf`. The same reading gives a card's `moment.result.artifacts` (the files its own Task made).
//
// What counts: canvases and images a Duck showed (the `show` tool: `shown_artifacts`), pull requests and releases a
// Task's milestones name. A file that is gone, a kind that is not one of these, or a file no Task owns is left out
// (the Shelf links to a card, so an item with no card has nowhere to go). A picture or design file carries a small data-URI thumbnail once one is made (`room-thumbs.ts`).

import fs from "node:fs";
import path from "node:path";

import { artifactKindFromPath, artifactWireId } from "./artifacts.js";
import { summarize } from "./canvases.js";
import type { ShownArtifactRow } from "./store.js";

export const SHELF_MAX = 40;

export type ShelfKind = "canvas" | "screenshot" | "pr" | "release";

export interface ShelfItem {
  /** Stable: the file's wire id (a hash of its path), or `pr:<task>` / `release:<task>`. */
  id: string;
  kind: ShelfKind;
  title: string;
  /** A pull request's or release's page, when known. */
  url?: string;
  /** A small `data:image/jpeg;base64,...` of the file (`room-thumbs.ts`); absent for a canvas, a pull request or a file with none yet. */
  thumb?: string;
  /** The Task (card) it came out of. */
  cardId: string;
  at: number;
}

/** What a card says of a file its Task made. `openPath` is what the Mac's artifact tab opens (the file's path on this Mac). */
export interface WorkArtifact {
  id: string;
  kind: "canvas" | "screenshot" | "design";
  title: string;
  thumb?: string;
  openPath: string;
}

/** A file a Duck showed that still exists, read for the Shelf. */
export interface ShownFile {
  artifact: WorkArtifact;
  sessionId: string;
  at: number;
}

/** The facts of a Task the Shelf needs. */
export interface ShelfTask {
  id: string;
  title: string;
  /** The Duck's chat that holds it. */
  sessionId?: string;
  createdAt: number;
  updatedAt: number;
  pr?: { number: number; url: string };
  release?: { version: string; url: string };
}

const DESIGN = new Set(["psd", "ai"]);

/** The shown files that still exist and are canvases, images or design files, newest first. */
export function readShown(
  rows: readonly ShownArtifactRow[],
  thumbOf?: (file: string) => string | undefined,
): ShownFile[] {
  const out: ShownFile[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const file = path.resolve(r.path);
    if (seen.has(file)) continue;
    const kind = artifactKindFromPath(file);
    let artifact: WorkArtifact | null = null;
    try {
      if (kind === "canvas") {
        const sum = summarize(file);
        if (sum) artifact = { id: artifactWireId(file), kind: "canvas", title: sum.title, openPath: file };
      } else if ((kind === "image" || DESIGN.has(kind)) && fs.statSync(file).isFile()) {
        const thumb = thumbOf?.(file);
        artifact = {
          id: artifactWireId(file),
          kind: kind === "image" ? "screenshot" : "design",
          title: path.basename(file, path.extname(file)),
          ...(thumb ? { thumb } : {}),
          openPath: file,
        };
      }
    } catch {
      // gone: left out
    }
    if (!artifact) continue;
    seen.add(file);
    out.push({ artifact, sessionId: r.sessionId, at: r.at });
  }
  return out.sort((a, b) => b.at - a.at || a.artifact.id.localeCompare(b.artifact.id));
}

/** The Task a file belongs to: the newest Task of its chat that was made at or before the file was shown. */
export function ownerOf(f: ShownFile, tasks: readonly ShelfTask[]): ShelfTask | undefined {
  let best: ShelfTask | undefined;
  for (const t of tasks) {
    if (t.sessionId !== f.sessionId || t.createdAt > f.at) continue;
    if (!best || t.createdAt > best.createdAt) best = t;
  }
  return best;
}

/** The files `taskId`'s own turns made, newest first (a card's `moment.result.artifacts`). */
export function artifactsOfTask(
  taskId: string,
  shown: readonly ShownFile[],
  tasks: readonly ShelfTask[],
): WorkArtifact[] {
  return shown.filter((f) => ownerOf(f, tasks)?.id === taskId).map((f) => f.artifact);
}

/** The Shelf: files and the pull requests and releases of Tasks, newest first, at most `SHELF_MAX`. */
export function buildShelf(shown: readonly ShownFile[], tasks: readonly ShelfTask[]): ShelfItem[] {
  const items: ShelfItem[] = [];
  for (const f of shown) {
    const owner = ownerOf(f, tasks);
    if (!owner || f.artifact.kind === "design") continue;
    items.push({
      id: f.artifact.id,
      kind: f.artifact.kind,
      title: f.artifact.title,
      ...(f.artifact.thumb ? { thumb: f.artifact.thumb } : {}),
      cardId: owner.id,
      at: f.at,
    });
  }
  for (const t of tasks) {
    if (t.pr) {
      items.push({
        id: `pr:${t.id}`,
        kind: "pr",
        title: `PR #${t.pr.number}: ${t.title}`,
        ...(t.pr.url ? { url: t.pr.url } : {}),
        cardId: t.id,
        at: t.updatedAt,
      });
    }
    if (t.release) {
      items.push({
        id: `release:${t.id}`,
        kind: "release",
        title: `Released ${t.release.version}`,
        ...(t.release.url ? { url: t.release.url } : {}),
        cardId: t.id,
        at: t.updatedAt,
      });
    }
  }
  return items.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)).slice(0, SHELF_MAX);
}
