import { decide, VIEWERS_CANT_START, type StartDucks } from "../shared/pond-policy.js";
import type { SessionHost, CreateSpec } from "./host.js";
import { findRole, listRoles, roleStart, type DuckRole, type RoleList } from "./duck-roles.js";
import { builtinChatModels, resolveRequestedModel } from "./model-catalog.js";
import { ducksOwnBranch, parsePlace, placeFromAliases, PlacementError } from "./placement.js";
import { pondOf } from "./pond-of.js";
import type { Placement } from "./placement.js";
import { PlannerError } from "./planner.js";
import { TaskError, taskTitle, type StartSpec } from "./room-tasks.js";
import type { Room } from "./room.js";
import type { NativeStore } from "./store.js";
import type { SessionRow } from "./types.js";
import { defaultGit, type Git } from "../utils/git.js";
import { slug } from "./workspace-sources.js";
import { WorkspaceError, type WorkspaceManager } from "./workspaces.js";

/** The permission mode every chat Squeak starts for the owner begins in. */
export const NEW_THREAD_PERMISSION_MODE = "bypassPermissions";

/** Why a start is refused: a Viewer, the Pond's policy (Room first), or a Pond whose project this Mac lacks and cannot clone. */
export type StartRefusalReason = "viewer" | "policy" | "not-held";

/**
 * The one answer to "may this person start a Duck here, which Mac runs it, where, with which defaults, and if not why"
 * (spec 22). `/native/ponds` carries it per Pond as `start`; the Mac only draws it.
 */
export interface StartAnswer {
  may: boolean;
  /** `here`: this Mac. `owner`: a signed `start` request to the Owner's Mac. Null when refused. */
  runsOn: "here" | "owner" | null;
  /** Always the Pond itself (git: its main folder, Main read-only for Ducks; folder: the folder). Never a Stream. */
  where: "pond" | null;
  refusal: null | { reason: StartRefusalReason; sentence: string };
  /** What a start without choices uses; present when `may`. */
  defaults: { agent: SessionRow["agent"]; model: string; effort?: string } | null;
  /** A plain sentence when the start can go ahead but something it asked for was not found (a role). Additive. */
  note?: string;
}

/** The Pond facts `plan` decides from, gathered by the caller (`flotilla/mount.ts`); this module never reads a Pond. */
export interface StartFacts {
  role: "owner" | "member" | "viewer";
  /** The effective `startDucks` policy for this person (their override laid over the Pond's). Default `room`. */
  startDucks?: StartDucks;
  /** Published to the cloud (shared) or only on this Mac. */
  shared: boolean;
  /** This Mac holds the Pond's project. */
  heldHere: boolean;
  /** The project's kind when this Mac knows it; it never changes the answer (a folder Pond starts in its folder). */
  kind?: "git" | "folder" | null;
  /** The Pond has a Git remote (this Mac can clone it when it lacks the project). */
  remote: boolean;
  /** The stashed `pondOwnThreads` flag: a Member's Duck runs on their own Mac. */
  ownThreads?: boolean;
}

export const NO_PROJECT_HERE = "This Mac doesn’t have this Pond’s project.";

/** The newest Claude of Squeak's own catalog: what a brand-new Pond starts with when nothing else says. */
export function newestClaude(): { agent: SessionRow["agent"]; model: string } {
  const claude = builtinChatModels().filter((m) => m.agent === "claude");
  const newest = claude.find((m) => m.favorite) ?? claude[0]!;
  // Never a model a runner refused this run: its named second instead.
  return { agent: "claude", model: resolveRequestedModel(newest.id)?.model ?? newest.id };
}

const refused = (reason: StartRefusalReason, sentence: string): StartAnswer => ({
  may: false,
  runsOn: null,
  where: null,
  refusal: { reason, sentence },
  defaults: null,
});

/**
 * The pure decision. Policy comes from `decide` (never copied here): the Owner starts on their own Mac; a Member starts by
 * a signed request to the Owner's Mac (`start-duck`, direct); a Viewer never. Where is always the Pond.
 */
