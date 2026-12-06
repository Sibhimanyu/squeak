import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";

import { withSystemProxyEnv } from "../squeak/system-proxy.js";
import { toClaudeCliModel } from "./claude-model.js";
import { logger } from "../utils/logger.js";
import { terminateProcess, trackAgentProcess, untrackAgentProcess } from "./agent-procs.js";
import { loadAgentSdk } from "./agent-sdk.js";
import { ApiWaitTracker, STALL_DETAIL, stallMsFromEnv } from "./api-wait.js";
import { ARTIFACT_TOOLS } from "./agent-settings.js";
import { isSqueakTool, MCP_SERVER_NAME, subagentDenial, type McpEndpoint } from "./agent-tools.js";
import type { AddonMcpServer } from "./addon-mcp.js";
import { requireAgentBinary } from "./binaries.js";
import { isInside } from "./placement.js";
import { READ_ONLY_TOOLS } from "./rules.js";
import { ResumeFailedError, type RequestKind, type Runner, type RunnerHooks } from "./types.js";
import { claudeContent, withoutEchoedImages } from "./inline-images.js";

/** The slice of the Agent SDK's `Query` the runner uses; tests pass a fake. */
export interface ClaudeQuery extends AsyncIterable<Record<string, unknown>> {
  interrupt(): Promise<unknown>;
  stopTask?(taskId: string): Promise<void>;
  setPermissionMode(mode: string): Promise<void>;
  setModel?(model?: string): Promise<void>;
  close(): void;
}

export type ClaudeQueryFn = (params: {
  prompt: AsyncIterable<unknown>;
  options: Record<string, unknown>;
}) => ClaudeQuery;

/** Housekeeping system messages that say nothing a chat needs to replay. */
const NOISY_SYSTEM = new Set([
  "status",
  "session_state_changed",
  "commands_changed",
  "hook_started",
  "hook_response",
  "thinking_tokens",
]);

/** An async iterable fed by `push`, ended by `end`. */
export class Pushable<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiting: ((r: IteratorResult<T>) => void) | null = null;
  private done = false;

  push(item: T): void {
    if (this.done) return;
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = null;
      w({ value: item, done: false });
    } else {
      this.items.push(item);
    }
  }
  end(): void {
    this.done = true;
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = null;
      w({ value: undefined as never, done: true });
    }
  }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.items.length > 0) return Promise.resolve({ value: this.items.shift()!, done: false });
        if (this.done) return Promise.resolve({ value: undefined as never, done: true });
        return new Promise((resolve) => {
          this.waiting = resolve;
        });
      },
    };
  }
}

/** The agent's environment: Claude Code's entrypoint, and claude.ai connectors off unless the person allowed them. */
export function claudeEnv(o: Pick<ClaudeRunnerOptions, "env" | "claudeAiConnectors">): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(o.env ?? process.env), CLAUDE_CODE_ENTRYPOINT: "squeak" };
  if (o.claudeAiConnectors) delete env.ENABLE_CLAUDEAI_MCP_SERVERS;
  else env.ENABLE_CLAUDEAI_MCP_SERVERS = "false";
  return env;
}

export async function defaultClaudeQuery(onFetch?: () => void): Promise<ClaudeQueryFn> {
  const sdk = await loadAgentSdk(onFetch ? { onFetch } : {});
  return (params) => sdk.query(params as never) as unknown as ClaudeQuery;
}

export interface ClaudeRunnerOptions {
  cwd: string;
  model: string;
  effort?: string | null;
  permissionMode: string;
  /** The agent's own session id, when the chat has run before. */
  resume?: string | null;
  hooks: RunnerHooks;
  /** Injected in tests; the SDK's `query` otherwise. */
  queryFn?: ClaudeQueryFn;
  executable?: string | undefined;
  env?: NodeJS.ProcessEnv;
  /** Squeak's own tools for this chat (absent in tests and when the host has no server). */
  mcp?: McpEndpoint | null;
  /** Add-on MCP servers for this chat, read at each start (addon-mcp.ts); Squeak's own server always wins a name. */
  extraMcp?: (() => Record<string, AddonMcpServer>) | undefined;
  /** Local Claude Code plugins (the bundled `squeak` skill), each a folder with `.claude-plugin/plugin.json`. */
  plugins?: string[];
  /** Squeak's note for this thread, appended to Claude Code's own system prompt (the `claude_code` preset stays). */
  contextNote?: string | null;
  /** How long a swallowed `result` may wait for a follow-up before the turn is settled anyway. */
  settleMs?: number;
  /** Timing lines for the host log (spawn, snapshot wait, first init); never message content. */
  log?: (line: string) => void;
  /** How long an interrupt may take before the process is closed (default 8 s). */
  interruptMs?: number;
  /** After the last background task reports, how long to wait for the CLI to start a turn of its own (default 5 s). */
  graceMs?: number;
  /** No stream event for this long after a request went out: the request is abandoned and the turn fails (0 = never). */
  stallMs?: number;
  /** How often the wait is re-read for its label and the stall guard (default 15 s). */
  waitTickMs?: number;
  /** Tokens at which the CLI compacts this conversation by itself (`autoCompactWindow`); absent = the CLI's own. */
  autoCompactWindow?: number | null;
  /** The person allows their claude.ai account's connectors in Squeak chats (default off: the CLI is told not to load them). */
  claudeAiConnectors?: boolean;
  /**
   * A folder this chat may not edit (a git pond's Main, for a Duck that picks its own Streams). Edit tools aimed inside it are refused
   * in every mode with a message, never turned into an approval prompt: the chosen permission mode alone decides whether to ask.
   */
  readOnlyRoot?: string | null;
  /**
   * The working copies of the Streams this Duck is in, read when a turn starts: they are given to Claude Code as
   * additional directories, so editing there never asks for the outside-the-folder permission. A change (joined or
   * left a Stream) restarts the idle agent process before the next turn; resume keeps the conversation.
   */
  streamDirs?: () => string[];
}

