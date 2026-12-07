// The NativeServer's chat routes (`/native/sessions/...`), moved out of its ladder unchanged. It owns parsing and error
// sentences only; behaviour lives in the host, store and git actions. The live stream, interrupt and mode stay in the
// ladder (the stream is SSE; interrupt and mode answer any number of extra segments), and so does the Duckling stop's
// "POST only" answer to the other methods; Duck routes are in ducks.ts.
import { checkWorkSplit, splitBrief } from "../../fleet/work-split.js";
import { HttpError, json } from "../../shared/router.js";
import { parseActionKey } from "../action-key.js";
import type { GitActions } from "../git-actions.js";
import type { SessionHost } from "../host.js";
import { PlacementError } from "../placement.js";
import type { Room } from "../room.js";
import type { RoomTasks } from "../room-tasks.js";
import { discoverSlashEntries, slashListFor } from "../slash-commands.js";
import type { NativeStore } from "../store.js";
import { GIT_ACTIONS, type GitAction } from "../types.js";
import { str, type NativeRoutes } from "./http-adapter.js";

export interface SessionRouteDeps {
  host: SessionHost;
  store: NativeStore;
  room: Room;
  git: GitActions;
  /** Room v3: a request answered here is stamped on its Task's card too. */
  tasks?: RoomTasks;
  createSession(body: Record<string, unknown>): Promise<unknown>;
  /** A Duck woken from Closed gets its working copy back (see `NativeServer.restoreWoken`). */
  restoreWoken(sessionId: string): Promise<void>;
  returnToPond(sessionId: string): Promise<{
    place: { kind: string; cwd: string; branch: string | null };
    session: unknown;
  }>;
  diskSlashEntries(cwd: string | null): ReturnType<typeof discoverSlashEntries>;
}

const isJson = (type: string | undefined): boolean => /^application\/json\b/i.test(type ?? "");