export function planStart(facts: StartFacts, defaultsOf: () => StartAnswer["defaults"]): StartAnswer {
  const defaults = (): StartAnswer["defaults"] => defaultsOf();
  const policy = { reachDucks: "room" as const, startDucks: facts.startDucks ?? "room" };
  const actor = { kind: "human" as const, memberId: "me", role: facts.role };
  if (facts.role === "viewer") return refused("viewer", VIEWERS_CANT_START);
  const holds = facts.heldHere || facts.remote;
  if (facts.role === "owner" || !facts.shared) {
    return holds
      ? { may: true, runsOn: "here", where: "pond", refusal: null, defaults: defaults() }
      : refused("not-held", NO_PROJECT_HERE);
  }
  // A Member's own-Mac mode (stashed flag): their Duck runs here when they hold the project or can clone it.
  if (facts.ownThreads && holds && decide(actor, "start-thread", {}, policy).ok) {
    return { may: true, runsOn: "here", where: "pond", refusal: null, defaults: defaults() };
  }
  const verdict = decide(actor, "start-duck", { via: "direct" }, policy);
  if (!verdict.ok) return refused("policy", verdict.reason);
  return { may: true, runsOn: "owner", where: "pond", refusal: null, defaults: defaults() };
}

/** What a Member's or the Pond route's start passes (`POST /native/ponds/<id>/threads`), after the route checked the fields. */
export interface PondStartRequest {
  text: string;
  agent: SessionRow["agent"];
  model: string;
  /** A Stream the caller named (one of this Pond's project, still there). Without it the start is Pond-wide. */
  workspaceId?: string;
  /** The Pond's own folder, no Stream (what a git Pond does anyway; only changes the flag-off git case). */
  main?: boolean;
  effort?: string;
  permissionMode?: string;
  agentPrefix?: string;
  /** A Duck role by name (spec 22.7); `create` applies it. */
  role?: string;
  /** The model was chosen by hand after the role: the role keeps its instructions and tool kinds, not its model (22.8). */
  modelPicked?: boolean;
}

export interface ChatStarterOptions {
  store: NativeStore;
  host: Pick<SessionHost, "create">;
  workspaces: WorkspaceManager;
  placement: Placement;
  room: Pick<Room, "candidates">;
  /** The daemon's support directory: where personal Duck roles live (`<supportDir>/roles`). Absent: Pond roles only. */
  supportDir?: string;
  /** The shared Git helper (slice 07.4); tests inject a fake. */
  git?: Pick<Git, "run">;
}

/** What the people-facing start route passes once it has checked the agent, model and any split brief. */
export interface RequestedChat {
  agent: SessionRow["agent"];
  model: string;
  agentPrefix?: string;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v ? v : undefined;
}

function optionalBranch(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !v.trim() || v.length > 200) throw new PlacementError("branch must be a branch name");
  return v;
}

/**
 * The one way a Duck's chat starts. Every path (the host route, the Planner, Room tasks, Duck agent tools, Git
 * actions) ends in `create`, the only caller of the host's low-level create; this module owns placement (which Stream,
 * Pond-wide start in the main folder, Main read-only in Git Ponds, a folder Pond's own folder), the model a new chat
 * inherits and the Duck link. Errors: `PlacementError` for requests, `TaskError` for tasks; callers map them.
 */
export class ChatStarter {
  constructor(private readonly o: ChatStarterOptions) {}

  /**
   * Starts a chat in a folder the caller already chose. When Ducks choose their Streams the chat gets its Duck at once
   * (unless the spec names one), and a chat that starts inside a Stream's folder counts as that Duck joining it.
   */
  async create(asked: CreateSpec): Promise<SessionRow> {
    const roled = this.withRole(asked);
    // A model a runner refused earlier this run starts as its named second at once (nothing to retry later).
    const spec = { ...roled, model: resolveRequestedModel(roled.model)?.model ?? roled.model };
    const session = await this.o.host.create(spec);
    const done = spec.duckId ? session : this.withDuck(session);
    if (ducksOwnBranch() && done.workspaceId) {
      const duck = this.o.store.duckBySession(done.id);
      if (duck) this.o.store.joinDuckStream(duck.id, done.workspaceId, "place");
    }
    return done;
  }