export const READ_ONLY_ROOT_REASON =
  "The project's main folder is read-only for you. Call open_stream to create or join a branch with its own working copy, then make the change there by its full path.";

/** Tools that take a file path, and the input key it is under. */
const EDIT_PATH_KEYS: Record<string, string> = {
  Edit: "file_path",
  MultiEdit: "file_path",
  Write: "file_path",
  NotebookEdit: "notebook_path",
};

/** Why a tool call is refused in a read-only root, or null. A relative path is read against the chat's folder. */
/** The files an edit tool call names (one path key per tool), or none for any other tool. */
export function editedFiles(toolName: string, input: Record<string, unknown>): string[] {
  const key = EDIT_PATH_KEYS[toolName];
  const raw = key ? input[key] : undefined;
  return typeof raw === "string" && raw ? [raw] : [];
}

export function readOnlyDenial(
  root: string | null | undefined,
  cwd: string,
  toolName: string,
  input: Record<string, unknown>,
): string | null {
  if (!root) return null;
  const key = EDIT_PATH_KEYS[toolName];
  if (!key) return null;
  const raw = input[key];
  if (typeof raw !== "string" || !raw) return READ_ONLY_ROOT_REASON;
  const resolved = path.resolve(cwd, raw);
  return isInside(root, resolved) ? READ_ONLY_ROOT_REASON : null;
}

const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const SETTLE_MS = 120_000;
const GRACE_MS = 5_000;
/** How long the CLI gets to answer an interrupt before its process is closed. */
const INTERRUPT_MS = 8_000;
/** A background task nobody reported on for this long is assumed lost, so a missed notification cannot pin a chat. */
const TASK_MAX_MS = 6 * 3600_000;

interface BackgroundTask {
  id: string;
  startedAt: number;
}

function requestKindFor(toolName: string): RequestKind {
  if (toolName === "ExitPlanMode") return "plan";
  if (toolName === "AskUserQuestion") return "question";
  return "tool";
}

/** A foreground helper's short name for a steer card: what the agent said it does, else its kind, clipped. */
export function helperLabel(input: Record<string, unknown> | undefined): string {
  const pick = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
  const text = pick(input?.description) || pick(input?.subagent_type);
  if (!text) return "helper";
  return text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text;
}

/** One long-lived `claude` process per chat, fed through streaming input. */
export class ClaudeRunner implements Runner {
  // A message pushed mid-turn is folded into the running turn by the CLI (a steer).
  readonly canSteer = true;
  /** The uuid the last accepted steer went in under; `onConsumed` names it when the CLI has taken it in. */
  lastSteerUuid: string | undefined;
  private query: ClaudeQuery | null = null;
  private input: Pushable<unknown> | null = null;
  private turnActive = false;
  private interrupting = false;
  private closed = false;
  /** The `claude` process this runner spawned itself (real SDK only), so close() can make sure it is gone. */
  private child: ChildProcess | null = null;
  private mode: string;
  private model: string;
  private effort: string | null;
  /** The agent's own session id: where a restarted process resumes. */
  private agentSessionId: string | null;
  private initSeen = false;
  /** uuids of the user messages we pushed whose `result` has not come yet, oldest first. */
  private awaited: string[] = [];
  private tasks = new Map<string, BackgroundTask>();
  /** Our turn's `result`, held while background work still runs (or while a steer's own result is due). */
  private held: { outcome: "idle" | "error"; detail?: string } | null = null;
  private watchdog: NodeJS.Timeout | null = null;
  private restartWhenIdle = false;
  private interruptTimer: NodeJS.Timeout | null = null;
  /** The running turn began by itself (the CLI answering a finished worker), not from a message of ours. */
  private selfStarted = false;
  /** Waiting briefly after the last background task for a turn the CLI may start on its own. */
  private graceTimer: NodeJS.Timeout | null = null;
  private lastStreamAt = 0;
  /** Top-level tool calls without a result yet: the stall clock allows a long silence while one is open. */
  private readonly openTools = new Set<string>();
  /** Agent/Task tool calls of the main thread not answered yet (id to a short label, oldest first): the turn is blocked on them (a steer waits). */
  private fgHelpers = new Map<string, string>();
  /** Between a request going out and its first stream event (or the CLI's retries): what surfaces say instead of "Thinking…". */
  private readonly wait = new ApiWaitTracker();
  private waitTimer: NodeJS.Timeout | null = null;

  constructor(private readonly options: ClaudeRunnerOptions) {
    this.mode = options.permissionMode;
    this.model = options.model;
    this.effort = options.effort ?? null;
    this.agentSessionId = options.resume ?? null;
  }

