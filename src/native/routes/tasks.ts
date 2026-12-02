// The NativeServer's Room Task routes (make a Task from a message, act on one), moved out of its ladder unchanged. It
// owns parsing and error sentences only; RoomTasks does the work and decides what a Task may do.
import { HttpError, json } from "../../shared/router.js";
import { parseActionKey } from "../action-key.js";
import { TaskError, type RoomTasks } from "../room-tasks.js";
import type { NativeStore } from "../store.js";
import type { NativeRoutes } from "./http-adapter.js";

export interface TaskRouteDeps {
  store: NativeStore;
  tasks: RoomTasks;
}

export function registerTaskRoutes(routes: NativeRoutes, d: TaskRouteDeps): void {
  const { store, tasks } = d;

  routes.route("POST", "/native/projects/:id/room/tasks", async (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    const b = await c.body();
    try {
      const unknown = Object.keys(b).filter((k) => k !== "messageId" && k !== "parentTaskId");
      if (unknown.length > 0) throw new HttpError(400, `unknown key: ${unknown[0]}`);
      return json({ task: tasks.fromMessage(id, b.messageId, b.parentTaskId) }, 201);
    } catch (error) {
      if (error instanceof TaskError) throw new HttpError(error.status, error.message);
      throw error;
    }
  });
  // 21.7a: a keyed action is done once per Task. A retry (the key is in the ledger) changes nothing and answers with the
  // Task as it is now; one that arrives while the first still runs waits for it and shares its answer.
  const running = new Map<string, Promise<unknown>>();
  routes.route("POST", "/native/projects/:id/room/tasks/:taskId", async (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    const { key: rawKey, ...b } = await c.body();
    const key = parseActionKey(rawKey);
    const taskId = decodeURIComponent(c.params.taskId!);
    try {
      if (!key) return json({ task: await tasks.act(id, taskId, b) });
      const scope = `task:${taskId}`;
      const inflight = running.get(`${scope}\n${key}`);
      if (inflight) await inflight.catch(() => undefined);
      if (store.idempotencyGet(scope, key) !== undefined) {
        const found = tasks.get(taskId);
        if (!found || found.projectId !== id) throw new TaskError("No such job.", 404);
        return json({ task: found.task });
      }
      const run = tasks.act(id, taskId, b);
      running.set(`${scope}\n${key}`, run);
      try {
        const task = await run;
        store.idempotencyPut(scope, key, "done", Date.now());
        return json({ task });
      } finally {
        running.delete(`${scope}\n${key}`);
      }
    } catch (error) {
      if (error instanceof TaskError) throw new HttpError(error.status, error.message);
      throw error;
    }
  });
}