  /**
   * A spec that names a `role` takes the role's model (when the catalog knows it, else the spec's own), its effort and its
   * instructions, which go in front of the first prompt for the agent. A role that is not there changes nothing: a start
   * never fails over a role. The `role` field itself never reaches the host.
   */
  private withRole(spec: CreateSpec): CreateSpec {
    const { role, modelPicked, ...rest } = spec;
    if (!role) return rest;
    const found = this.findRoleFor(this.projectIdOf(spec), role);
    if (!found) return rest;
    const r = roleStart(found, { agent: spec.agent, model: spec.model });
    // A model picked by hand after the role stays: the role still gives its instructions and tool kinds.
    const own = modelPicked === true;
    return {
      ...rest,
      ...(own ? {} : { agent: r.agent, model: r.model }),
      ...(!own && r.effort ? { effort: r.effort } : {}),
      agentPrefix: spec.agentPrefix ? `${r.prefix}\n\n${spec.agentPrefix}` : r.prefix,
      roleName: found.name,
      roleTools: found.tools,
    };
  }

  /** The project a spec starts in: its stream's project, else the project whose folder it is. */
  private projectIdOf(spec: Pick<CreateSpec, "cwd" | "workspaceId">): string | null {
    const { store } = this.o;
    const ws = spec.workspaceId ? store.getWorkspace(spec.workspaceId) : undefined;
    if (ws) return ws.projectId;
    return store.listProjects().find((p) => p.rootPath === spec.cwd)?.id ?? null;
  }

  private foldersOf(projectId: string | null) {
    return {
      pondRoot: (projectId ? this.o.store.getProject(projectId)?.rootPath : null) ?? null,
      supportDir: this.o.supportDir,
    };
  }

  private findRoleFor(projectId: string | null, name: string): DuckRole | null {
    return findRole(this.foldersOf(projectId), name);
  }

  /** The roles a person may pick in this Pond (Pond files first), and the files that were skipped and why. */
  roles(projectId: string | null): RoleList {
    return listRoles(this.foldersOf(projectId));
  }

  private withDuck(session: SessionRow): SessionRow {
    if (!ducksOwnBranch()) return session;
    const project = pondOf(this.o.store, session);
    if (project) this.o.store.duckForSession(session.id, project.id);
    return this.o.store.getSession(session.id) ?? session;
  }