  /** The additional directories the running process was started with (a key, to see a change). */
  private startedDirs = "";

  private dirs(): string[] {
    return [...new Set((this.options.streamDirs?.() ?? []).filter((d) => d && d !== this.options.cwd))].sort();
  }

  private async ensureStarted(): Promise<void> {
    if (this.query) return;
    const { hooks } = this.options;
    const queryFn =
      this.options.queryFn ??
      (await defaultClaudeQuery(() => hooks.onMessage("system", "system/note", { text: "Getting Claude ready…" })));
    const input = new Pushable<unknown>();
    const cliModel = toClaudeCliModel(this.model);
    const executable = this.options.executable ?? requireAgentBinary("claude", { env: this.options.env });
    const options: Record<string, unknown> = {
      cwd: this.options.cwd,
      permissionMode: this.mode,
      // Launched able to switch to "Skip approvals" and back later; canUseTool reads the live mode.
      allowDangerouslySkipPermissions: true,
      includePartialMessages: true,
      // The same settings Claude Code reads, so the user's installed and enabled plugins and skills load in a Squeak
      // chat too (the `plugins` below only adds the bundled squeak plugin on top).
      settingSources: ["user", "project", "local"],
      env: withSystemProxyEnv({ ...claudeEnv(this.options) }),
      // Squeak shows pages through its own `show` tool; Claude Code's artifacts live on claude.ai.
      disallowedTools: [...ARTIFACT_TOOLS],
      canUseTool: (toolName: string, toolInput: Record<string, unknown>, ctx: Record<string, unknown>) =>
        this.canUseTool(toolName, toolInput, ctx),
      // The message is pushed before the start snapshot finishes; no tool of any mode runs before it (a hook fires
      // for every tool call, "Skip approvals" included).
      hooks: {
        PreToolUse: [
          {
            hooks: [
              async (input: unknown) => {
                await this.gate;
                // Read-only Main: a hook runs in every mode, "Skip approvals" included, so the refusal is certain.
                const call = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
                const reason = readOnlyDenial(
                  this.options.readOnlyRoot,
                  this.options.cwd,
                  typeof call.tool_name === "string" ? call.tool_name : "",
                  (typeof call.tool_input === "object" && call.tool_input !== null ? call.tool_input : {}) as Record<
                    string,
                    unknown
                  >,
                );
                const toolName = typeof call.tool_name === "string" ? call.tool_name : "";
                const toolInput = (
                  typeof call.tool_input === "object" && call.tool_input !== null ? call.tool_input : {}
                ) as Record<string, unknown>;
                // A folder Pond's per-file lock, in every mode like the read-only refusal.
                const files = editedFiles(toolName, toolInput);
                const locked = !reason && files.length > 0 ? hooks.guardEdit?.(files) : null;
                const barred = !reason && !locked ? hooks.guardTool?.(toolName) : null;
                // Same bound as canUseTool, but certain in every mode ("Skip approvals" never reaches canUseTool).
                const bounded =
                  !reason && !locked && !barred && typeof call.agent_id === "string" && call.agent_id
                    ? subagentDenial(toolName)
                    : null;
                if (reason || locked || barred || bounded) {
                  return {
                    continue: true,
                    hookSpecificOutput: {
                      hookEventName: "PreToolUse",
                      permissionDecision: "deny",
                      permissionDecisionReason: reason ?? locked ?? barred ?? bounded,
                    },
                  };
                }
                return { continue: true };
              },
            ],
          },
        ],
      },
    };
    if (cliModel) options.model = cliModel;
    if (this.effort) options.effort = this.effort;
    if (this.agentSessionId) options.resume = this.agentSessionId;
    const dirs = this.dirs();
    this.startedDirs = dirs.join("\n");
    if (dirs.length > 0) options.additionalDirectories = dirs;
    if (this.options.autoCompactWindow) options.settings = { autoCompactWindow: this.options.autoCompactWindow };
    // Without this the SDK sends thinking as an empty block with a signature, and the transcript has nothing to show.
    options.thinking = { type: "adaptive", display: "summarized" };
    options.pathToClaudeCodeExecutable = executable;
    // Our own spawn (what the SDK does locally) so the pid is known: close() ends it, a dead host's is reaped.
    if (!this.options.queryFn) options.spawnClaudeCodeProcess = (o: SpawnArgs) => this.spawnAgent(o);
    if (this.options.contextNote) {
      options.systemPrompt = { type: "preset", preset: "claude_code", append: this.options.contextNote };
    }
    if (this.options.plugins?.length) {
      options.plugins = this.options.plugins.map((p) => ({ type: "local", path: p }));
    }
    const extra = this.extraMcpServers();
    if (this.options.mcp || Object.keys(extra).length > 0) {
      options.mcpServers = {
        ...extra,
        ...(this.options.mcp
          ? {
              [MCP_SERVER_NAME]: {
                type: "http",
                url: this.options.mcp.url,
                headers: { Authorization: `Bearer ${this.options.mcp.token}` },
              },
            }
          : {}),
      };
    }

    this.input = input;
    this.initSeen = false;
    this.startedAt = Date.now();
    this.query = queryFn({ prompt: input, options });
    void this.consume(this.query, hooks);
  }

