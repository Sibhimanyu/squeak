// The NativeServer's Room routes (a pond's feed page, a person's post, and the moments that need a person), moved out of
// its ladder unchanged. It owns parsing and error sentences only; the Room does the work. The live stream and the
// attachment download stay in the ladder (they write their own bytes); Task routes are in tasks.ts.
import { HttpError, json } from "../../shared/router.js";
import { flag } from "../../squeak/flags.js";
import { parseActionKey } from "../action-key.js";
import { isSqueakLine, RoomError, type Room } from "../room.js";
import { ROOM_ATTACH_BODY_BYTES } from "../room-attachments.js";
import { ownerAway } from "../room-away.js";
import { roomMoments } from "../room-moments.js";
import type { RoomView } from "../room-view.js";
import type { Attention, AttentionView } from "../attention.js";
import { pondUnread } from "../room-unread.js";
import { buildTasksView } from "../tasks-view.js";
import type { RoomTasks } from "../room-tasks.js";
import type { WorkReader } from "../work-state/index.js";
import type { NativeStore, RoomPostRow } from "../store.js";
import { registerDuckThreadRoutes, type DuckThreadRouteDeps } from "./duck-thread.js";
import type { NativeRoutes } from "./http-adapter.js";

export interface RoomRouteDeps extends Omit<DuckThreadRouteDeps, "room" | "store"> {
  store: NativeStore;
  room: Room;
  tasks: RoomTasks;
  /** What is in a Room: the page, the moments and the away list all read it. */
  view: RoomView;
  /** What the person has seen and what needs them: the unread routes, the Room page and the thread read it. */
  attention: Attention;
  /** WorkState's reads: the Tasks tool's "Ducks right now" strip takes each Duck's working and Need from it. */
  work?: Pick<WorkReader, "ducksOf">;
  /** The names of the pond's members as the last directory read held them (none before the first read). */
  memberNames(projectId: string): string[];
  /** The Room mirror's inbound: its answer, or null when no mirror is running. */
  mirrorInbound?(
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> | Record<string, unknown> | null;
}

export function registerRoomRoutes(routes: NativeRoutes, d: RoomRouteDeps): void {
  const { store, room, tasks, view, attention } = d;
  registerDuckThreadRoutes(routes, { ...d, store, room });

  routes.route("GET", "/native/projects/:id/room/moments", (c) => {
    // The Room moments that need a person (Telegram and Cliq read these; room-moments.ts). Read-only: it does not
    // mark the Room viewed, so polling never hides a notification from the Room's own unread count.
    const id = c.params.id!;
    const project = store.getProject(id);
    if (!project) throw new HttpError(404, "no such project");
    const raw = c.query.get("since");
    if (raw !== null && !/^\d+$/.test(raw)) throw new HttpError(400, "since must be a whole number");
    return json(
      roomMoments({
        store,
        room,
        projectId: id,
        pondName: project.name,
        since: raw === null ? 0 : Number(raw),
        view,
        people: d.memberNames(id),
      }),
    );
  });

  // The Room mirror (src/mirror, src/cliq/cliq-mirror.ts): the daemon forwards what Cliq's relay records carried. The
  // mirror decides who may speak; this only passes the body on. 404 when no Pond is bound, so nothing is reachable.
  routes.route("POST", "/native/mirror/inbound", async (c) => {
    const answer = await d.mirrorInbound?.(await c.body());
    if (!answer) throw new HttpError(404, "no mirror is running");
    return json(answer);
  });

  // 19.7 (flag `roomPostThreads`): the person's own place in each Pond's Room, for the sidebar's count and the mention notice.
  // The Mac asks; the daemon holds the markers (a Pond feed seq, forward only) and counts, so no surface decides.
  routes.route("GET", "/native/room/unread", () => {
    if (!flag("roomPostThreads")) throw new HttpError(404, "unread is not on");
    return json({
      ponds: store.listProjects().map((p) => ({
        ...pondUnread(attention, p.id),
        attention: { ...attention.read([`pond:${p.id}`])[`pond:${p.id}`], header: attention.header(p.id) },
      })),
    });
  });
  routes.route("GET", "/native/projects/:id/room/read", (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    if (!flag("roomPostThreads")) throw new HttpError(404, "unread is not on");
    return json(pondUnread(attention, id));
  });
  for (const [path, kind, key] of [
    ["read", "read", "readUpTo"],
    ["notified", "notified", "notifiedUpTo"],
  ] as const) {
    routes.route("PUT", `/native/projects/:id/room/${path}`, async (c) => {
      const id = c.params.id!;
      if (!store.getProject(id)) throw new HttpError(404, "no such project");
      if (!flag("roomPostThreads")) throw new HttpError(404, "unread is not on");
      const b = await c.body();
      const seq = b[key];
      if (Object.keys(b).some((k) => k !== key)) throw new HttpError(400, "unknown key");
      if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0)
        throw new HttpError(400, `${key} must be a whole number`);
      // The old routes are adapters over Attention: `read` is a screen report that is gone again at once (a marker move,
      // not a place on screen), `notified` moves the mention marker. Neither goes past the newest post.
      const scope = `pond:${id}` as const;
      if (kind === "read") {
        attention.apply({ t: "screen", conn: `legacy:${id}`, shown: [{ scope, through: seq, atBottom: true }] });
        attention.apply({ t: "closed", conn: `legacy:${id}` });
        return json({ [key]: attention.marker(scope).readUpTo });
      }
      return json({ [key]: attention.notified(scope, seq) });
    });
  }