  /**
   * A new chat from a request body: `place` (when Ducks own their branch) or the older `main`, `newWorkspace`,
   * `workspaceId` and `cwd` aliases, read once here.
   */
  async fromRequest(b: Record<string, unknown>, chat: RequestedChat): Promise<SessionRow> {
    const { store, workspaces } = this.o;
    let cwd = str(b.cwd);
    let workspaceId: string | null = null;
    const projectId = str(b.projectId);
    const text = str(b.text);
    const role = str(b.role);
    const spec = (): CreateSpec => ({
      cwd: cwd!,
      agent: chat.agent,
      model: chat.model,
      permissionMode: str(b.permissionMode) ?? NEW_THREAD_PERMISSION_MODE,
      ...(str(b.effort) ? { effort: str(b.effort)! } : {}),
      workspaceId,
      ...(text ? { text } : {}),
      ...(chat.agentPrefix ? { agentPrefix: chat.agentPrefix } : {}),
      ...(role ? { role } : {}),
      ...(role && b.modelPicked === true ? { modelPicked: true } : {}),
    });
    if (b.main !== undefined && typeof b.main !== "boolean") throw new PlacementError("main must be true or false");
    if (b.place !== undefined) {
      // `place` replaces `main`, `newWorkspace` and `workspaceId` (which stay as aliases) when Ducks choose their Streams.
      if (!ducksOwnBranch()) {
        throw new PlacementError("place needs ducksOwnBranch (SQUEAK_DUCKS_OWN_BRANCH) turned on");
      }
      if (b.main !== undefined || b.newWorkspace !== undefined || str(b.workspaceId) || cwd) {
        throw new PlacementError("give place, or main, newWorkspace, workspaceId and cwd, not both");
      }
      const req = parsePlace(b.place);
      const duck = req.kind === "join" && req.duckId ? store.duckRow(req.duckId) : null;
      const pond = projectId ?? duck?.projectId;
      if (!pond) throw new PlacementError("place needs a projectId");
      const placed = await this.o.placement.resolve(pond, req);
      cwd = placed.cwd;
      workspaceId = placed.workspaceId;
      return this.create(spec());
    }
    const wsRow = str(b.workspaceId) ? store.getWorkspace(str(b.workspaceId)!) : undefined;
    const alias = placeFromAliases(b, wsRow?.branch ?? undefined);
    const main = alias?.kind === "main";
    if (main && (b.newWorkspace === true || str(b.workspaceId))) throw new PlacementError("main is not a stream");
    if (!main && projectId && alias?.kind === "new") {
      const ws = workspaces.createWorkspace(projectId, undefined, undefined, optionalBranch(b.branch));
      cwd = ws.path;
      workspaceId = ws.id;
    } else if (!main && str(b.workspaceId)) {
      // An existing workspace: its own folder, never one the caller names, and only while it is usable.
      if (!wsRow) throw new PlacementError("no such stream", 404);
      if (wsRow.state === "archived") throw new PlacementError("that stream is archived", 409);
      cwd = wsRow.path;
      workspaceId = wsRow.id;
    }
    if (!main && !workspaceId && cwd) {
      // A caller that names a stream's folder (an older Mac) still lands in that stream: the folder names it.
      const under = store
        .listProjects()
        .flatMap((p) => store.listWorkspaces(p.id))
        .find((w) => w.state !== "archived" && w.path === cwd);
      if (under) workspaceId = under.id;
    }
    if (main) {
      // Main: the pond's own folder, no stream, never a folder the caller names.
      if (!projectId) throw new PlacementError("main needs a projectId");
      const project = store.getProject(projectId);
      if (!project) throw new PlacementError("no such project", 404);
      cwd = project.rootPath;
    } else if (!cwd && projectId && !workspaceId) {
      // A plain-folder pond has no streams: its chats run in the folder itself. A Duck starts Pond-wide too: no place
      // named means the Pond's main folder and no Stream; the Duck picks its own with open_stream.
      const project = store.getProject(projectId);
      if (project?.kind === "folder" || (project?.kind === "git" && ducksOwnBranch())) cwd = project.rootPath;
    }
    if (!cwd) throw new PlacementError("cwd, or projectId with newWorkspace, is required");
    return this.create(spec());
  }

  /**
   * A Pond start from the Pond routes (the owner's own start and a Member's thread on this Mac), the `where: "pond"` of
   * the start answer: Pond-wide in the Pond's folder, a Stream only when `workspaceId` names one. Null when the project
   * is not on this Mac. Only with Ducks owning their branch off does a git Pond (whose repository is really there) still
   * get a fresh workspace per start, as before spec 22; with it on, a Duck opens its own Stream. Errors: `PlacementError`.
   */
  async startInPond(projectId: string, req: PondStartRequest): Promise<SessionRow | null> {
    const { store, workspaces } = this.o;
    const project = store.getProject(projectId);
    if (!project) return null;
    const chat = {
      agent: req.agent,
      model: req.model,
      permissionMode: req.permissionMode ?? NEW_THREAD_PERMISSION_MODE,
      ...(req.effort ? { effort: req.effort } : {}),
      text: req.text,
      ...(req.agentPrefix ? { agentPrefix: req.agentPrefix } : {}),
      ...(req.role ? { role: req.role } : {}),
      ...(req.role && req.modelPicked ? { modelPicked: true } : {}),
    };
    if (req.workspaceId) {
      const existing = store.getWorkspace(req.workspaceId);
      if (!existing || existing.projectId !== project.id) {
        throw new PlacementError("That stream is not in this pond's project.", 404);
      }
      if (existing.state === "archived") throw new PlacementError("That stream is archived.", 400);
      return this.create({ cwd: existing.path, workspaceId: existing.id, ...chat });
    }
    // The project's own kind decides (a plain folder inside some other repository is still a plain folder), and a
    // `git` project whose repository vanished still runs in its folder.
    const freshStream =
      !ducksOwnBranch() && !req.main && project.kind === "git" && (await this.isGitRepo(project.rootPath));
    const ws = freshStream ? workspaces.createWorkspace(project.id) : null;
    return this.create({ cwd: ws ? ws.path : project.rootPath, workspaceId: ws ? ws.id : null, ...chat });
  }

