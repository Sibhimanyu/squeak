import type http from "node:http";

import { checkWorkSplit, splitBrief } from "../fleet/work-split.js";
import { ASKABLE_ACTIONS } from "../shared/pond-documents.js";
import { FlotillaBridge } from "./bridge.js";
import { FlotillaError } from "./types.js";
import { routeMemberZoom } from "./member-zoom.js";
import { PlacementError } from "../native/placement.js";
import type { FlotillaService, PondSummary, StartDecision } from "./service.js";
import type { RoomSync } from "./room-sync.js";
import { newestClaude, type ChatStarter, type StartAnswer } from "../native/chat-starter.js";

/** One request as the native server hands it over, after it checked the token. */
export interface RouteContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  method: string;
  /** The path after `/native`. */
  parts: string[];
  url: URL;
  body(): Promise<Record<string, unknown>>;
  json(status: number, body: unknown): void;
}

/** What starting an own thread takes, the same fields the native create takes (`createSession`). */
export interface StartSpec {
  text: string;
  agent: "claude" | "codex";
  model: string;
  workspaceId?: string;
  /** Run in the pond's own folder (Main): no stream is made. Never with `workspaceId`. */
  main?: boolean;
  effort?: string;
  permissionMode?: string;
  /** The work-split brief for the agent, in front of the first message. */
  agentPrefix?: string;
  /** A Duck role by name (spec 22.7); the starter applies it. */
  role?: string;
  /** The model was chosen by hand after the role: the role keeps its instructions and tool kinds, not its model. */
  modelPicked?: boolean;
}

/** One row of `GET /ponds`: the Pond's summary with the host's start answer and what it derives to; always both. */
export interface PondRow extends PondSummary {
  start: StartAnswer;
  canStartHere: boolean;
}

export interface MountDeps {
  service: FlotillaService;
  bridge: FlotillaBridge;
  /** The git remote of a project, or null. */
  remoteOf(projectId: string | null, rootPath: string | null): Promise<string | null>;
  /** Starts a chat on this Mac in a workspace of the pond's repository (cloning it if needed) and returns its session id. */
  startOwn(remote: string, spec: StartSpec): Promise<{ sessionId: string }>;
  /** Starts a chat in a project this Mac already holds (`ChatStarter.startInPond`); not wired, nothing starts here. */
  starter?: Pick<ChatStarter, "startInPond">;
  /** The native projects on this Mac: each is a local pond from the moment it exists (`ensureLocalPond`). */
  projects?(): Array<{ id: string; name: string; rootPath: string; kind?: "git" | "folder" }>;
  /** What a start with no choices uses in a project's Pond (its newest chat's model, else the newest Claude). */
  startDefaults?(projectId: string | null): StartAnswer["defaults"];
  /** The Room as a Member's Mac reads and posts it (`room-sync.ts`); absent where the host has no Room. */
  roomSync?: RoomSync;
  heartbeatMs?: number;
}

/** A strict body: only these keys, or a fixed sentence. */
function exact(body: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw new FlotillaError(`unknown field: ${key.slice(0, 40)}`);
  }
}

/** `ChatStarter.startInPond` with its placement refusals as the route's own errors; null when the project is not here. */
export async function startInPond(
  starter: Pick<ChatStarter, "startInPond">,
  projectId: string,
  spec: StartSpec,
): Promise<{ sessionId: string } | null> {
  try {
    const session = await starter.startInPond(projectId, spec);
    return session ? { sessionId: session.id } : null;
  } catch (error) {
    if (error instanceof PlacementError) throw new FlotillaError(error.message, error.status);
    throw error;
  }
}

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/**
 * `/native/ponds/...` (docs/ponds.md, "Host routes"). The native server calls `handle` unless `SQUEAK_FLOTILLA=off`; with
 * it off this object does not exist and these paths answer 404 like any unknown route. Errors are fixed sentences.
 */
export class FlotillaRoutes {
  constructor(private readonly deps: MountDeps) {}

  async handle(ctx: RouteContext): Promise<boolean> {
    if (ctx.parts[0] !== "ponds") return false;
    try {
      return await this.route(ctx);
    } catch (error) {
      if (error instanceof FlotillaError) {
        ctx.json(error.status, { error: error.message, ...error.extra });
        return true;
      }
      throw error;
    }
  }

  /** The Pond's start answer: the service's one answer (`startAnswer`) plus what this Mac holds. */
  private startAnswer(
    pondId: string,
    here: { heldHere: boolean; kind: "git" | "folder" | null; projectId: string | null },
  ): { answer: StartDecision; plan: StartAnswer } {
    // Defaults are read only for an answer that carries them (a refused Pond never asks).
    const defaults = () => this.deps.startDefaults?.(here.projectId) ?? newestClaude();
    const answer = this.deps.service.startAnswer(pondId, undefined, {
      heldHere: here.heldHere,
      kind: here.kind,
      defaults,
    });
    return { answer, plan: answer.plan };
  }

