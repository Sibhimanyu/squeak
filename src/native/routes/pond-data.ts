// The NativeServer's routes for what a pond keeps for its ducks and its owner (the Notebook, the Duck roles, the backlog
// and routines), moved out of its ladder unchanged. It owns parsing and error sentences only; PondNotebook, ChatStarter
// and Planner do the work and decide what is allowed.
import { HttpError, json } from "../../shared/router.js";
import type { ChatStarter } from "../chat-starter.js";
import type { Planner } from "../planner.js";
import type { MemorySeen } from "../memory-seen.js";
import { NotebookError, type PondNotebook } from "../pond-notebook.js";
import { parsePondSetup, PondSetupError, pondSetupOf, rememberPondSetup } from "../pond-setup.js";
import type { PondBoard } from "../pond-board.js";
import type { NativeStore } from "../store.js";
import type { NativeRoutes } from "./http-adapter.js";

export interface PondDataRouteDeps {
  store: NativeStore;
  notebook: PondNotebook;
  /** Absent without a support dir: the unseen count is then 0 everywhere and opening does nothing. */
  memorySeen: MemorySeen | null;
  /** The Board (spec 30); null in a host built without one. */
  board: PondBoard | null;
  starter: ChatStarter;
  planner: Planner;
}

export function registerPondDataRoutes(routes: NativeRoutes, d: PondDataRouteDeps): void {
  const { store, notebook, planner } = d;

  routes.route("GET", "/native/projects/:id/roles", (c) => {
    // Duck roles for the picker (spec 22.7): the Pond's files first, then the person's own, and the files skipped.
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    return json(d.starter.roles(id));
  });

  // The model setup the Pond last started a Duck with (the one model control): new Ducks default to it. `{ setup: null }`
  // until one was chosen; a PUT with `{ setup: null }` forgets it.
  routes.route("GET", "/native/projects/:id/model-setup", (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    return json({ setup: pondSetupOf(store, id) });
  });
  routes.route("PUT", "/native/projects/:id/model-setup", async (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    const body = await c.body();
    try {
      const setup = body.setup === null ? null : parsePondSetup(body.setup);
      rememberPondSetup(store, id, setup);
      return json({ setup });
    } catch (error) {
      if (error instanceof PondSetupError) throw new HttpError(400, error.message);
      throw error;
    }
  });

  // The pond's shared Notebook: the owner reads and edits it (a duck adds through the remember tool).
  routes.route("GET", "/native/projects/:id/notebook", (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    return json(notebook.view(id));
  });
  routes.route("PUT", "/native/projects/:id/notebook", async (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    const body = await c.body();
    try {
      return json(notebook.replace(id, body.entries));
    } catch (error) {
      if (error instanceof NotebookError) throw new HttpError(error.status, error.message);
      throw error;
    }
  });

  // The pond's Memory, per entry (10.1). These routes are the Owner's own (token holders): a Member reads through the
  // shared documents, never here, and the service refuses any role but the Owner for a write all the same.
  const asOwner = { role: "owner" } as const;
  const memoryRoute = <T>(fn: () => T): T => {
    try {
      return fn();
    } catch (error) {
      if (error instanceof NotebookError) throw new HttpError(error.status, error.message);
      throw error;
    }
  };
  const pondOf = (id: string): string => {
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    return id;
  };
  routes.route("GET", "/native/projects/:id/memory", (c) =>
    json(notebook.memory(pondOf(c.params.id!), d.memorySeen?.seenAt(c.params.id!))),
  );
  routes.route("POST", "/native/projects/:id/memory", async (c) => {
    const id = pondOf(c.params.id!);
    const body = await c.body();
    return json({ entry: memoryRoute(() => notebook.addEntry(id, body.text, asOwner, body.topic)) }, 201);
  });
  routes.route("PATCH", "/native/projects/:id/memory/:entryId", async (c) => {
    const id = pondOf(c.params.id!);
    const body = await c.body();
    return json({
      entry: memoryRoute(() => notebook.editEntry(id, c.params.entryId!, body.text, asOwner, body.topic)),
    });
  });
  routes.route("DELETE", "/native/projects/:id/memory/:entryId", (c) => {
    const id = pondOf(c.params.id!);
    memoryRoute(() => notebook.deleteEntry(id, c.params.entryId!, asOwner));
    return json({ ok: true });
  });

  // memory.unseen (10.3): the count of Duck entries since this person last opened Memory. Reading the list is not
  // opening it (state polls and previews read it); the surface calls `seen` when the person actually opens Memory.
  routes.route("GET", "/native/memory-unseen", () => {
    const memoryUnseen = d.memorySeen
      ? d.memorySeen.all()
      : Object.fromEntries(store.listProjects().map((p) => [p.id, 0]));
    return json({ memoryUnseen });
  });
  // The Board of every Pond (spec 30), computed here from the host's facts; the daemon folds it into `/state.pondBoard`.
  routes.route("GET", "/native/board", () => json({ board: d.board?.all() ?? {} }));
  routes.route("POST", "/native/projects/:id/memory/seen", (c) => {
    d.memorySeen?.markSeen(pondOf(c.params.id!));
    return json({ ok: true });
  });

  routes.route("GET", "/native/projects/:id/backlog", (c) => json({ backlog: planner.backlog(c.params.id!) }));
  routes.route("POST", "/native/projects/:id/backlog", async (c) =>
    json({ item: planner.addBacklog(c.params.id!, await c.body()) }, 201),
  );
  routes.route("GET", "/native/projects/:id/routines", (c) => json({ routines: planner.routines(c.params.id!) }));
  routes.route("POST", "/native/projects/:id/routines", async (c) =>
    json({ routine: planner.addRoutine(c.params.id!, await c.body()) }, 201),
  );
  routes.route("DELETE", "/native/backlog/:id", (c) => {
    planner.removeBacklog(c.params.id!);
    return json({ ok: true });
  });
  routes.route("POST", "/native/backlog/:id/start", async (c) =>
    json({ session: await planner.startBacklog(c.params.id!, await c.body()) }, 201),
  );
  routes.route("PATCH", "/native/routines/:id", async (c) =>
    json({ routine: planner.updateRoutine(c.params.id!, await c.body()) }),
  );
  routes.route("DELETE", "/native/routines/:id", (c) => {
    planner.removeRoutine(c.params.id!);
    return json({ ok: true });
  });
  routes.route("POST", "/native/routines/:id/run", async (c) =>
    json({ session: await planner.runRoutine(c.params.id!) }, 201),
  );
}