  private async isGitRepo(cwd: string): Promise<boolean> {
    return (await (this.o.git ?? defaultGit).run(cwd, ["rev-parse", "--git-dir"])).ok;
  }

  /** The model of the duck's newest chat, else of the pond's newest one that has a model. */
  modelFor(projectId: string, duckSession: SessionRow | null): { agent: SessionRow["agent"]; model: string } {
    const { store } = this.o;
    const own = duckSession && duckSession.model && duckSession.model !== "default" ? duckSession : null;
    const sessions = store.listSessions().filter((s) => s.model && s.model !== "default");
    const inPond = own
      ? new Set<string>()
      : new Set(this.o.room.candidates(projectId, Infinity).map((c) => c.session.id));
    const pick = own ?? sessions.filter((s) => !s.archivedAt && inPond.has(s.id))[0] ?? sessions[0];
    // A brand-new Pond has no chat to inherit from: the newest Claude (the person's Settings default lives only in the Mac).
    if (!pick) return newestClaude();
    return { agent: pick.agent, model: resolveRequestedModel(pick.model)?.model ?? pick.model };
  }

  /** What a start with no choices uses in this Pond: the model of its newest chat, else the newest Claude. */
  defaultsFor(projectId: string | null): { agent: SessionRow["agent"]; model: string } {
    return projectId ? this.modelFor(projectId, null) : newestClaude();
  }

  /** May this person start a Duck here, which Mac runs it, where, and if not why (`planStart`, with this Pond's defaults). */
  plan(facts: StartFacts, projectId: string | null, opts: { role?: string } = {}): StartAnswer {
    const base = planStart(facts, () => this.defaultsFor(projectId));
    if (!opts.role || !base.may || !base.defaults) return base;
    // With a role the defaults are the role's; a role that is not there still lets the start go ahead (plain defaults + a note).
    const found = this.findRoleFor(projectId, opts.role);
    if (!found)
      return { ...base, note: `There is no role called “${opts.role}” here; the start uses the usual defaults.` };
    const r = roleStart(found, base.defaults);
    return { ...base, defaults: { agent: r.agent, model: r.model, ...(r.effort ? { effort: r.effort } : {}) } };
  }

  /**
   * A fresh session for a duck, in the place the task names: an existing stream, a new stream off the default branch
   * (a worktree, setup scripts included), or the pond's own folder. The duck's identity rides in the session's note.
   */
  async startDuck(spec: StartSpec): Promise<SessionRow> {
    const { store, workspaces } = this.o;
    const project = store.getProject(spec.projectId);
    if (!project) throw new TaskError("No such pond.", 404);
    let cwd = project.rootPath;
    let workspaceId: string | null = null;
    if (spec.place?.kind === "stream") {
      const ws = store.getWorkspace(spec.place.workspaceId);
      if (!ws || ws.projectId !== project.id || ws.state === "archived") {
        throw new TaskError("That stream isn't available in this pond any more.", 409);
      }
      cwd = ws.path;
      workspaceId = ws.id;
    } else if (spec.place?.kind === "new") {
      try {
        const ws = workspaces.createWorkspace(project.id, undefined, undefined, spec.place.branch, spec.title);
        cwd = ws.path;
        workspaceId = ws.id;
      } catch (error) {
        if (error instanceof WorkspaceError) throw new TaskError(error.message, 409);
        throw error;
      }
    }
    const cur = spec.duck.currentSessionId ? store.getSession(spec.duck.currentSessionId) : null;
    const { agent, model } = this.modelFor(project.id, cur);
    return this.create({
      cwd,
      agent,
      model,
      permissionMode: spec.permissionMode ?? NEW_THREAD_PERMISSION_MODE,
      workspaceId,
      title: spec.title,
      text: spec.text + (spec.attach?.(cwd) ?? ""),
      duckId: spec.duck.id,
      room: true,
      ...(spec.fromRoom ? { fromRoom: spec.fromRoom } : {}),
      ...(spec.role ? { role: spec.role } : {}),
    });
  }