  private async route(ctx: RouteContext): Promise<boolean> {
    const { service, bridge } = this.deps;
    const { method, parts } = ctx;
    const [, a, b, c, d] = parts;

    if (parts.length === 1 && method === "GET") {
      // Every project is a pond: make the local one of any project that has none yet (nothing leaves the Mac).
      // The remotes are read side by side (the shared queue paces them): a Mac with many projects and no ponds yet used to
      // wait for one spawned process per project, one after the other.
      const without = (this.deps.projects?.() ?? []).filter(
        (project) => project.name.trim() && !service.hasPondForProject({ projectId: project.id }),
      );
      const remotes = await Promise.all(
        without.map((project) => this.deps.remoteOf(project.id, project.rootPath).catch(() => null)),
      );
      without.forEach((project, i) => {
        const remote = remotes[i];
        service.ensureLocalPond({
          name: project.name,
          projectId: project.id,
          ...(remote ? { gitRemote: remote } : {}),
        });
      });
      // The host decides whether "Start a thread" is offered: this Mac holds the pond's project, or the pond has a remote.
      const held = new Map((this.deps.projects?.() ?? []).map((p) => [p.id, p]));
      const rows = await service.list();
      const ponds = rows.map((p): PondRow => {
        // One answer per Pond (`planStart`, spec 22); `canStartHere` stays one release as what it derives to.
        const project = p.projectId ? held.get(p.projectId) : undefined;
        const { answer, plan: start } = this.startAnswer(p.id, {
          heldHere: Boolean(project),
          kind: project?.kind ?? null,
          projectId: p.projectId ?? null,
        });
        return { ...p, start, canStartHere: answer.where === "this-mac" };
      });
      ctx.json(200, { ponds, cloud: service.hasCloud(), connection: service.overallConnection(rows) });
      return true;
    }
    if (a === "sync-account" && parts.length === 2 && method === "POST") {
      // After a sign-in (or "check again"): ask for this account's ponds, with no invite (docs/ponds.md, "Members are accounts").
      exact(await ctx.body(), []);
      service.accountChanged();
      ctx.json(200, { asked: await service.syncAccountPonds() });
      return true;
    }
    // Invitations for this Mac's account (#127): read from the relay's record; Join and Decline change state on its answer only.
    if (a === "invitations" && parts.length === 2 && method === "GET") {
      // `stale: true` means the cloud could not be read just now and the list is the last good one ("Couldn't refresh").
      ctx.json(200, await service.invites.invitationsRead(ctx.url.searchParams.get("fresh") === "1"));
      return true;
    }
    if (a === "invitations" && b && (c === "join" || c === "decline") && parts.length === 4 && method === "POST") {
      exact(await ctx.body(), []);
      if (c === "join") ctx.json(200, await service.invites.joinInvitation(b));
      else ctx.json(200, { ok: true, ...(await service.invites.declineInvitation(b)) });
      return true;
    }
    if (a === "account-devices" && parts.length === 2 && method === "GET") {
      // Settings > Your devices: the account's devices, one list for every Pond (nothing about devices is ever in a Pond).
      ctx.json(200, { devices: await service.accountDevices() });
      return true;
    }
    if (a === "account-devices" && b === "remove" && parts.length === 3 && method === "POST") {
      const body = await ctx.body();
      exact(body, ["deviceId"]);
      const deviceId = str(body.deviceId);
      if (!deviceId) throw new FlotillaError("the body is exactly { deviceId }");
      await service.removeAccountDevice(deviceId);
      ctx.json(200, { ok: true });
      return true;
    }
    if (a === "local" && parts.length === 2 && method === "POST") {
      const body = await ctx.body();
      // A local pond is made for a project, never from a name: a folder or workspace name is not a pond.
      const projectId = str(body.projectId);
      if (!projectId) throw new FlotillaError("A pond is made from a project: send projectId. Names are not ponds.");
      const project = (this.deps.projects?.() ?? []).find((p) => p.id === projectId);
      if (!project) throw new FlotillaError("That project is not on this Mac.", 404);
      const remote = await this.deps.remoteOf(projectId, project.rootPath).catch(() => null);
      ctx.json(200, {
        pond: service.ensureLocalPond({
          name: project.name,
          ...(remote ? { gitRemote: remote } : {}),
          ...(projectId ? { projectId } : {}),
        }),
      });
      return true;
    }
    if (parts.length === 1 && method === "POST") {
      const body = await ctx.body();
      const name = str(body.name);
      if (!name) throw new FlotillaError("name is required");
      const remote = await this.deps.remoteOf(str(body.projectId), str(body.rootPath));
      const projectId = str(body.projectId);
      const pond = await service.createPond({
        name,
        ...(remote ? { gitRemote: remote } : {}),
        ...(projectId ? { projectId } : {}),
      });
      service.watch(pond.id);
      ctx.json(201, { pond });
      return true;
    }
    if (a === "stream" && parts.length === 2 && method === "GET") {
      this.stream(ctx);
      return true;
    }
    if (!a) return false;
    const pondId = a;
    if (parts.length === 2 && method === "GET") {
      ctx.json(200, await service.view(pondId));
      return true;
    }
    // People and invitations (#126): the relay's invite record, drawn as it is.
    if (b === "people" && parts.length === 3 && method === "GET") {
      ctx.json(200, await service.invites.people(pondId));
      return true;
    }
    if (b === "invites" && parts.length === 3 && method === "POST") {
      const body = await ctx.body();
      exact(body, ["emails", "role"]);
      const emails = Array.isArray(body.emails) ? body.emails : null;
      if (!emails || !emails.every((e) => typeof e === "string"))
        throw new FlotillaError("emails must be a list of addresses");
      const role = str(body.role) ?? "member";
      if (role !== "member" && role !== "viewer") throw new FlotillaError("role is member or viewer");
      ctx.json(200, await service.invites.inviteEmails(pondId, emails as string[], role));
      return true;
    }
    if (
      b === "invites" &&
      c &&
      (d === "resend" || d === "withdraw" || d === "again") &&
      parts.length === 5 &&
      method === "POST"
    ) {
      const body = await ctx.body();
      exact(body, d === "again" ? ["role"] : []);
      if (d === "resend") ctx.json(200, await service.invites.resendInvite(pondId, c));
      else if (d === "withdraw") ctx.json(200, await service.invites.withdrawInvite(pondId, c));
      else {
        const role = str(body.role);
        if (role !== undefined && role !== "member" && role !== "viewer")
          throw new FlotillaError("role is member or viewer");
        ctx.json(200, await service.invites.inviteAgain(pondId, c, role));
      }
      return true;
    }
    if (b === "members" && c && parts.length === 4 && method === "DELETE") {
      await service.membership.removeMember(pondId, c);
      ctx.json(200, { ok: true });
      return true;
    }
    // The Pond policy (docs/adr/0006-pond-policy.md): the Owner's three settings (reachDucks, startDucks, runOwnDucks (Beta)) and each person's overrides.
    if (b === "policy" && parts.length === 3 && method === "POST") {
      const body = await ctx.body();
      exact(body, ["reachDucks", "startDucks", "runOwnDucks", "overrides"]);
      const overrides = body.overrides;
      if (overrides !== undefined && (typeof overrides !== "object" || overrides === null || Array.isArray(overrides)))
        throw new FlotillaError("overrides is a list of people");
      ctx.json(
        200,
        await service.setPolicy(pondId, {
          reachDucks: body.reachDucks,
          startDucks: body.startDucks,
          runOwnDucks: body.runOwnDucks,
          ...(overrides ? { overrides: overrides as Record<string, unknown> } : {}),
        }),
      );
      return true;
    }
    if (b === "members" && c && d === "role" && parts.length === 5 && method === "POST") {
      const body = await ctx.body();
      exact(body, ["role"]);
      const role = str(body.role);
      if (role !== "member" && role !== "viewer") throw new FlotillaError("role is member or viewer");
      await service.membership.changeRole(pondId, c, role);
      ctx.json(200, { ok: true });
      return true;
    }
    // A Member's Duck waits for the Owner: Approve starts it (through the normal start path), Decline tells the Room.
    if (b === "starts" && c && (d === "approve" || d === "decline") && parts.length === 5 && method === "POST") {
      this.pondBody(await ctx.body(), pondId);
      if (d === "approve") await bridge.approveStart(pondId, c);
      else await bridge.declineStart(pondId, c);
      ctx.json(200, { ok: true });
      return true;
    }
    // The Owner answers an access request (spec 13): Allow once, Always allow, or Decline with a reason (bounded).
    if (
      b === "requests" &&
      c &&
      (d === "allow-once" || d === "always-allow" || d === "decline") &&
      parts.length === 5 &&
      method === "POST"
    ) {
      const body = await ctx.body();
      if (
        body.pondId !== pondId ||
        Object.keys(body).some((k) => k !== "pondId" && !(d === "decline" && k === "reason"))
      )
        throw new FlotillaError("the body is { pondId }, and a reason for a decline");
      const reason = body.reason;
      if (reason !== undefined && typeof reason !== "string") throw new FlotillaError("the reason is text");
      ctx.json(200, await service.answerRequest(pondId, c, { choice: d, ...(reason ? { reason } : {}) }));
      return true;
    }
    // A Member asks the Owner for an action their role is refused (spec 13); `key` makes a retry the same ask.
    if (b === "ask" && parts.length === 3 && method === "POST") {
      const body = await ctx.body();
      exact(body, ["pondId", "action", "text", "agent", "model", "title", "threadId", "key"]);
      if (body.pondId !== pondId) throw new FlotillaError("the body names the pond in the path");
      const action = ASKABLE_ACTIONS.find((x) => x === body.action);
      if (!action) throw new FlotillaError("action is start-duck or message-duck");
      const text = str(body.text);
      if (!text) throw new FlotillaError("text is required");
      for (const k of ["agent", "model", "title", "threadId", "key"] as const)
        if (body[k] !== undefined && typeof body[k] !== "string") throw new FlotillaError(`${k} is text`);
      ctx.json(
        200,
        await service.askOwner(pondId, {
          action,
          text,
          ...(typeof body.agent === "string" ? { agent: body.agent } : {}),
          ...(typeof body.model === "string" ? { model: body.model } : {}),
          ...(typeof body.title === "string" ? { title: body.title } : {}),
          ...(typeof body.threadId === "string" ? { threadId: body.threadId } : {}),
          ...(typeof body.key === "string" ? { key: body.key } : {}),
        }),
      );
      return true;
    }
    // A Member takes back their own open request.
    if (b === "requests" && c && d === "withdraw" && parts.length === 5 && method === "POST") {
      this.pondBody(await ctx.body(), pondId);
      await service.withdrawAsk(pondId, c);
      ctx.json(200, { ok: true });
      return true;
    }
    if (b === "leave" && parts.length === 3 && method === "POST") {
      this.pondBody(await ctx.body(), pondId);
      await service.membership.leave(pondId);
      ctx.json(200, { ok: true });
      return true;
    }
    if (b === "forget" && parts.length === 3 && method === "POST") {
      this.pondBody(await ctx.body(), pondId);
      await service.forget(pondId);
      ctx.json(200, { ok: true });
      return true;
    }
    if (b === "rename" && parts.length === 3 && method === "POST") {
      const body = await ctx.body();
      exact(body, ["name"]);
      const name = str(body.name);
      if (!name) throw new FlotillaError("name is required");
      await service.renamePond(pondId, name);
      ctx.json(200, { ok: true });
      return true;
    }
    // The one way to end a Pond (PondEnding): the kind must be what its row offers (`endOffer.primary`).
    if (b === "end" && parts.length === 3 && method === "POST") {
      const body = await ctx.body();
      exact(body, ["kind"]);
      const kind = str(body.kind);
      if (kind !== "delete" && kind !== "leave" && kind !== "forget")
        throw new FlotillaError("kind is delete, leave or forget");
      await service.end(pondId, kind);
      ctx.json(200, { ok: true });
      return true;
    }
    // "On my devices": makes the Pond itself shared (PondEnding.share), lists it under the account and shares the project's chats
    // into it; `/share` below is a chat shared into it.
    if (b === "sharing" && parts.length === 3 && method === "POST") {
      this.pondBody(await ctx.body(), pondId);
      const { chats } = await service.shareToDevices(pondId);
      ctx.json(200, { ok: true, sharing: service.sharingOf(pondId), chats });
      return true;
    }
    // "Only on this Mac": the way back for a Pond nobody else is in (PondEnding.unshare). 409 with a sentence while anyone is in it.
    if (b === "unshare" && parts.length === 3 && method === "POST") {
      this.pondBody(await ctx.body(), pondId);
      await service.unshare(pondId);
      ctx.json(200, { ok: true, sharing: service.sharingOf(pondId) });
      return true;
    }
    if (b === "delete" && parts.length === 3 && method === "POST") {
      this.pondBody(await ctx.body(), pondId);
      await service.deletePond(pondId);
      ctx.json(200, { ok: true });
      return true;
    }
    if (b === "rotate-key" && parts.length === 3 && method === "POST") {
      const body = await ctx.body();
      if (Object.keys(body).some((k) => k !== "pondId") || body.pondId !== pondId) {
        throw new FlotillaError("the body is exactly { pondId }, the pond in the path");
      }
      await service.membership.rotateKey(pondId);
      ctx.json(200, { ok: true });
      return true;
    }
    if (b === "devices" && c === "remove" && parts.length === 4 && method === "POST") {
      const body = await ctx.body();
      const memberId = str(body.memberId);
      const deviceKeyId = str(body.deviceKeyId);
      if (Object.keys(body).some((k) => k !== "memberId" && k !== "deviceKeyId") || !memberId || !deviceKeyId) {
        throw new FlotillaError("the body is exactly { memberId, deviceKeyId }");
      }
      await service.membership.removeDevice(pondId, memberId, deviceKeyId);
      ctx.json(200, { ok: true });
      return true;
    }
    if (b === "devices" && c === "remove-mine" && parts.length === 4 && method === "POST") {
      const body = await ctx.body();
      exact(body, ["deviceKeyId"]);
      const deviceKeyId = str(body.deviceKeyId);
      if (!deviceKeyId) throw new FlotillaError("the body is exactly { deviceKeyId }");
      await service.membership.removeOwnDevice(pondId, deviceKeyId);
      ctx.json(200, { ok: true });
      return true;
    }
    if (b === "threads" && parts.length === 3 && method === "POST") {
      const body = await ctx.body();
      const text = str(body.text);
      const model = str(body.model);
      if (!text || !model || (body.agent !== "claude" && body.agent !== "codex")) {
        throw new FlotillaError("text, agent (claude or codex) and model are required");
      }
      exact(body, [
        "text",
        "agent",
        "model",
        "workspaceId",
        "main",
        "effort",
        "permissionMode",
        "split",
        "private",
        "role",
        "modelPicked",
      ]);
      if (body.main !== undefined && typeof body.main !== "boolean")
        throw new FlotillaError("main must be true or false");
      if (body.main === true && body.workspaceId !== undefined) throw new FlotillaError("main is not a stream");
      if (body.private !== undefined && typeof body.private !== "boolean") {
        throw new FlotillaError("private must be true or false");
      }
      if (body.effort !== undefined && body.effort !== null && typeof body.effort !== "string") {
        throw new FlotillaError("effort must be a string or null");
      }
      if (body.permissionMode !== undefined && typeof body.permissionMode !== "string") {
        throw new FlotillaError("permissionMode must be a string");
      }
      // Split the work, as the native create takes it: Claude only, with a first message (always here).
      let agentPrefix: string | undefined;
      if (body.split !== undefined && body.split !== null) {
        if (body.agent !== "claude") throw new FlotillaError("Only a Claude chat can hand work to other models.");
        const checked = checkWorkSplit("claude", body.split);
        if (!checked.ok) throw new FlotillaError(checked.reason);
        agentPrefix = splitBrief(checked.split) ?? undefined;
      }
      if (body.workspaceId !== undefined && !str(body.workspaceId)) {
        throw new FlotillaError("workspaceId must be a stream's id");
      }
      const workspaceId = str(body.workspaceId);
      const effort = str(body.effort);
      const permissionMode = str(body.permissionMode);
      if (body.role !== undefined && !str(body.role)) throw new FlotillaError("role must be a role's name");
      const role = str(body.role);
      const spec: StartSpec = {
        text,
        agent: body.agent,
        model,
        ...(workspaceId ? { workspaceId } : {}),
        ...(body.main === true ? { main: true } : {}),
        ...(effort ? { effort } : {}),
        ...(permissionMode ? { permissionMode } : {}),
        ...(agentPrefix ? { agentPrefix } : {}),
        ...(role ? { role } : {}),
        ...(role && body.modelPicked === true ? { modelPicked: true } : {}),
      };
      // The one start answer (`decideStart`): the same one the Ponds list carries, with the same facts. This route starts on
      // THIS Mac, so it accepts exactly when that answer is `runsOn: here`; otherwise it says the answer's own sentence.
      const projectId = service.projectIdOf(pondId);
      const project = projectId ? (this.deps.projects?.() ?? []).find((p) => p.id === projectId) : undefined;
      await service.assertCanStart(pondId, { heldHere: Boolean(project) });
      let started = projectId && this.deps.starter ? await startInPond(this.deps.starter, projectId, spec) : null;
      if (!started && workspaceId) {
        throw new FlotillaError("That stream is not in a project on this Mac.", 404);
      }
      // The plan allowed it without the project here: this Mac clones the Pond's remote (`remote` is set then).
      started ??= await this.deps.startOwn(service.gitRemoteOf(pondId)!, spec);
      const sessionId = started.sessionId;
      // From here the Duck is running: the answer is 201 whatever a later step does. A step that failed (the cloud copy of a
      // shared Pond) rides along as `warning`, to be shown on its own control, never as "couldn't start".
      try {
        ctx.json(201, {
          thread: await bridge.share(pondId, sessionId, { mode: "own", private: body.private === true }),
        });
      } catch (error) {
        const sentence =
          error instanceof FlotillaError ? error.message : "The Pond could not be told about this Duck yet.";
        ctx.json(201, {
          thread: service.threadOfSession(pondId, sessionId),
          warning: { step: "publish", sentence },
        });
      }
      return true;
    }
    if (b === "share" && parts.length === 3 && method === "POST") {
      const body = await ctx.body();
      const sessionId = str(body.sessionId);
      if (!sessionId) throw new FlotillaError("sessionId is required");
      ctx.json(201, { thread: await bridge.share(pondId, sessionId, { private: body.private === true }) });
      return true;
    }
    if (b === "threads" && c && d === "visibility" && parts.length === 5 && method === "POST") {
      const body = await ctx.body();
      if (typeof body.private !== "boolean") throw new FlotillaError("private is required");
      await service.setThreadPrivate(pondId, c, body.private);
      ctx.json(200, { ok: true });
      return true;
    }
    if (b === "ducks" && (await routeMemberZoom(ctx, service, pondId))) return true;
    if (b === "threads" && c && d === "events" && parts.length === 5 && method === "GET") {
      const after = Number(ctx.url.searchParams.get("after") ?? 0) || 0;
      ctx.json(200, await service.readEvents(pondId, c, after));
      return true;
    }
    if (b === "threads" && c && d === "messages" && parts.length === 5 && method === "POST") {
      const body = await ctx.body();
      const text = str(body.text);
      if (!text) throw new FlotillaError("text is required");
      // `{ ok, state: queued|sent|refused, line }`: a refusal is an answer (200) with its reason, not an error.
      ctx.json(200, await bridge.message(pondId, c, text, body.mode === "steer" ? "steer" : "queue"));
      return true;
    }
    if (b === "threads" && c && d === "answers" && parts.length === 5 && method === "POST") {
      const body = await ctx.body();
      const requestId = str(body.requestId);
      if (!requestId || typeof body.answer !== "string") throw new FlotillaError("requestId and answer are required");
      ctx.json(200, await bridge.answer(pondId, c, requestId, body.answer));
      return true;
    }
    if (b === "threads" && c && d === "hold" && parts.length === 5 && method === "POST") {
      const requestId = str((await ctx.body()).requestId);
      if (!requestId) throw new FlotillaError("requestId is required");
      const held = await bridge.hold(pondId, requestId);
      if (!held.ok) throw new FlotillaError(`${held.heldBy} is answering`, 409, { heldBy: held.heldBy });
      ctx.json(200, held);
      return true;
    }
    // What changed in someone else's thread: ask its starter's Mac (a signed `diff` command), then read its answer when the
    // pond says it changed. Your own thread is answered here at once.
    if (b === "threads" && c && d === "changes" && parts.length === 5 && method === "POST") {
      const body = await ctx.body();
      exact(body, ["path"]);
      if (body.path !== undefined && typeof body.path !== "string") throw new FlotillaError("path must be text");
      const path = str(body.path) ?? undefined;
      if (service.localThread(pondId, c)) {
        ctx.json(200, { ready: true, requestId: "local", result: await bridge.localDiff(pondId, c, path) });
      } else {
        ctx.json(202, { ready: false, ...(await service.requestDiff(pondId, c, path)) });
      }
      return true;
    }
    if (b === "threads" && c && d === "changes" && parts.length === 5 && method === "GET") {
      const request = ctx.url.searchParams.get("request");
      if (!request) throw new FlotillaError("request is required");
      const result = await service.diffResult(pondId, c, request);
      ctx.json(200, result ? { ready: true, result } : { ready: false });
      return true;
    }
    // The owner's artifacts, for a member (a signed `artifacts` / `artifact` command; answers arrive in the pond). POST asks,
    // GET reads: `{ ready, result? }` for the list, `{ ready, progress?, error?, file? }` for a file (`file.path` is the
    // cached copy on this Mac).
    if (b === "artifacts" && parts.length === 3 && method === "POST") {
      exact(await ctx.body(), []);
      ctx.json(202, { ready: false, ...(await service.requestArtifacts(pondId)) });
      return true;
    }
    if (b === "artifacts" && parts.length === 3 && method === "GET") {
      const request = ctx.url.searchParams.get("request");
      if (!request) throw new FlotillaError("request is required");
      const result = await service.artifactsResult(pondId, request);
      if (result?.error) ctx.json(200, { ready: false, error: result.error });
      else ctx.json(200, result ? { ready: true, result } : { ready: false });
      return true;
    }
    if (b === "artifacts" && c === "fetch" && parts.length === 4 && method === "POST") {
      const body = await ctx.body();
      exact(body, ["path"]);
      const id = str(body.path);
      if (!id) throw new FlotillaError("path is required");
      ctx.json(202, { ready: false, ...(await service.requestArtifacts(pondId, id)) });
      return true;
    }
    if (b === "artifacts" && c === "fetch" && parts.length === 4 && method === "GET") {
      const request = ctx.url.searchParams.get("request");
      if (!request) throw new FlotillaError("request is required");
      ctx.json(200, await service.artifactFile(pondId, request));
      return true;
    }
    // A member asks the owner's Mac to start a thread (a pond with no Git remote, or "Run on <owner>'s Mac"). The thread
    // appears in the pond with `requester.requestId` = the id answered here, which is how the member's Mac opens it.
    if (b === "start" && parts.length === 3 && method === "POST") {
      const body = await ctx.body();
      exact(body, ["text", "agent", "model", "title"]);
      const text = str(body.text);
      const model = str(body.model);
      if (!text || !model || (body.agent !== "claude" && body.agent !== "codex")) {
        throw new FlotillaError("text, agent (claude or codex) and model are required");
      }
      if (body.title !== undefined && typeof body.title !== "string") throw new FlotillaError("title must be text");
      const title = str(body.title);
      ctx.json(
        202,
        await service.requestStart(pondId, { text, agent: body.agent, model, ...(title ? { title } : {}) }),
      );
      return true;
    }
    if (b === "room" && this.deps.roomSync) {
      if (await this.room(ctx, pondId, this.deps.roomSync)) return true;
    }
    if (b === "presence" && parts.length === 3 && method === "POST") {
      const body = await ctx.body();
      exact(body, ["viewing", "typing"]);
      for (const k of ["viewing", "typing"]) {
        if (body[k] !== undefined && typeof body[k] !== "string") throw new FlotillaError(`${k} must be text`);
      }
      await service.setPresence(pondId, {
        ...(str(body.viewing) ? { viewing: str(body.viewing)! } : {}),
        ...(str(body.typing) ? { typing: str(body.typing)! } : {}),
      });
      ctx.json(200, { ok: true });
      return true;
    }
    return false;
  }

