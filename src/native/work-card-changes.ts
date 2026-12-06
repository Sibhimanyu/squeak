// The production port behind a work card's `+N -M` chips: a chat's Stream (its workspace folder) against where it left
// its target branch, read by the same `DiffReader` the Mac's Changes list uses. Read only; null when the chat has no
// Stream, the Stream is archived or gone, or the project is not a git repository.

import fs from "node:fs";

import { DiffReader } from "../fleet/diff-view.js";
import { countUntrackedLines, defaultRunGit, type RunGit } from "./pond-changes.js";
import type { NativeStore } from "./store.js";
import type { TaskChangesPort } from "./work-card-diff.js";

export function streamChangesPort(store: NativeStore, runGit: RunGit = defaultRunGit): TaskChangesPort {
  const reader = new DiffReader({ runGit, countUntracked: countUntrackedLines });
  const mergeBase = async (dir: string, branch: string): Promise<string | null> => {
    for (const ref of [`origin/${branch}`, branch]) {
      try {
        const sha = (await runGit(dir, ["merge-base", "HEAD", ref])).trim();
        if (sha) return sha;
      } catch {
        // try the next spelling
      }
    }
    return null;
  };
  return async (sessionId) => {
    const wsId = store.getSession(sessionId)?.workspaceId;
    const ws = wsId ? store.getWorkspace(wsId) : null;
    if (!ws || ws.state === "archived" || !fs.existsSync(ws.path)) return null;
    const project = store.getProject(ws.projectId);
    if (!project || project.kind !== "git") return null;
    const target = store.getTargetBranch(ws.id) ?? project.defaultBranch ?? "main";
    return reader.readChanges(ws.path, await mergeBase(ws.path, target));
  };
}
