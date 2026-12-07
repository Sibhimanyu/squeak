// The NativeServer's Duck routes (a Pond's ducks, a duck by id, and a chat's own duck name and open state), moved out of
// its ladder unchanged. It owns parsing and error sentences only; the Room, Placement and ChatStarter do the work.
import { HttpError, json } from "../../shared/router.js";
import { isBusyStatus } from "../../shared/chat-status.js";
import type { ChatStarter } from "../chat-starter.js";
import type { SessionHost } from "../host.js";
import { ducksOwnBranch, parsePlace, PlacementError, type Placement } from "../placement.js";
import { RoomError, type Room } from "../room.js";
import type { NativeStore } from "../store.js";
import type { NativeRoutes } from "./http-adapter.js";

export interface DuckRouteDeps {
  host: SessionHost;
  store: NativeStore;
  room: Room;
  placement: Placement;
  starter: ChatStarter;
}

export function registerDuckRoutes(routes: NativeRoutes, d: DuckRouteDeps): void {
  const { host, store, room, placement, starter } = d;

  routes.route("GET", "/native/projects/:id/ducks", (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    return json({ ducks: room.listDucks(id), counts: room.duckCounts(id) });
  });
  routes.route("POST", "/native/projects/:id/ducks", async (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    const b = await c.body();
    const unknown = Object.keys(b).filter((k) => k !== "name" && k !== "role");
    if (unknown.length > 0) throw new HttpError(400, `unknown key: ${unknown[0]}`);
    try {
      return json({ duck: room.createDuck(id, b) }, 201);
    } catch (error) {
      if (error instanceof RoomError) throw new HttpError(400, error.message);
      throw error;
    }
  });

  routes.route("PATCH", "/native/ducks/:id", async (c) => {
    const id = c.params.id!;
    if (!store.duckRow(id)) throw new HttpError(404, "no such duck");
    const b = await c.body();
    const unknown = Object.keys(b).filter((k) => k !== "name" && k !== "role");
    if (unknown.length > 0) throw new HttpError(400, `unknown key: ${unknown[0]}`);
    if (b.name === undefined && b.role === undefined) throw new HttpError(400, "name or role is required");
    try {
      room.setDuckById(id, b);
      return json({ duck: room.duckView(store.duckRow(id)!) });
    } catch (error) {
      if (error instanceof RoomError) throw new HttpError(400, error.message);
      throw error;
    }
  });
  routes.route("DELETE", "/native/ducks/:id", (c) => {
    // "Delete Duck…": the duck goes for good (its chats stay in history, archived). Refused while one of its chats is busy.
    const id = c.params.id!;
    const duck = store.duckRow(id);
    if (!duck) throw new HttpError(404, "no such duck");
    const busy = store
      .duckSessionIds(id)
      .map((sid) => store.getSession(sid))
      .filter((s) => s && !s.archivedAt && isBusyStatus(s.status));
    if (busy.length > 0) throw new HttpError(409, "This duck is working or waiting on you. Stop it first.");
    for (const sid of store.deleteDuck(id))
      host.emit("event", {
        type: "archived",
        sessionId: sid,
        archived: true,
        archivedAt: new Date().toISOString(),
      } as never);
    return json({ ok: true, deleted: true });
  });
  routes.route("POST", "/native/ducks/:id/state", async (c) => {
    const id = c.params.id!;
    if (!store.duckRow(id)) throw new HttpError(404, "no such duck");
    const b = await c.body();
    const unknown = Object.keys(b).filter((k) => k !== "open");
    if (unknown.length > 0) throw new HttpError(400, `unknown key: ${unknown[0]}`);
    if (typeof b.open !== "boolean") throw new HttpError(400, "open must be true or false");
    const open = room.presence.set(id, b.open, "person");
    return json({ open, duck: room.duckView(store.duckRow(id)!) });
  });
  routes.route("POST", "/native/ducks/:id/place", async (c) => {
    const id = c.params.id!;
    const duck = store.duckRow(id);
    if (!duck) throw new HttpError(404, "no such duck");
    if (!ducksOwnBranch()) throw new HttpError(400, "place needs ducksOwnBranch (SQUEAK_DUCKS_OWN_BRANCH) turned on");
    const b = await c.body();
    const unknown = Object.keys(b).filter((k) => k !== "place" && k !== "message");
    if (unknown.length > 0) throw new HttpError(400, `unknown key: ${unknown[0]}`);
    if (b.message !== undefined && typeof b.message !== "string") throw new HttpError(400, "message must be text");
    let want;
    try {
      want = parsePlace(b.place);
    } catch (error) {
      if (error instanceof PlacementError) throw new HttpError(error.status, error.message);
      throw error;
    }
    const current = duck.currentSessionId ? store.getSession(duck.currentSessionId) : null;
    if (!current) throw new HttpError(409, "this duck has no chat to move yet");
    if (current.status === "working" || current.status === "stopping") {
      throw new HttpError(409, "this duck is working: wait for it to finish");
    }
    try {
      const moved = await placement.move(
        current.id,
        want,
        (spec) => starter.create({ ...spec, origin: { kind: "handoff", fromSessionId: current.id } }),
        b.message as string | undefined,
      );
      return json({ sessionId: (moved.session ?? current).id });
    } catch (error) {
      if (error instanceof PlacementError) throw new HttpError(error.status, error.message);
      throw error;
    }
  });

  routes.route("PATCH", "/native/sessions/:id/duck", async (c) => {
    const id = c.params.id!;
    if (!store.getSession(id)) throw new HttpError(404, "no such session");
    const b = await c.body();
    const unknown = Object.keys(b).filter((k) => k !== "name" && k !== "role");
    if (unknown.length > 0) throw new HttpError(400, `unknown key: ${unknown[0]}`);
    if (b.name === undefined && b.role === undefined) throw new HttpError(400, "name or role is required");
    try {
      return json(room.setDuck(id, b));
    } catch (error) {
      if (error instanceof RoomError) throw new HttpError(400, error.message);
      throw error;
    }
  });
  routes.route("POST", "/native/sessions/:id/state", async (c) => {
    const id = c.params.id!;
    if (!store.getSession(id)) throw new HttpError(404, "no such session");
    const b = await c.body();
    const unknown = Object.keys(b).filter((k) => k !== "open");
    if (unknown.length > 0) throw new HttpError(400, `unknown key: ${unknown[0]}`);
    if (typeof b.open !== "boolean") throw new HttpError(400, "open must be true or false");
    return json({ open: room.presence.setForSession(id, b.open) });
  });
}