  /** An add-on's servers as the SDK wants them; a read that fails offers none (a chat never waits on an add-on). */
  private extraMcpServers(): Record<string, Record<string, unknown>> {
    let servers: Record<string, AddonMcpServer>;
    try {
      servers = this.options.extraMcp?.() ?? {};
    } catch {
      return {};
    }
    return Object.fromEntries(
      Object.entries(servers).map(([name, s]) => [
        name,
        { type: "stdio", command: s.command, args: s.args, ...(s.env ? { env: s.env } : {}) },
      ]),
    );
  }

  private async consume(query: ClaudeQuery, hooks: RunnerHooks): Promise<void> {
    try {
      for await (const msg of query) {
        this.handle(msg, hooks);
      }
      if (!this.closed && this.query === query) this.exited(hooks);
    } catch (error) {
      if (!this.closed && this.query === query)
        this.exited(hooks, error instanceof Error ? error : new Error(String(error)));
    }
  }

  private exited(hooks: RunnerHooks, error?: Error): void {
    const resumeFailed = !this.initSeen && this.agentSessionId !== null && this.turnActive;
    this.clearState();
    this.query = null;
    this.input = null;
    hooks.onExit(resumeFailed ? new ResumeFailedError(error?.message) : error);
  }

  private clearState(): void {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = null;
    this.stopGrace();
    this.selfStarted = false;
    this.stopInterruptTimer();
    this.interrupting = false;
    this.awaited = [];
    this.held = null;
    this.turnActive = false;
    this.endWait();
    this.setForegroundHelpers(() => this.fgHelpers.clear());
    this.openTools.clear();
    if (this.tasks.size > 0) {
      this.tasks.clear();
      this.options.hooks.onBackground?.(0);
    }
  }

  private handle(msg: Record<string, unknown>, hooks: RunnerHooks): void {
    const type = msg.type as string;
    const subtype = msg.subtype as string | undefined;
    this.lastStreamAt = Date.now();
    const reinit = type === "system" && subtype === "init" && this.initSeen;
    if (this.showsOwnTurn(type, msg, reinit)) this.beginSelfStarted(hooks);
    if (this.turnActive && this.wait.observe(msg, this.lastStreamAt)) this.waitChanged();
    if (type === "stream_event") {
      hooks.onDelta(msg);
      return;
    }
    if (type === "system" && subtype === "init" && typeof msg.session_id === "string") {
      this.initSeen = true;
      if (this.startedAt) this.options.log?.(`runner init ${Date.now() - this.startedAt} ms after spawn`);
      this.agentSessionId = msg.session_id;
      hooks.onAgentSessionId(msg.session_id);
    }
    if (
      type === "system" &&
      subtype &&
      (subtype === "task_started" || subtype === "task_notification" || subtype === "task_updated")
    ) {
      // stored first: the host reads the helpers' end off this row before the count drops to zero
      hooks.onMessage("agent", `${type}/${subtype}`, msg);
      this.trackTask(subtype, msg);
      return;
    }
    if (type === "system" && subtype && NOISY_SYSTEM.has(subtype)) return;
    if (type === "assistant" || type === "user") this.trackForegroundHelpers(type, msg);
    hooks.onMessage("agent", subtype ? `${type}/${subtype}` : type, type === "user" ? withoutEchoedImages(msg) : msg);
    if (type === "result") this.onResult(msg);
    this.noteEcho(type, msg);
  }

  /** A request went out (a new turn's message): from now until the first stream event the turn is waiting on the API. */
  private beginWait(): void {
    this.wait.requestSent(Date.now());
    this.waitChanged();
  }

  private endWait(): void {
    const had = this.wait.state !== null;
    this.wait.clear();
    if (this.waitTimer) clearInterval(this.waitTimer);
    this.waitTimer = null;
    if (had) this.options.hooks.onDelta(this.wait.event(Date.now()));
  }

  private waitChanged(): void {
    this.options.hooks.onDelta(this.wait.event(Date.now()));
    if (!this.wait.state) {
      if (this.waitTimer) clearInterval(this.waitTimer);
      this.waitTimer = null;
      return;
    }
    if (this.waitTimer) return;
    this.waitTimer = setInterval(() => this.waitTick(), this.options.waitTickMs ?? 15_000);
    this.waitTimer.unref();
  }

  private waitTick(): void {
    const now = Date.now();
    if (!this.wait.state || this.closed) return;
    const stallMs = this.options.stallMs ?? stallMsFromEnv();
    if (stallMs > 0 && this.wait.waitedMs(now) >= stallMs) {
      this.stall();
      return;
    }
    // the label carries minutes: say it again as they pass (surfaces redraw the same line in place)
    this.options.hooks.onDelta(this.wait.event(now));
  }

  /** No answer for too long: the request is abandoned (the process is closed; the next message resumes) and the turn fails. */
  private stall(): void {
    logger.warn("claude did not answer the request in time; closing the process", {
      waitedMs: this.wait.waitedMs(Date.now()),
    });
    this.clearState();
    this.restartNow();
    this.options.hooks.onTurnEnd("error", STALL_DETAIL);
  }

  private setForegroundHelpers(change: () => void): void {
    const before = [...this.fgHelpers.keys()].join();
    change();
    if ([...this.fgHelpers.keys()].join() !== before)
      this.options.hooks.onForegroundHelpers?.(this.fgHelpers.size, this.fgHelpers.values().next().value);
  }

