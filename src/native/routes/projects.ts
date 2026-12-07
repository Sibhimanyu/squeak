// The NativeServer's project and Stream routes (the pond list, adding and cloning one, every pond's streams, a pond's
// changes, threads, version history, Git Pond and pickers), moved out of its ladder unchanged. It owns parsing and error
// sentences only; the store, workspaces, history and pickers do the work. "Remove from Squeak" is here; the icon's bytes,
// the Stream list and create (they answer any number of extra segments) and the live streams stay in the ladder.
import { toFleetState } from "../../fleet/observers/squeak-native.js";
import { HttpError, json } from "../../shared/router.js";
import type { DiskCleanup } from "../disk-cleanup.js";
import type { GitPond } from "../git-pond.js";
import { mainBranchSoon } from "../main-place.js";
import type { PondChangesReader } from "../pond-changes.js";
import type { PondStreamsSnapshot } from "../pond-streams-snapshot.js";
import type { NativeStore } from "../store.js";
import { HistoryError, type VersionHistory } from "../version-history.js";
import type { RepoPickers, WorkspaceSources } from "../workspace-sources.js";
import { WorkspaceManager } from "../workspaces.js";
import { decodeKey, str, type NativeRoutes } from "./http-adapter.js";

export interface ProjectRouteDeps {
  store: NativeStore;
  workspaces: WorkspaceManager;
  pondChanges: PondChangesReader;
  pondStreams: PondStreamsSnapshot;
  history: VersionHistory;
  gitPond: GitPond;
  pickers: RepoPickers;
  sources: WorkspaceSources;
  /** What the sidebar keeps for a project: hidden, labels, and the icon's URL and time. */
  prefsView(key: string): Record<string, unknown>;
  cleanup: DiskCleanup;
  /** Throws the 409 sentence while a chat of the project works or waits on the person. */
  refuseWhileBusy(projectId: string): void;
  removeProject(projectId: string): void;
  /** Why a shared Pond's project is not removed from under it, or null/undefined. */
  projectRemovalBlock(projectId: string): string | null | undefined;
  /** Ends the shared Pond first (`?endPond=1`); throws a plain sentence. */
  endProjectPond(projectId: string): Promise<void> | undefined;
}

/** An optional display name; absent stays absent, a bad one is a 400 with the reason. */
function optionalName(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  try {
    return WorkspaceManager.checkProjectName(v);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : "bad name");
  }
}

