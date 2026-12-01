// The NativeServer's Room Task routes (make a Task from a message, act on one), moved out of its ladder unchanged. It
// owns parsing and error sentences only; RoomTasks does the work and decides what a Task may do.
import { HttpError, json } from "../../shared/router.js";
import { TaskError, type RoomTasks } from "../room-tasks.js";
import type { NativeStore } from "../store.js";
import type { NativeRoutes } from "./http-adapter.js";

export interface TaskRouteDeps {
  store: NativeStore;
  jobs: RoomTasks;
}

export function registerTaskRoutes(routes: NativeRoutes, d: TaskRouteDeps): void {
  const { store, jobs } = d;

  routes.route("POST", "/native/projects/:id/room/tasks", async (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    const b = await c.body();
    try {
      const unknown = Object.keys(b).filter((k) => k !== "messageId" && k !== "parentTaskId");
      if (unknown.length > 0) throw new HttpError(400, `unknown key: ${unknown[0]}`);
      return json({ task: jobs.fromMessage(id, b.messageId, b.parentTaskId) }, 201);
    } catch (error) {
      if (error instanceof TaskError) throw new HttpError(error.status, error.message);
      throw error;
    }
  });
  routes.route("POST", "/native/projects/:id/room/tasks/:taskId", async (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    const b = await c.body();
    try {
      return json({ task: await jobs.act(id, decodeURIComponent(c.params.taskId!), b) });
    } catch (error) {
      if (error instanceof TaskError) throw new HttpError(error.status, error.message);
      throw error;
    }
  });
}