  /** A foreground Agent/Task call blocks the turn until its tool result: a message sent meanwhile is not read before. */
  private trackForegroundHelpers(type: string, msg: Record<string, unknown>): void {
    if (typeof msg.parent_tool_use_id === "string") return;
    const content = (msg.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) return;
    for (const b of content as {
      type?: string;
      id?: string;
      name?: string;
      tool_use_id?: string;
      input?: Record<string, unknown>;
    }[]) {
      if (type === "assistant" && b?.type === "tool_use" && typeof b.id === "string") {
        this.openTools.add(b.id);
        if ((b.name === "Agent" || b.name === "Task") && b.input?.run_in_background !== true)
          this.setForegroundHelpers(() => this.fgHelpers.set(b.id!, helperLabel(b.input)));
      } else if (type === "user" && b?.type === "tool_result" && typeof b.tool_use_id === "string") {
        this.openTools.delete(b.tool_use_id);
        this.setForegroundHelpers(() => this.fgHelpers.delete(b.tool_use_id!));
      }
    }
  }

  /** The CLI echoing a message we pushed (it carries our uuid): the agent has it. */
  private noteEcho(type: string, msg: Record<string, unknown>): void {
    // CLI 2.1.322 does not echo a mid-turn message; it says `command_lifecycle` with the message's uuid as
    // `command_uuid`: `started` is the moment the agent has it (live bug, chat 0988f487, 2026-11-12: the card
    // stayed on "Steering…" for the rest of a long turn because only an echo or the result was heard).
    if (type === "command_lifecycle") {
      const id = msg.command_uuid;
      if ((msg.state === "started" || msg.state === "completed") && typeof id === "string" && this.awaited.includes(id))
        // the CLI takes messages in order: a later one started means every earlier one was taken in
        this.options.hooks.onConsumed?.(this.awaited.slice(0, this.awaited.indexOf(id) + 1));
      return;
    }
    if (type !== "user" || typeof msg.uuid !== "string" || !this.awaited.includes(msg.uuid)) return;
    const content = (msg.message as { content?: unknown } | undefined)?.content;
    if (Array.isArray(content) && content.some((b) => (b as { type?: unknown } | null)?.type === "tool_result")) return;
    this.options.hooks.onConsumed?.([msg.uuid]);
  }

  /** Real agent work (not a worker's own stream) while no turn of ours is running: the CLI started one itself. */
  private showsOwnTurn(type: string, msg: Record<string, unknown>, reinit: boolean): boolean {
    if (this.closed || this.interrupting) return false;
    if (this.turnActive && !(this.held && this.graceTimer)) return false;
    if (typeof msg.parent_tool_use_id === "string") return false;
    if (type === "system") return reinit;
    if (type === "assistant" || type === "stream_event") return true;
    if (type === "user") {
      const content = (msg.message as { content?: unknown } | undefined)?.content;
      return Array.isArray(content) && content.some((b) => (b as { type?: unknown } | null)?.type === "tool_result");
    }
    return false;
  }

  private beginSelfStarted(hooks: RunnerHooks): void {
    this.stopGrace();
    this.held = null;
    this.selfStarted = true;
    this.turnActive = true;
    hooks.onStatus("working");
  }

  private stopGrace(): void {
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = null;
  }

  /** True while a turn is running, queued or settling, or the agent streamed in the last 30 s. */
  activity(): { busy: boolean; lastAt: number; toolOpen: boolean } {
    const live = this.query !== null;
    const pending = this.turnActive || this.held !== null || this.graceTimer !== null || this.tasks.size > 0;
    return {
      busy: live && (pending || Date.now() - this.lastStreamAt < 30_000),
      lastAt: this.lastStreamAt,
      toolOpen: this.openTools.size > 0,
    };
  }

  /** `task_*` system messages keep the set of live background work. True when it was one. */
  private trackTask(subtype: string, msg: Record<string, unknown>): boolean {
    if (subtype !== "task_started" && subtype !== "task_notification" && subtype !== "task_updated") return false;
    const id = typeof msg.task_id === "string" ? msg.task_id : null;
    if (!id) return true;
    const before = this.tasks.size;
    if (subtype === "task_started") {
      if (msg.skip_transcript === true || msg.ambient === true) return true;
      this.tasks.set(id, { id, startedAt: Date.now() });
    } else if (subtype === "task_notification") {
      this.tasks.delete(id);
    } else {
      const patch = msg.patch as Record<string, unknown> | undefined;
      const status = typeof msg.status === "string" ? msg.status : patch?.status;
      if (status === "completed" || status === "failed" || status === "killed") this.tasks.delete(id);
    }
    if (this.tasks.size !== before) {
      this.options.hooks.onBackground?.(this.liveTasks());
      if (this.tasks.size === 0) {
        if (!this.turnActive && this.restartWhenIdle) this.restartNow();
        else if (!this.turnActive && !this.held && !this.interrupting && this.query) {
          // The last helper reported while the chat was ready: the CLI answers it with a turn of its own, so hold
          // `working` a moment (as for a turn that ended with it) instead of flickering ready -> working -> ready,
          // which would read as two finishes.
          this.turnActive = true;
          this.held = { outcome: "idle" };
          this.options.hooks.onStatus("working");
          this.releaseAfterGrace();
        } else this.releaseAfterGrace();
      }
    }
    return true;
  }