export function registerProjectRoutes(routes: NativeRoutes, d: ProjectRouteDeps): void {
  const { store, workspaces, pickers } = d;

  routes.route("GET", "/native/projects", async () => {
    // A git pond's Main place says which branch its folder is on.
    const projects = await Promise.all(
      store.listProjects().map(async (p) => {
        const mainBranch = p.kind === "git" ? await mainBranchSoon(p.rootPath) : null;
        return { ...p, ...d.prefsView(p.id), ...(mainBranch ? { mainBranch } : {}) };
      }),
    );
    return json({ projects });
  });
  routes.route("POST", "/native/projects", async (c) => {
    const body = await c.body();
    // `{ blank: true, name }`: a Pond from scratch. The daemon makes its folder (`~/squeak/<slug>/main`), never the caller.
    if (body.blank === true) {
      const name = optionalName(body.name);
      if (name === undefined) throw new HttpError(400, "name is required");
      try {
        return json({ project: workspaces.createBlankPond(name) }, 201);
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : "Squeak couldn't make that pond.");
      }
    }
    const rootPath = str(body.rootPath);
    if (!rootPath) throw new HttpError(400, "rootPath is required");
    return json({ project: workspaces.addProject(rootPath, optionalName(body.name)) }, 201);
  });
  routes.route("POST", "/native/projects/clone", async (c) => {
    const body = await c.body();
    const source = str(body.url);
    if (!source) throw new HttpError(400, "url is required");
    return json(
      { project: await d.sources.clone(source, str(body.parentDir) ?? undefined, optionalName(body.name)) },
      201,
    );
  });

  routes.route("DELETE", "/native/projects/:id", async (c) => {
    // "Remove from Squeak": the project and its workspace rows go; chats keep their history; no file or git is touched.
    // `/native/projects/clone` is not a project key: the ladder never served it.
    if (c.params.id === "clone") throw new HttpError(404, "not found");
    const key = decodeKey(c.params.id!);
    if (!store.getProject(key)) throw new HttpError(404, "no such project");
    d.refuseWhileBusy(key);
    // A project whose pond is shared is not removed from under it: the owner deletes the pond first.
    // `?endPond=1` is the person's answer to that sentence ("deletes the Pond for everyone"): the Pond is ended first, the
    // right way (PondEnding, cloud first, resumable), and only then does the project go. A failed end leaves both as they were.
    const blocked = d.projectRemovalBlock(key);
    if (blocked) {
      if (c.query.get("endPond") !== "1") throw new HttpError(409, blocked);
      try {
        await d.endProjectPond(key);
      } catch (error) {
        throw new HttpError(
          (error as { status?: number }).status ?? 503,
          error instanceof Error && error.message
            ? error.message
            : "Squeak couldn't finish deleting the Pond. Try again.",
        );
      }
    }
    // Optional (`?cleanup=1`): the pond's streams' folders go the same way as in Clean up disk (safe ones only,
    // to the Trash or `git worktree remove`; anything with unsaved work stays). Default keeps every file.
    let cleanup: unknown;
    if (c.query.get("cleanup") === "1") {
      const scan = await d.cleanup.scan({ pondId: key, includeLive: true });
      cleanup = await d.cleanup.clean(
        scan.items.filter((i) => !i.unsavedWork).map((i) => ({ id: i.id })),
        { pondId: key, includeLive: true },
      );
    }
    d.removeProject(key);
    return json(cleanup ? { ok: true, cleanup } : { ok: true });
  });

  // Every Pond's Streams from the cached snapshot (no git); the daemon folds it into `/state.pondStreams`.
  routes.route("GET", "/native/pond-streams", () => json({ pondStreams: d.pondStreams.read() }));

  // The Pond Dashboard's "Clean up" for merged leftovers: removes exactly the copies `landedLeftovers` counts, judged again now.
  routes.route("POST", "/native/ponds/:id/streams/clean-landed", async (c) => {
    const id = c.params.id!;
    const project = d.store.getProject(id);
    if (!project) throw new HttpError(404, "no such pond");
    if (project.kind !== "git") throw new HttpError(409, "this pond has no repository");
    return json(await d.pondStreams.cleanLanded(id));
  });

  // The Finished group's "Clean up": removes the working copies of Finished Streams (judged again now), keeps their branches.
  routes.route("POST", "/native/ponds/:id/streams/clean-finished", async (c) => {
    const id = c.params.id!;
    const project = d.store.getProject(id);
    if (!project) throw new HttpError(404, "no such pond");
    if (project.kind !== "git") throw new HttpError(409, "this pond has no repository");
    return json(await d.pondStreams.cleanFinished(id));
  });

  // The Stream page's "Clean up": that one Stream's working copy, only when `cleanVerdict` allows it now; the branch stays.
  routes.route("POST", "/native/ponds/:id/streams/:streamId/clean", async (c) => {
    const id = c.params.id!;
    const project = d.store.getProject(id);
    if (!project) throw new HttpError(404, "no such pond");
    if (project.kind !== "git") throw new HttpError(409, "this pond has no repository");
    const result = await d.pondStreams.cleanStream(id, c.params.streamId!);
    if (!result) throw new HttpError(404, "no such stream");
    return json(result);
  });

  routes.route("GET", "/native/projects/:id/changes", async (c) => {
    // Read-only: every Duck's changed files in the Pond by Stream, plus Main's uncommitted work.
    // `?cached=1` answers the held list at once (and refreshes behind it); the Mac draws it, then asks again for the current one.
    const reply = await d.pondChanges.read(c.params.id!, { cached: c.query.get("cached") === "1" });
    if (!reply) throw new HttpError(404, "no such project");
    return json(reply);
  });
  routes.route("GET", "/native/projects/:id/threads", (c) => {
    // Every non-archived chat of one project, newest first (the phone's pond page; the fleet snapshot only holds the
    // newest 100 native chats). Rows carry only what a thread row and its stream need.
    const id = c.params.id!;
    const project = store.getProject(id);
    if (!project) throw new HttpError(404, "no such project");
    const limit = Math.min(500, Math.max(1, Number(c.query.get("limit")) || 200));
    const streams = new Map(store.listWorkspaces(id).map((w) => [w.id, w] as const));
    const rows = store
      .listSessions()
      .filter((s) => !s.archivedAt && (s.workspaceId ? streams.has(s.workspaceId) : s.cwd === project.rootPath))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.id.localeCompare(b.id));
    return json({
      total: rows.length,
      threads: rows.slice(0, limit).map((s) => {
        const w = s.workspaceId ? streams.get(s.workspaceId) : undefined;
        return {
          key: `squeak-native:${s.id}`,
          title: s.title ?? "",
          state: toFleetState(s.status, s.lastTurnEndedAt),
          updatedAt: s.updatedAt,
          cwd: s.cwd,
          ...(w ? { workspaceTitle: w.title, branch: w.branch } : {}),
          ...(s.duckId ? { duckId: s.duckId } : {}),
        };
      }),
    });
  });

  routes.route("GET", "/native/projects/:id/history", async (c) => {
    // "Turn on version history" for a plain-folder pond. GET says what a first commit would take.
    const id = c.params.id!;
    try {
      const project = store.getProject(id);
      if (!project) throw new HttpError(404, "no such project");
      return json({
        kind: project.kind,
        ...(project.kind === "folder" ? { preview: await d.history.preview(id) } : {}),
      });
    } catch (error) {
      if (error instanceof HistoryError) return json({ error: error.message }, error.status);
      throw error;
    }
  });
  routes.route("POST", "/native/projects/:id/history", async (c) => {
    // POST runs it, and commits what is in the folder only when the body carries `commit: true` (the person confirmed).
    try {
      const b = await c.body();
      if (b.commit !== undefined && typeof b.commit !== "boolean")
        throw new HttpError(400, "commit must be true or false");
      return json(await d.history.enableWithNote(c.params.id!, { commit: b.commit === true }));
    } catch (error) {
      if (error instanceof HistoryError) return json({ error: error.message }, error.status);
      throw error;
    }
  });
  routes.route("POST", "/native/projects/:id/git-pond", async (c) => {
    // "Make it a Git Pond": version history, a GitHub repo under the Owner's account (private unless asked), a push.
    try {
      const b = await c.body();
      if (b.visibility !== undefined && b.visibility !== "private" && b.visibility !== "public")
        throw new HttpError(400, "visibility must be private or public");
      return json(await d.gitPond.make(c.params.id!, b.visibility === "public" ? "public" : "private"));
    } catch (error) {
      if (error instanceof HistoryError) return json({ error: error.message }, error.status);
      throw error;
    }
  });

  routes.route("GET", "/native/projects/:id/branches", async (c) =>
    json(await pickers.branches(c.params.id!, { fetch: c.query.get("fetch") === "1" })),
  );
  routes.route("GET", "/native/projects/:id/pulls", async (c) => json(await pickers.pulls(c.params.id!)));
  routes.route("GET", "/native/projects/:id/issues", async (c) => json(await pickers.issues(c.params.id!)));
  routes.route("GET", "/native/projects/:id/suggest-stream", (c) => {
    const project = store.getProject(c.params.id!);
    if (!project) throw new HttpError(404, "no such project");
    return json(workspaces.suggest(project));
  });
}