export function registerSessionRoutes(routes: NativeRoutes, d: SessionRouteDeps): void {
  const { host, store, room, git } = d;

  routes.route("GET", "/native/sessions", () => json({ sessions: host.list() }));
  routes.route("POST", "/native/sessions", async (c) => json({ session: await d.createSession(await c.body()) }, 201));
  routes.route("GET", "/native/sessions/:id", (c) => {
    const s = host.get(c.params.id!);
    if (!s) throw new HttpError(404, "no such session");
    return json({ session: s });
  });
  routes.route("GET", "/native/sessions/:id/commands", (c) => {
    // The chat's whole `/` list: Squeak's built-ins first, then (Claude) its disk skills and commands.
    const s = store.getSession(c.params.id!);
    if (!s) throw new HttpError(404, "no such session");
    return json({ commands: slashListFor(s.agent, () => d.diskSlashEntries(s.cwd)) });
  });
  routes.route("POST", "/native/sessions/:id/ducklings/:duckling/stop", async (c) => {
    await host.stopDuckling(c.params.id!, c.params.duckling!);
    return json({ ok: true });
  });
  // A chat's permission request: allow, deny or allow edits for the chat (the id is the request's, not a chat's).
  routes.route("POST", "/native/requests/:id", async (c) => {
    const b = await c.body();
    if (b.decision !== "allow" && b.decision !== "deny" && b.decision !== "allowEditsForChat")
      throw new HttpError(400, "decision must be allow, deny or allowEditsForChat");
    if (b.scope !== undefined && b.scope !== "session") throw new HttpError(400, "scope must be session");
    if (b.rule !== undefined && b.scope !== "session") throw new HttpError(400, "rule needs scope session");
    // 21.7a: a keyed answer is given once. The same key again is a quiet no-op with the same success shape (not 409).
    const key = parseActionKey(b.key);
    const scope = `request:${c.params.id!}`;
    if (key) {
      const done = store.idempotencyGet(scope, key);
      if (done !== undefined) return json(JSON.parse(done) as object);
    }
    const rule = host.respond(c.params.id!, {
      decision: b.decision,
      ...(b.scope === "session" ? { scope: "session" as const } : {}),
      ...(b.rule !== undefined ? { rule: b.rule as never } : {}),
      ...(typeof b.message === "string" ? { message: b.message } : {}),
      ...(b.answers !== undefined ? { answers: b.answers } : {}),
    });
    d.tasks?.noteRequest(c.params.id!, b.decision, b.answers);
    const answered = rule ? { ok: true, rule } : { ok: true };
    if (key) store.idempotencyPut(scope, key, JSON.stringify(answered), Date.now());
    return json(answered);
  });
  routes.route("GET", "/native/sessions/:id/ducklings/:duckling", (c) => {
    const id = c.params.id!;
    if (!store.getSession(id)) throw new HttpError(404, "no such session");
    const detail = host.ducklingDetail(id, c.params.duckling!);
    if (!detail) throw new HttpError(404, "no such duckling");
    return json(detail);
  });

  routes.route("GET", "/native/sessions/:id/messages", (c) => {
    const id = c.params.id!;
    if (!store.getSession(id)) throw new HttpError(404, "no such session");
    const limit = Number(c.query.get("limit") ?? 500) || 500;
    const beforeParam = c.query.get("before");
    if (beforeParam !== null) {
      // The newest rows below a cursor ("latest": the tail), oldest first.
      const before = beforeParam === "latest" ? null : Number(beforeParam);
      if (before !== null && !Number.isFinite(before)) throw new HttpError(400, "before must be a number or latest");
      return json({ messages: store.messagesBefore(id, before, limit) });
    }
    const after = Number(c.query.get("after") ?? 0) || 0;
    const skip = (c.query.get("skip") ?? "").split(",").filter((k) => /^[A-Za-z0-9_/.-]{1,64}$/.test(k));
    return json({ messages: store.messagesAfter(id, after, limit, skip) });
  });
  routes.route("POST", "/native/sessions/:id/messages", async (c) => {
    const id = c.params.id!;
    const b = await c.body();
    const text = str(b.text);
    if (!text) throw new HttpError(400, "text is required");
    const mode = b.mode === "steer" ? "steer" : "queue";
    const clientNonce = str(b.clientNonce)?.slice(0, 80);
    // Set by the Mac's room composer for an @duck send: that turn is the room's (a direct chat's never is).
    const inRoom = b.room === true;
    // The person messaging a closed duck reopens it.
    if (room.presence.reopenForMessage(id)) await d.restoreWoken(id);
    return json(
      await host.send(id, text, {
        origin: { kind: "outside" },
        mode,
        ...(clientNonce ? { clientNonce } : {}),
        ...(inRoom ? { room: inRoom } : {}),
      }),
    );
  });

  // A Duck whose Stream folder is gone returns to the Pond (its main folder), history kept.
  routes.route("POST", "/native/sessions/:id/recover-stream", async (c) => {
    const id = c.params.id!;
    const b = await c.body();
    const unknown = Object.keys(b);
    if (unknown.length > 0) throw new HttpError(400, `unknown key: ${unknown[0]}`);
    if (!store.getSession(id)) throw new HttpError(404, "no such session");
    if (!host.streamMissingOf(store.getSession(id)!)) {
      throw new HttpError(409, "This chat's folder is there, so there is nothing to move.");
    }
    try {
      const moved = await d.returnToPond(id);
      return json({
        ok: true,
        place: moved.place.kind,
        cwd: moved.place.cwd,
        branch: moved.place.branch,
        session: moved.session,
      });
    } catch (error) {
      if (error instanceof PlacementError) throw new HttpError(error.status, error.message);
      throw error;
    }
  });

  routes.route("GET", "/native/sessions/:id/timeline", (c) => {
    const id = c.params.id!;
    if (!store.getSession(id)) throw new HttpError(404, "no such session");
    const num = (k: string): number | undefined => {
      const v = c.query.get(k);
      if (v === null || v === "") return undefined;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw new HttpError(400, `${k} must be a number`);
      return n;
    };
    const since = num("since");
    const turns = num("turns");
    const before = num("before");
    const limit = num("limit");
    return json(
      host.timelinePage(id, {
        ...(since !== undefined ? { since } : {}),
        ...(turns !== undefined ? { turns } : {}),
        ...(before !== undefined ? { before } : {}),
        ...(limit !== undefined ? { limit } : {}),
      }),
    );
  });
  routes.route("GET", "/native/sessions/:id/turns/:turnId", (c) => {
    // Open a Duck's chat at a turn (a Room item's `sessionId` + `turnId`): where the turn sits in the timeline.
    // Load the timeline with `since=<startSeq - 1>` to start at it. The turn's `RoomTurn.id` is `${id}:${turnId}`.
    const id = c.params.id!;
    if (!store.getSession(id)) throw new HttpError(404, "no such session");
    const turnId = decodeURIComponent(c.params.turnId!);
    const turn = room.sessionTurns(id).find((t) => t.turnId === turnId);
    if (!turn) throw new HttpError(404, "no such turn");
    return json({
      sessionId: id,
      turnId: turn.turnId,
      startSeq: turn.startSeq,
      startedAt: turn.startedAt,
      ...(turn.endedAt !== undefined ? { endedAt: turn.endedAt } : {}),
      ...(turn.outcome ? { outcome: turn.outcome } : {}),
    });
  });

  routes.route("POST", "/native/sessions/:id/warm", async (c) =>
    json({ ok: true, ...(await host.warm(c.params.id!)) }),
  );
  routes.route("POST", "/native/sessions/:id/keep-waiting", (c) => {
    if (!host.keepWaiting(c.params.id!)) throw new HttpError(404, "no such session");
    return json({ ok: true });
  });
  routes.route("POST", "/native/sessions/:id/compact", async (c) => {
    // The body is optional: older Macs send none.
    const b = isJson(c.req.headers["content-type"]) ? await c.body() : {};
    if (b.instructions !== undefined && typeof b.instructions !== "string") {
      throw new HttpError(400, "instructions must be a string");
    }
    const instructions = typeof b.instructions === "string" ? b.instructions.trim().slice(0, 2000) : "";
    return json(await host.compact(c.params.id!, instructions || undefined));
  });
  routes.route("POST", "/native/sessions/:id/dismiss-error", (c) => json(host.dismissError(c.params.id!)));
  routes.route("POST", "/native/sessions/:id/retry", async (c) => json(await host.retry(c.params.id!)));
  routes.route("POST", "/native/sessions/:id/handoff-draft", async (c) => json(await host.handoffDraft(c.params.id!)));
  routes.route("POST", "/native/sessions/:id/handoff", async (c) => {
    const summary = str((await c.body()).summary);
    if (!summary) throw new HttpError(400, "summary is required");
    return json({ session: await host.handoff(c.params.id!, summary) }, 201);
  });
  routes.route("POST", "/native/sessions/:id/title", async (c) => {
    const id = c.params.id!;
    const b = await c.body();
    const unknown = Object.keys(b).filter((k) => k !== "title");
    if (unknown.length > 0) throw new HttpError(400, `unknown key: ${unknown[0]}`);
    if (!store.getSession(id)) throw new HttpError(404, "no such session");
    let title: string;
    try {
      title = host.rename(id, b.title);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : "bad title");
    }
    return json({ ok: true, title });
  });
  for (const sub of ["archive", "unarchive"] as const) {
    routes.route("POST", `/native/sessions/:id/${sub}`, async (c) => {
      const id = c.params.id!;
      const b = await c.body();
      const unknown = Object.keys(b).filter((k) => !(sub === "archive" && k === "stop"));
      if (unknown.length > 0) throw new HttpError(400, `unknown key: ${unknown[0]}`);
      if (b.stop !== undefined && typeof b.stop !== "boolean") throw new HttpError(400, "stop must be true or false");
      if (!store.getSession(id)) throw new HttpError(404, "no such session");
      // Ducks have no archive: the old routes map to Closed (and reopened).
      // Closing a tab never answers for the Duck (ADR 0007): a Duck asking something keeps its question open, shown
      // in the Room and in Needs you. Only an explicit Stop stands it down (denying what it waits on).
      const open =
        sub === "archive"
          ? await room.presence.closeTab(id, { stop: b.stop === true }, (o) => host.standDown(id, o))
          : room.presence.openTab(id);
      return json({ ok: true, archived: false, open });
    });
  }
  routes.route("POST", "/native/sessions/:id/model", async (c) => {
    const id = c.params.id!;
    const b = await c.body();
    const model = str(b.model);
    if (!model) throw new HttpError(400, "model is required");
    if (b.effort !== undefined && b.effort !== null && typeof b.effort !== "string") {
      throw new HttpError(400, "effort must be a string or null");
    }
    // A preset picked in a Claude chat: its split becomes the brief on the next message ({} or null clears it).
    let brief: string | null | undefined;
    if (b.split !== undefined) {
      const agent = store.getSession(id)?.agent === "claude" ? "claude" : "codex";
      const checked = b.split === null ? { ok: true as const } : checkWorkSplit(agent, b.split);
      if (!checked.ok) throw new HttpError(400, checked.reason);
      brief = splitBrief(checked.split) ?? null;
    }
    await host.setModel(id, model, b.effort === undefined ? undefined : (b.effort as string | null) || null, brief);
    return json({ ok: true });
  });
  routes.route("GET", "/native/sessions/:id/requests", (c) => {
    const id = c.params.id!;
    if (!store.getSession(id)) throw new HttpError(404, "no such session");
    return json({ requests: store.openRequests(id) });
  });

  routes.route("GET", "/native/sessions/:id/comments", (c) => {
    const { key } = commentKey(store, c.params.id!);
    const file = c.query.get("file") || undefined;
    return json({ comments: store.diffComments(key, file) });
  });
  routes.route("POST", "/native/sessions/:id/comments", async (c) => {
    const id = c.params.id!;
    const { key } = commentKey(store, id);
    const b = await c.body();
    const file = str(b.file);
    const text = str(b.body);
    const line = b.line;
    if (!file || !text || typeof line !== "number" || !Number.isInteger(line) || line < 1) {
      throw new HttpError(400, "file, a line number from 1 and body are required");
    }
    const comment = store.addDiffComment({
      workspaceKey: key,
      sessionId: id,
      file,
      line,
      body: text.slice(0, 4000),
      author: "user",
    });
    return json({ comment }, 201);
  });
  routes.route("POST", "/native/sessions/:id/comments/:commentId/resolve", (c) => {
    const { key } = commentKey(store, c.params.id!);
    if (!store.resolveDiffComment(key, c.params.commentId!)) throw new HttpError(404, "no such open comment");
    return json({ ok: true });
  });

  routes.route("GET", "/native/sessions/:id/rules", (c) => json({ rules: host.rules(c.params.id!) }));
  routes.route("DELETE", "/native/sessions/:id/rules/:ruleId", (c) => {
    host.removeRule(c.params.id!, c.params.ruleId!);
    return json({ ok: true });
  });

  routes.route("GET", "/native/sessions/:id/pending", (c) => json({ pending: host.pendingItems(c.params.id!) }));
  routes.route("DELETE", "/native/sessions/:id/pending/:queued", (c) => {
    host.removeQueued(c.params.id!, c.params.queued!);
    return json({ ok: true });
  });
  routes.route("PATCH", "/native/sessions/:id/pending/:queued", async (c) => {
    const b = await c.body();
    const text = typeof b.text === "string" && b.text ? b.text : undefined;
    if (b.held !== undefined && typeof b.held !== "boolean") throw new HttpError(400, "held must be a boolean");
    if (text === undefined && b.held === undefined) throw new HttpError(400, "text or held is required");
    host.editQueued(c.params.id!, c.params.queued!, {
      ...(text !== undefined ? { text } : {}),
      ...(b.held !== undefined ? { held: b.held } : {}),
    });
    return json({ ok: true });
  });
  routes.route("POST", "/native/sessions/:id/pending/:queued/steer", async (c) => {
    await host.steerQueued(c.params.id!, c.params.queued!);
    return json({ ok: true });
  });
  routes.route("POST", "/native/sessions/:id/pending/:queued/send-now", async (c) => {
    const result = await host.sendSteerNow(c.params.id!, c.params.queued!);
    return json({ ok: true, ...result });
  });

  routes.route("GET", "/native/sessions/:id/queue", (c) => json({ queue: host.queue(c.params.id!) }));
  routes.route("DELETE", "/native/sessions/:id/queue/:queued", (c) => {
    host.removeQueued(c.params.id!, c.params.queued!);
    return json({ ok: true });
  });
  routes.route("PATCH", "/native/sessions/:id/queue/:queued", async (c) => {
    const text = str((await c.body()).text);
    if (!text) throw new HttpError(400, "text is required");
    host.editQueued(c.params.id!, c.params.queued!, text);
    return json({ ok: true });
  });
  routes.route("POST", "/native/sessions/:id/queue/:queued/steer", async (c) => {
    await host.steerQueued(c.params.id!, c.params.queued!);
    return json({ ok: true });
  });

  routes.route("GET", "/native/sessions/:id/turns", async (c) => json({ turns: await host.turns(c.params.id!) }));
  routes.route("POST", "/native/sessions/:id/revert", async (c) => {
    const b = await c.body();
    if (typeof b.turn !== "number" || !Number.isInteger(b.turn)) throw new HttpError(400, "turn is required");
    if (b.to !== "start" && b.to !== "end") throw new HttpError(400, "to must be start or end");
    return json({ ok: true, ...(await host.revertFiles(c.params.id!, b.turn, b.to, b.confirm === true)) });
  });
  routes.route("POST", "/native/sessions/:id/fork", async (c) => {
    const b = await c.body();
    if (b.atTurn !== undefined && (typeof b.atTurn !== "number" || !Number.isInteger(b.atTurn))) {
      throw new HttpError(400, "atTurn must be a whole number");
    }
    return json({ session: await host.fork(c.params.id!, b.atTurn as number | undefined) }, 201);
  });
  routes.route("POST", "/native/sessions/:id/edit", async (c) => {
    const b = await c.body();
    const text = str(b.text);
    if (typeof b.turn !== "number" || !Number.isInteger(b.turn)) throw new HttpError(400, "turn is required");
    if (!text) throw new HttpError(400, "text is required");
    if (b.revertFiles !== undefined && typeof b.revertFiles !== "boolean") {
      throw new HttpError(400, "revertFiles must be true or false");
    }
    return json(await host.edit(c.params.id!, { turn: b.turn, text, revertFiles: b.revertFiles === true }), 201);
  });
  routes.route("GET", "/native/sessions/:id/git", async (c) => json(await git.status(c.params.id!)));
  routes.route("POST", "/native/sessions/:id/actions/:action", async (c) => {
    const id = c.params.id!;
    const action = c.params.action!;
    if (action === "merge") {
      const b = await c.body();
      if (b.confirm !== true) throw new HttpError(400, "Merging needs confirm: true.");
      return json({ ok: true, ...(await git.merge(id)) });
    }
    if (!(GIT_ACTIONS as readonly string[]).includes(action)) throw new HttpError(404, "no such action");
    return json({ ok: true, ...(await git.runAction(id, action as GitAction)) });
  });
}

/** A chat's diff comments are kept per workspace (or per folder): 404 for a chat that is not there. */
function commentKey(store: NativeStore, id: string): { key: string } {
  const s = store.getSession(id);
  if (!s) throw new HttpError(404, "no such session");
  return { key: s.workspaceId ?? `cwd:${s.cwd}` };
}