  private liveTasks(): number {
    const cutoff = Date.now() - TASK_MAX_MS;
    for (const [id, t] of this.tasks) if (t.startedAt < cutoff) this.tasks.delete(id);
    return this.tasks.size;
  }

  /** The turn rule: only the `result` of a message we sent ends the turn. */
  private onResult(msg: Record<string, unknown>): void {
    const origin = msg.origin as { kind?: unknown } | undefined;
    // A worker reporting in starts a short turn of its own; it is not the turn we are waiting on.
    if (typeof msg.parent_tool_use_id === "string") return;
    if (origin?.kind === "task-notification" && !this.selfStarted) return;
    // A steer folded into the running turn shares its result: `user_message_uuid` names the first message,
    // `user_message_uuids` every one the result answers (measured against the real CLI, 2.1.322).
    const listed = Array.isArray(msg.user_message_uuids)
      ? (msg.user_message_uuids as unknown[]).filter((u): u is string => typeof u === "string")
      : [];
    if (typeof msg.user_message_uuid === "string" && !listed.includes(msg.user_message_uuid))
      listed.push(msg.user_message_uuid);
    const interrupted = this.interrupting;
    if (!this.turnActive && !interrupted) return;
    // We sent a message while the CLI's own turn ran: this result is that turn's, ours is still due.
    if (this.selfStarted && !interrupted && listed.length === 0 && this.awaited.length > 0) {
      this.selfStarted = false;
      return;
    }
    const known = listed.map((u) => this.awaited.indexOf(u)).filter((i) => i >= 0);
    // Every message this result answers has been taken in by the agent (a steer leaves the pending stack).
    if (known.length > 0) this.options.hooks.onConsumed?.(listed.filter((u) => this.awaited.includes(u)));
    if (listed.length > 0 && known.length === 0 && !interrupted) return;
    let settled = true;
    if (known.length > 0) {
      // a later message's result means the earlier ones were folded into it
      this.awaited.splice(0, Math.max(...known) + 1);
      settled = this.awaited.length === 0;
    } else {
      this.awaited = [];
    }
    const subtype = msg.subtype as string | undefined;
    const failed = !interrupted && (subtype !== "success" || msg.is_error === true);
    // A refused turn ("Not logged in · Please run /login") is subtype "success" with is_error, and its words are in `result`.
    const said = typeof msg.result === "string" && msg.result.trim() ? msg.result.trim() : undefined;
    this.held = { outcome: failed ? "error" : "idle", ...(failed ? { detail: said ?? subtype ?? "error" } : {}) };
    if (interrupted) {
      this.stopInterruptTimer();
      this.interrupting = false;
      // A message pushed behind the interrupted turn is kept by the CLI and run as the next turn (measured): it stays awaited.
      this.recordAborted();
      // Stop stops the helpers too: Claude Code reports the ones it killed (they are gone from `tasks`); any it
      // did not report is still alive, so the process is closed and the next message resumes without it.
      const leftover = this.tasks.size > 0;
      this.tasks.clear();
      this.options.hooks.onBackground?.(0);
      this.release();
      if (leftover) this.restartNow();
      return;
    }
    if (!settled) {
      // A steer's own result is still due: wait for it, but never forever.
      this.armWatchdog();
      return;
    }
    if (this.held.outcome === "error") this.awaited = [];
    this.release();
  }