  /**
   * A Member's view of the Owner's Room (docs/ponds.md, "The Room reaches Members"): `GET` the page (the Owner's own Room page
   * shape, plus `ownerOffline` and `canPost`), `POST { text }` a message that waits for the Owner's Mac, and `GET .../stream`
   * (server-sent events: `hello`, `post`, `task`, `owner`, `decision`).
   */
  private async room(ctx: RouteContext, pondId: string, sync: RoomSync): Promise<boolean> {
    const { method, parts } = ctx;
    const num = (k: string): number | undefined => {
      const raw = ctx.url.searchParams.get(k);
      if (raw === null) return undefined;
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)))
        throw new FlotillaError(`${k} must be a whole number`);
      return Number(raw);
    };
    if (parts.length === 3 && method === "GET") {
      const since = num("since");
      const before = num("before");
      const limit = num("limit");
      ctx.json(
        200,
        await sync.page(pondId, {
          ...(since !== undefined ? { since } : {}),
          ...(before !== undefined ? { before } : {}),
          ...(limit !== undefined ? { limit } : {}),
        }),
      );
      return true;
    }
    if (parts.length === 3 && method === "POST") {
      const body = await ctx.body();
      exact(body, ["text", "replyTo", "attachments", "key"]);
      if (typeof body.text !== "string") throw new FlotillaError("text must be text");
      // 202: it is in the cloud; it is in the Room when the Owner's Mac has applied it.
      ctx.json(202, {
        queued: true,
        ...(await sync.post(pondId, body.text, body.replyTo, body.attachments, body.key)),
      });
      return true;
    }
    if (parts.length === 5 && parts[3] === "blobs" && method === "GET") {
      // A picture or file of a post, opened here from the cloud (sealed on the sender's device; the cloud never saw it).
      const found = await sync.blob(pondId, decodeURIComponent(parts[4]!));
      if (!found) throw new FlotillaError("That picture or file is no longer in the cloud.", 404);
      // Never let a stored file be taken for a page: pictures render, everything else downloads.
      ctx.res
        .writeHead(200, {
          "content-type": found.ref.mime,
          "content-length": found.bytes.length,
          "cache-control": "private, max-age=3600",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
          ...(found.ref.kind === "file"
            ? { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(found.ref.name)}` }
            : {}),
        })
        .end(found.bytes);
      return true;
    }
    if (parts.length === 4 && parts[3] === "tasks" && method === "POST") {
      const body = await ctx.body();
      exact(body, ["messageId"]);
      ctx.json(202, { queued: true, ...(await sync.makeTask(pondId, body.messageId)) });
      return true;
    }
    if (parts.length === 5 && parts[3] === "tasks" && method === "POST") {
      // Room v3: a Member's decision on a work card (answer, allow, deny, ship, changes, retry).
      const body = await ctx.body();
      exact(body, ["action", "requestId", "choice", "text", "key"]);
      ctx.json(202, { queued: true, ...(await sync.decide(pondId, decodeURIComponent(parts[4]!), body)) });
      return true;
    }
    if (parts.length === 4 && parts[3] === "away" && method === "GET") {
      const raw = ctx.url.searchParams.get("since");
      if (raw === null || !/^\d+$/.test(raw)) throw new FlotillaError("since must be a whole number");
      ctx.json(200, await sync.away(pondId, Number(raw)));
      return true;
    }
    if (parts[3] === "stream" && parts.length === 4 && method === "GET") {
      await this.roomStream(ctx, pondId, sync);
      return true;
    }
    return false;
  }

  private async roomStream(ctx: RouteContext, pondId: string, sync: RoomSync): Promise<void> {
    // Read once before answering, so a refusal is a plain error and not a stream that never starts.
    let page = await sync.page(pondId, { limit: 200 });
    const { res, req } = ctx;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    let latest = page.latestSeq;
    // A Task's card moves without its `updatedAt` (ambient steps), so the card's version is part of what "changed" means.
    const taskSig = (t: (typeof page.tasks)[number]): string =>
      `${t.updatedAt}:${t.card?.version ?? ""}:${t.refusals?.length ?? 0}`;
    const taskSeen = new Map<string, string>(page.tasks.map((t) => [t.id, taskSig(t)]));
    const decisionSeen = new Map<string, string>(
      (page.decisions ?? []).map((d) => [d.key, `${d.state}:${d.line ?? ""}`]),
    );
    let offline = page.ownerOffline?.line ?? null;
    const owner = (line: string | null): string =>
      `event: owner\ndata: ${JSON.stringify({ offline: line !== null, ...(line ? { line } : {}) })}\n\n`;
    res.write(`event: hello\ndata: ${JSON.stringify({ latestSeq: latest })}\n\n`);
    res.write(owner(offline));
    let busy = false;
    let again = false;
    const look = async (): Promise<void> => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        do {
          again = false;
          page = await sync.page(pondId, { since: latest, limit: 200 });
          for (const p of page.posts) {
            res.write(`id: ${p.seq}\nevent: post\ndata: ${JSON.stringify(p)}\n\n`);
            latest = Math.max(latest, p.seq);
          }
          for (const t of page.tasks) {
            if (taskSeen.get(t.id) === taskSig(t)) continue;
            taskSeen.set(t.id, taskSig(t));
            res.write(`event: task\ndata: ${JSON.stringify(t)}\n\n`);
          }
          // A decision of this Member's moved (applied, refused, failed): said as soon as the read sees it.
          for (const d of page.decisions ?? []) {
            const sig = `${d.state}:${d.line ?? ""}`;
            if (decisionSeen.get(d.key) === sig) continue;
            decisionSeen.set(d.key, sig);
            res.write(`event: decision\ndata: ${JSON.stringify(d)}\n\n`);
          }
          const line = page.ownerOffline?.line ?? null;
          if (line !== offline) {
            offline = line;
            res.write(owner(line));
          }
        } while (again);
      } catch {
        // A read that failed (cloud away, access ended): the next change or beat tries again.
      } finally {
        busy = false;
      }
    };
    const off = sync.watch(pondId, () => void look());
    // The Owner's Mac going quiet is not a notice: look again on the beat.
    const beat = setInterval(() => {
      res.write(": ping\n\n");
      void look();
    }, this.deps.heartbeatMs ?? 25_000);
    beat.unref();
    await new Promise<void>((resolve) => req.on("close", resolve));
    clearInterval(beat);
    off();
  }

  /** Pond actions that cannot be undone say which pond they mean: the body is exactly `{ pondId }`. */
  private pondBody(body: Record<string, unknown>, pondId: string): void {
    if (Object.keys(body).some((k) => k !== "pondId") || body.pondId !== pondId) {
      throw new FlotillaError("the body is exactly { pondId }, the pond in the path");
    }
  }

  /** SSE: `event: changed` with `{ pondId }` and nothing else; the app re-reads through the routes. */
  private stream(ctx: RouteContext): void {
    const { res, req } = ctx;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    const onChange = (pondId: string): void =>
      void res.write(`event: changed\ndata: ${JSON.stringify({ pondId })}\n\n`);
    this.deps.service.on("changed", onChange);
    const beat = setInterval(() => res.write(": ping\n\n"), this.deps.heartbeatMs ?? 25_000);
    beat.unref();
    req.on("close", () => {
      clearInterval(beat);
      this.deps.service.off("changed", onChange);
    });
  }
}