  // Room v3: "while you were away", from the person's read marker (room-away.ts). Read-only: it never moves the marker.
  routes.route("GET", "/native/projects/:id/room/away", (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    const raw = c.query.get("since");
    if (raw !== null && !/^\d+$/.test(raw)) throw new HttpError(400, "since must be a whole number");
    return json(ownerAway({ store, view }, id, raw === null ? undefined : Number(raw)));
  });

  // L9 quick-send: what the popup's "@" completes from, and the Ponds the person can post in. Read-only, token-gated like
  // every native route. The Ducks are the Pond's OPEN ones (a Closed Duck is not mentioned); the colour is its seed.
  routes.route("GET", "/native/projects/:id/mentionables", (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    return json({
      ducks: room
        .listDucks(id)
        .filter((duck) => duck.open)
        .map((duck) => ({ id: duck.id, name: duck.name, colourSeed: duck.colourSeed, open: true })),
      members: d.memberNames(id).map((name) => ({ name })),
    });
  });
  routes.route("GET", "/native/quick-send/ponds", () => {
    const ponds = store.listProjects().map((p) => {
      const lastActiveAt = room.listDucks(p.id).reduce((m, duck) => Math.max(m, duck.lastActiveAt), 0);
      return { id: p.id, name: p.name, lastActiveAt: Math.max(lastActiveAt, Date.parse(p.createdAt) || 0) };
    });
    return json({ ponds: ponds.sort((a, b) => b.lastActiveAt - a.lastActiveAt || a.id.localeCompare(b.id)) });
  });

  // The Tasks tool: three lanes, the Ducks' strip and a summary, all decided in tasks-view.ts. Read-only: it does not mark the Room viewed.
  routes.route("GET", "/native/projects/:id/tasks", (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    const views = new Map((d.work?.ducksOf(id) ?? []).map((v) => [v.sessionId, v]));
    const ducks = store
      .listDucks(id)
      .filter((d) => d.state === "open" && d.currentSessionId && (d.name ?? "").trim())
      .flatMap((d) => {
        const s = store.getSession(d.currentSessionId!);
        if (!s || s.archivedAt) return [];
        const at = Date.parse(s.lastTurnEndedAt ?? s.updatedAt);
        const v = views.get(s.id);
        return [
          {
            sessionId: s.id,
            name: d.name!.trim(),
            status: s.status,
            activeAt: Number.isFinite(at) ? at : 0,
            ...(v ? { working: v.working, needsYou: !!v.need } : {}),
          },
        ];
      });
    return json({ tasksView: buildTasksView({ items: view.read(id).tasks, ducks, now: Date.now() }) });
  });