  private armWatchdog(): void {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {
      this.watchdog = null;
      this.awaited = [];
      this.release();
    }, this.options.settleMs ?? SETTLE_MS);
    this.watchdog.unref();
  }

  /** The last worker reported: the CLI may start a turn by itself, so hold `working` a moment before ending ours. */
  private releaseAfterGrace(): void {
    if (!this.held || this.held.outcome !== "idle" || this.awaited.length > 0 || !this.query) {
      this.release();
      return;
    }
    this.stopGrace();
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null;
      this.release();
    }, this.options.graceMs ?? GRACE_MS);
    this.graceTimer.unref();
  }

  /** Ends the held turn unless a steer's result is still due or background work still runs. */
  private release(): void {
    const held = this.held;
    if (!held) return;
    if (this.awaited.length > 0) return;
    // Helpers still running do not hold the turn: it ended (a `result`), so the chat is ready and a new message
    // starts a turn at once. Their reports start short turns of their own (`showsOwnTurn`).
    this.liveTasks();
    if (this.graceTimer) return;
    this.held = null;
    this.selfStarted = false;
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = null;
    this.turnActive = false;
    this.endWait();
    if (this.tasks.size > 0) this.options.hooks.onBackground?.(this.tasks.size);
    this.options.hooks.onTurnEnd(held.outcome, held.detail);
    // A pending restart (a model change) waits until the helpers are gone too: it would kill them.
    if (this.restartWhenIdle && this.tasks.size === 0) this.restartNow();
  }

  private restartNow(): void {
    this.restartWhenIdle = false;
    this.input?.end();
    this.query?.close();
    this.query = null;
    this.input = null;
  }

  private async canUseTool(
    toolName: string,
    input: Record<string, unknown>,
    ctx: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    // Squeak's own tools act only inside Squeak, as this chat, with limits enforced by the host.
    // A role's tool kinds come first: they bind in every mode (the hook says the same).
    const barred = this.options.hooks.guardTool?.(toolName);
    if (barred) return { behavior: "deny", message: barred };
    // A subagent never exceeds its Duck (21.13): no question to people, no chats, no hand-offs, no subagents.
    const bounded = typeof ctx.agentID === "string" && ctx.agentID ? subagentDenial(toolName) : null;
    if (bounded) return { behavior: "deny", message: bounded };
    if (isSqueakTool(toolName)) return { behavior: "allow", updatedInput: input };
    const refused = readOnlyDenial(this.options.readOnlyRoot, this.options.cwd, toolName, input);
    if (refused) return { behavior: "deny", message: refused };
    const files = editedFiles(toolName, input);
    const locked = files.length > 0 ? this.options.hooks.guardEdit?.(files) : null;
    if (locked) return { behavior: "deny", message: locked };
    // Tools that only read never ask, in any mode.
    if (READ_ONLY_TOOLS.has(toolName)) return { behavior: "allow", updatedInput: input };
    const kind = requestKindFor(toolName);
    // The chat's mode is read live on every call, so "Skip approvals" and back take effect at once.
    if (kind === "tool") {
      const mode = this.mode;
      if (mode === "bypassPermissions") return { behavior: "allow", updatedInput: input };
      if (mode === "acceptEdits" && EDIT_TOOLS.has(toolName)) return { behavior: "allow", updatedInput: input };
    }
    const payload = {
      toolName,
      input,
      toolUseID: ctx.toolUseID,
      title: ctx.title,
      displayName: ctx.displayName,
      description: ctx.description,
      blockedPath: ctx.blockedPath,
    };
    if (kind === "tool" && this.options.hooks.tryAutoAllow?.(kind, payload))
      return { behavior: "allow", updatedInput: input };
    const status = kind === "plan" ? "awaiting_plan" : kind === "question" ? "awaiting_answer" : "awaiting_approval";
    this.options.hooks.onStatus(status);
    const resolution = await this.options.hooks.onRequest(kind, payload);
    this.options.hooks.onStatus("working");
    if (resolution.decision === "allow") {
      const updatedInput =
        resolution.answers !== undefined && kind === "question" ? { ...input, answers: resolution.answers } : input;
      return { behavior: "allow", updatedInput };
    }
    return { behavior: "deny", message: resolution.message ?? "Denied from Squeak." };
  }

  private pushUser(text: string): string {
    const uuid = randomUUID();
    this.awaited.push(uuid);
    // Pictures named in the text go in after their token, so Claude sees each where it was pasted (inline-images.ts).
    const content = claudeContent(text, this.options.cwd);
    this.input!.push({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, uuid });
    return uuid;
  }

  /** Spawns the process now (no message yet), so the first send does not wait for it. */
  processSince(): number {
    return this.query ? this.startedAt : 0;
  }

  async warm(): Promise<void> {
    await this.ensureStarted();
  }

  /** Resolves when the running turn's start snapshot is taken; tools wait on it, the message does not. */
  private gate: Promise<void> | null = null;
  private startedAt = 0;

  async send(text: string, options?: { after?: Promise<void> }): Promise<void> {
    const t0 = Date.now();
    // Joined or left a Stream since the process started: it restarts (idle here, a turn in progress steers instead).
    if (this.query && !this.turnActive && this.tasks.size === 0 && this.dirs().join("\n") !== this.startedDirs) {
      this.restartNow();
    }
    await this.ensureStarted();
    const spawned = Date.now();
    if (options?.after) {
      const after = options.after;
      this.gate = after.then(
        () => undefined,
        () => undefined,
      );
      void this.gate.then(() => this.options.log?.(`start snapshot settled ${Date.now() - t0} ms after send`));
    }
    this.options.log?.(`send: spawn ${spawned - t0} ms, message pushed without waiting for the snapshot`);
    if (this.closed || !this.input) return;
    this.stopGrace();
    this.turnActive = true;
    this.interrupting = false;
    this.held = null;
    this.options.hooks.onStatus("working");
    this.beginWait();
    this.pushUser(text);
  }

  /** A message into the turn that is running (or the wait on background work), as a steer. */
  async steer(text: string): Promise<boolean> {
    if (!this.query || !this.input || this.interrupting || !(this.turnActive || this.tasks.size > 0)) return false;
    this.stopGrace();
    this.turnActive = true;
    this.held = null;
    this.options.hooks.onStatus("working");
    this.lastSteerUuid = this.pushUser(text);
    return true;
  }

  /** The stop row: the same words on every surface. */
  private recordAborted(): void {
    this.options.hooks.onMessage("agent", "error", { type: "error", content: "aborted by user" });
  }

  private stopInterruptTimer(): void {
    if (this.interruptTimer) clearTimeout(this.interruptTimer);
    this.interruptTimer = null;
  }

  /** The CLI never answered the interrupt: kill it, say it was stopped, and let the next message resume. */
  private forceStop(): void {
    this.stopInterruptTimer();
    logger.warn("claude did not answer interrupt in time; closing the process");
    this.recordAborted();
    this.clearState();
    this.restartNow();
    this.options.hooks.onTurnEnd("idle");
  }

  /** Stops one background helper (a Duck's wait, a subagent); the CLI reports it killed through its notification. */
  async stopTask(taskId: string): Promise<void> {
    if (!this.query?.stopTask) throw new Error("this Claude cannot stop a single helper");
    await this.query.stopTask(taskId);
  }

  async interrupt(): Promise<void> {
    if (!this.query) return;
    // Our turn's result is in and only helpers hold the chat (`held`): there is no running turn to interrupt, so the
    // CLI would never answer (the Stop took the full interrupt timeout). Same path as when nothing runs.
    const helpersOnly = this.held !== null && this.tasks.size > 0 && this.awaited.length === 0;
    if (!this.turnActive || helpersOnly) {
      if (this.tasks.size === 0) return;
      // only background work is left: stopping kills the process and clears it; the next message resumes
      this.recordAborted();
      this.clearState();
      this.restartNow();
      this.options.hooks.onTurnEnd("idle");
      return;
    }
    this.interrupting = true;
    this.options.hooks.onStatus("stopping");
    let forced: () => void = () => undefined;
    const forcedPromise = new Promise<void>((resolve) => (forced = resolve));
    this.stopInterruptTimer();
    this.interruptTimer = setTimeout(() => {
      if (this.interrupting) this.forceStop();
      forced();
    }, this.options.interruptMs ?? INTERRUPT_MS);
    this.interruptTimer.unref();
    try {
      await Promise.race([this.query.interrupt(), forcedPromise]);
    } catch (error) {
      this.stopInterruptTimer();
      throw error;
    }
  }

  async setPermissionMode(mode: string): Promise<void> {
    this.mode = mode;
    if (!this.query) return;
    try {
      await this.query.setPermissionMode(mode);
    } catch (error) {
      // The live check in canUseTool already follows the new mode; the CLI itself catches up on a restart.
      logger.warn("claude setPermissionMode refused; restarting at the next idle point", {
        mode,
        error: error instanceof Error ? error.message : String(error),
      });
      if (this.turnActive || this.tasks.size > 0) this.restartWhenIdle = true;
      else this.restartNow();
    }
  }

  /**
   * The SDK switches model on a live query (`setModel`); it has no live effort control, so a changed
   * effort restarts the process on the next turn (resume keeps the conversation).
   */
  async setModel(model: string, effort?: string | null): Promise<void> {
    const nextEffort = effort === undefined ? this.effort : effort;
    const effortChanged = nextEffort !== this.effort;
    this.model = model;
    this.effort = nextEffort;
    if (!this.query) return;
    if (effortChanged && !this.turnActive && this.tasks.size === 0) {
      this.restartNow();
      return;
    }
    const cliModel = toClaudeCliModel(model);
    if (cliModel && this.query.setModel) await this.query.setModel(cliModel);
  }

  private spawnAgent(o: SpawnArgs): ChildProcess {
    const child = spawnClaudeProcess(o);
    this.child = child;
    return child;
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.waitTimer) clearInterval(this.waitTimer);
    this.waitTimer = null;
    this.stopInterruptTimer();
    if (this.watchdog) clearTimeout(this.watchdog);
    this.stopGrace();
    this.input?.end();
    this.query?.close();
    this.query = null;
    this.input = null;
    const child = this.child;
    this.child = null;
    // query.close() asks politely; a CLI that does not leave is ended here (SIGTERM, then SIGKILL after a grace).
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      await terminateProcess(child.pid, 3000, undefined, `claude ${child.pid}`);
    }
  }
}

