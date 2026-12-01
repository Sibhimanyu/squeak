// The NativeServer's routes for one Stream (`/native/workspaces/:id/...`): its log, changes, git state, actions, run
// script, archive and branch delete, moved out of its ladder unchanged. It owns parsing and error sentences only;
// WorkspaceManager, PondChangesReader, GitActions and DiskCleanup do the work. A Stream that is not there is a 404 for
// every form of these paths (the ladder keeps that guard for the forms no route serves).
import { HttpError, json } from "../../shared/router.js";
import { CleanupError, type DiskCleanup } from "../disk-cleanup.js";
import type { GitActions } from "../git-actions.js";
import type { SessionHost } from "../host.js";
import type { PondChangesReader } from "../pond-changes.js";
import type { NativeStore } from "../store.js";
import { GIT_ACTIONS, type GitAction } from "../types.js";
import type { WorkspaceManager } from "../workspaces.js";
import { str, type NativeRoutes } from "./http-adapter.js";

export interface StreamRouteDeps {
  host: SessionHost;
  store: NativeStore;
  workspaces: WorkspaceManager;
  pondChanges: PondChangesReader;
  git: GitActions;
  cleanup: DiskCleanup;
}

export function registerStreamRoutes(routes: NativeRoutes, d: StreamRouteDeps): void {
  const { host, store, workspaces } = d;
  const stream = (id: string): void => {
    if (!store.getWorkspace(id)) throw new HttpError(404, "no such stream");
  };

  routes.route("GET", "/native/workspaces/:id/log", (c) => {
    const id = c.params.id!;
    stream(id);
    return json(workspaces.getLog(id));
  });
  // A Duck edits in joined Streams, so its changes, git state, merge and PR are read and acted on per Stream.
  routes.route("GET", "/native/workspaces/:id/changes", async (c) => {
    const id = c.params.id!;
    stream(id);
    const read = await d.pondChanges.readStream(id);
    if (!read) throw new HttpError(404, "this stream has no changes to read");
    return json(read);
  });
  routes.route("GET", "/native/workspaces/:id/changes/file", async (c) => {
    const id = c.params.id!;
    stream(id);
    const file = c.query.get("path");
    if (!file || file.length > 1024 || file.includes("\0")) throw new HttpError(400, "path is required");
    const patch = await d.pondChanges.readStreamPatch(id, file);
    if (!patch) throw new HttpError(404, "not in the change list");
    return json(patch);
  });
  routes.route("GET", "/native/workspaces/:id/git", async (c) => {
    const id = c.params.id!;
    stream(id);
    return json(await d.git.status("", id));
  });
  routes.route("POST", "/native/workspaces/:id/actions/:action", async (c) => {
    const id = c.params.id!;
    stream(id);
    const action = c.params.action!;
    const b = await c.body();
    if (action === "merge") {
      if (b.confirm !== true) throw new HttpError(400, "Merging needs confirm: true.");
      return json({ ok: true, ...(await d.git.merge("", id)) });
    }
    if (!(GIT_ACTIONS as readonly string[]).includes(action)) throw new HttpError(404, "no such action");
    const sessionId = str(b.sessionId);
    if (!sessionId) throw new HttpError(400, "sessionId (the Duck's chat to send to) is required");
    return json({ ok: true, ...(await d.git.runAction(sessionId, action as GitAction, id)) });
  });
  routes.route("GET", "/native/workspaces/:id/run", (c) => {
    const id = c.params.id!;
    stream(id);
    return json(workspaces.runStatus(id));
  });
  routes.route("POST", "/native/workspaces/:id/run", async (c) => {
    const id = c.params.id!;
    stream(id);
    const action = (await c.body()).action;
    if (action === "start") return json(await workspaces.startRun(id));
    if (action === "stop") return json(await workspaces.stopRun(id));
    throw new HttpError(400, "action must be start or stop");
  });
  routes.route("POST", "/native/workspaces/:id/archive", async (c) => {
    const id = c.params.id!;
    stream(id);
    const b = await c.body();
    if (b.force !== undefined && typeof b.force !== "boolean") throw new HttpError(400, "force must be true or false");
    const archived = await workspaces.archiveWorkspace(id, { force: b.force === true });
    await host.closeWorkspaceRunners(id);
    await host.pruneCheckpoints(id).catch(() => 0);
    // A merged branch is offered for deletion; never an unmerged one (the check is history, or gh saying MERGED).
    const { deletable } = await d.cleanup.branchDeletable(archived).catch(() => ({ deletable: false }));
    return json({ workspace: archived, branchDeletable: deletable, branch: archived.branch });
  });
  routes.route("POST", "/native/workspaces/:id/delete-branch", async (c) => {
    const id = c.params.id!;
    stream(id);
    const b = await c.body();
    if (b.alsoOnGitHub !== undefined && typeof b.alsoOnGitHub !== "boolean")
      throw new HttpError(400, "alsoOnGitHub must be true or false");
    try {
      return json(await d.cleanup.deleteBranch(id, b.alsoOnGitHub === true));
    } catch (error) {
      if (error instanceof CleanupError) throw new HttpError(error.status, error.message);
      throw error;
    }
  });
}