  /** A task's new thread: the pond's own folder (Main), the owner's default permission mode, the model of its newest chat. */
  async taskThread(
    projectId: string,
    text: string,
    title: string,
    attach?: (cwd: string) => string,
    role?: string,
  ): Promise<SessionRow> {
    const project = this.o.store.getProject(projectId);
    if (!project) throw new TaskError("No such pond.", 404);
    const { agent, model } = this.modelFor(projectId, null);
    return this.create({
      cwd: project.rootPath,
      agent,
      model,
      permissionMode: NEW_THREAD_PERMISSION_MODE,
      workspaceId: null,
      title: title || taskTitle(text),
      text: text + (attach?.(project.rootPath) ?? ""),
      room: true,
      ...(role ? { role } : {}),
    });
  }

  /**
   * A Planner start (a backlog item or a routine run): the start answer's `where: "pond"`, the Pond's own folder (a folder
   * Pond's folder, a git Pond's Main), never a Stream of its own; a Duck opens one itself. Only with Ducks owning their
   * branch off does a git Pond's plan still get the older fresh workspace (`newWorkspace`; 22.6 removes that).
   */
  async startPlanned(spec: {
    projectId: string;
    newWorkspace: boolean;
    agent: SessionRow["agent"];
    model: string;
    permissionMode: string;
    title: string | null;
    text: string;
  }): Promise<SessionRow> {
    const { store, workspaces } = this.o;
    const project = store.getProject(spec.projectId);
    if (!project) throw new PlannerError("no such project", 404);
    const ws =
      !ducksOwnBranch() && spec.newWorkspace && project.kind === "git" ? workspaces.createWorkspace(project.id) : null;
    return this.create({
      cwd: ws?.path ?? project.rootPath,
      agent: spec.agent,
      model: spec.model,
      permissionMode: spec.permissionMode,
      workspaceId: ws?.id ?? null,
      title: spec.title,
      text: spec.text,
    });
  }

  /** A free branch for a new stream, slugged from the task text; null in a pond with no streams. */
  newBranch(projectId: string, text: string): string | null {
    const { store, workspaces } = this.o;
    const project = store.getProject(projectId);
    if (!project || project.kind !== "git") return null;
    const prefix = workspaces.settingsFor(project).effective.branchPrefix;
    const base = slug(taskTitle(text), 40);
    for (let n = 1; n <= 30; n++) {
      const candidate = `${prefix}${base}${n > 1 ? `-${n}` : ""}`;
      try {
        return workspaces.resolveNewBranch(project, candidate).branch;
      } catch {
        /* taken or not a branch git accepts: try the next */
      }
    }
    return null;
  }

  /** A typed branch for a new stream, as git accepts it, or a TaskError that says why not. */
  checkBranch(projectId: string, branch: string): string {
    const project = this.o.store.getProject(projectId);
    if (!project) throw new TaskError("No such pond.", 404);
    try {
      return this.o.workspaces.resolveNewBranch(project, branch).branch;
    } catch (error) {
      throw new TaskError(error instanceof Error ? error.message : "That branch name isn't usable.", 409);
    }
  }
}