/** How much of the CLI's stderr is kept (its last part) to be logged when it fails. */
export const STDERR_TAIL_BYTES = 64 * 1024;

/**
 * Starts the `claude` CLI the way the SDK does locally, with its pid tracked. Its stderr is read, never ignored (a failed
 * start would say nothing), into a bounded buffer that is logged when the process exits non-zero or cannot be spawned.
 */
export function spawnClaudeProcess(o: SpawnArgs): ChildProcess {
  const child = spawn(o.command, o.args, {
    cwd: o.cwd,
    env: o.env as NodeJS.ProcessEnv,
    stdio: ["pipe", "pipe", "pipe"],
    signal: o.signal,
    windowsHide: true,
  });
  let kept = Buffer.alloc(0);
  child.stderr?.on("data", (chunk: Buffer | string) => {
    kept = Buffer.concat([kept, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
    if (kept.length > STDERR_TAIL_BYTES) kept = kept.subarray(kept.length - STDERR_TAIL_BYTES);
  });
  child.once("error", (error) => {
    logger.warn("claude could not be started", {
      command: o.command,
      error: error.message,
      stderr: kept.toString("utf8"),
    });
  });
  trackAgentProcess(child.pid, o.command);
  child.once("close", (code, signal) => {
    untrackAgentProcess(child.pid);
    // Ended on purpose (SIGTERM from close()) is not a failure; any other non-zero exit is.
    if (code !== 0 && !(code === null && signal === "SIGTERM")) {
      logger.warn("claude exited with an error", { pid: child.pid, code, signal, stderr: kept.toString("utf8") });
    }
  });
  return child;
}

interface SpawnArgs {
  command: string;
  args: string[];
  cwd?: string | undefined;
  env: Record<string, string | undefined>;
  signal?: AbortSignal | undefined;
}