  routes.route("GET", "/native/projects/:id/room", (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    const num = (k: string): number | undefined => {
      const raw = c.query.get(k);
      if (raw === null) return undefined;
      const n = Number(raw);
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n)) throw new HttpError(400, `${k} must be a whole number`);
      return n;
    };
    const since = num("since");
    const before = num("before");
    const limit = num("limit");
    room.markViewed(id);
    const threads: Record<string, AttentionView> = {};
    for (const duck of store.listDucks(id)) {
      if (duck.state === "open") threads[duck.id] = attention.read([`thread:${duck.id}`])[`thread:${duck.id}`]!;
    }
    const read = view.read(id, {
      page: {
        ...(since !== undefined ? { since } : {}),
        ...(before !== undefined ? { before } : {}),
        ...(limit !== undefined ? { limit } : {}),
      },
    });
    return json({
      // 19.5: a Mac that reads this knows replies and reactions are served (it draws them even before the first one).
      ...(flag("roomPostThreads") ? { postThreads: true } : {}),
      posts: room.toPosts(id, read.rows),
      latestSeq: read.latestSeq,
      ...room.pageExtras(id, { empty: read.rows.length === 0, ...(before !== undefined ? { before } : {}) }),
      tasks: read.tasks,
      shelf: tasks.shelf(id),
      // Additive: the Pond's place and the header counts, and each open Duck's thread (the Mac counts nothing).
      attention: { pond: attention.read([`pond:${id}`])[`pond:${id}`], threads, header: attention.header(id) },
    });
  });
  // 19.5 (flag `roomPostThreads`): one thread's posts, its first post and every reply (a Duck's Task updates too), oldest first.
  routes.route("GET", "/native/projects/:id/room/threads/:postId", (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    if (!flag("roomPostThreads")) throw new HttpError(404, "threads are not on");
    const rows = store.roomThreadPosts(id, c.params.postId!).filter((r) => !isSqueakLine(r));
    if (rows.length === 0) throw new HttpError(404, "no such post");
    return json({ posts: room.toPosts(id, rows) });
  });
  routes.route("POST", "/native/projects/:id/room", async (c) => {
    const id = c.params.id!;
    if (!store.getProject(id)) throw new HttpError(404, "no such project");
    const b = await c.body(ROOM_ATTACH_BODY_BYTES);
    const unknown = Object.keys(b).filter(
      (k) =>
        k !== "text" &&
        k !== "level" &&
        k !== "attachments" &&
        k !== "replyTo" &&
        k !== "threadOf" &&
        k !== "context" &&
        k !== "key",
    );
    if (b.replyTo !== undefined && typeof b.replyTo !== "string") throw new HttpError(400, "replyTo must be text");
    if (b.threadOf !== undefined && typeof b.threadOf !== "string") throw new HttpError(400, "threadOf must be text");
    if (unknown.length > 0) throw new HttpError(400, `unknown key: ${unknown[0]}`);
    // 21.7a: a keyed post is `c-<key>`, so a retry finds the stored post and returns it (never a second post).
    const key = parseActionKey(b.key);
    if (b.level !== undefined && b.level !== "room" && b.level !== "agents") {
      throw new HttpError(400, "level must be room or agents");
    }
    try {
      const post = room.personPost(
        id,
        b.text === undefined && b.attachments !== undefined ? "" : b.text,
        b.level === "agents" ? "agents" : "room",
        b.attachments,
        b.replyTo as string | undefined,
        key ? `c-${key}` : undefined,
        b.threadOf as string | undefined,
        b.context,
      );
      return json({ post: room.toPosts(id, [post])[0] }, 201);
    } catch (error) {
      if (error instanceof RoomError) throw new HttpError(400, error.message);
      throw error;
    }
  });
  // 19.5 (flag `roomPostThreads`): the Owner on this Mac reacts to a post with an emoji; the same call again takes it back.
  routes.route("POST", "/native/projects/:id/room/posts/:postId/reactions", async (c) => {
    const id = c.params.id!;
    const b = await c.body();
    if (Object.keys(b).some((k) => k !== "emoji")) throw new HttpError(400, "unknown key");
    return changePost(id, c.params.postId!, (post) => room.toggleReaction(post, "owner", b.emoji));
  });
  // 19.4 (flag `roomPostThreads`): the Owner on this Mac edits or deletes a post. Their own; deleting any post is theirs too.
  routes.route("PATCH", "/native/projects/:id/room/posts/:postId", async (c) => {
    const id = c.params.id!;
    const b = await c.body();
    if (typeof b.text !== "string") throw new HttpError(400, "text must be text");
    if (Object.keys(b).some((k) => k !== "text")) throw new HttpError(400, "unknown key");
    return changePost(id, c.params.postId!, (post) => room.editPost(post, { kind: "person", id: "owner" }, b.text));
  });
  routes.route("DELETE", "/native/projects/:id/room/posts/:postId", (c) =>
    changePost(c.params.id!, c.params.postId!, (post) => room.deletePost(post, { kind: "person", id: "owner" })),
  );
  function changePost(projectId: string, postId: string, run: (postId: string) => RoomPostRow) {
    if (!store.getProject(projectId)) throw new HttpError(404, "no such project");
    if (store.roomPostById(postId)?.projectId !== projectId) throw new HttpError(404, "no such post");
    try {
      return json({ post: room.toPosts(projectId, [run(postId)])[0] });
    } catch (error) {
      if (error instanceof RoomError) throw new HttpError(400, error.message);
      throw error;
    }
  }
}
