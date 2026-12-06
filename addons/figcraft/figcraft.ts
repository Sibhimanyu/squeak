import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";

/**
 * Figcraft (https://github.com/storytold/figcraft, MIT OR Apache-2.0) is never bundled: it is used only when its
 * command-line tool is on this Mac. Everything about how it is called is in the constants below.
 */
export const FIGCRAFT_BIN = "figcraft-cli";
/** `figcraft-cli mcp` runs its MCP server on stdio. */
export const MCP_ARGV: readonly string[] = ["mcp"];
/** `figcraft-cli render <file> -o <png>` draws the design to a picture. */
export const renderArgv = (file: string, png: string): string[] => ["render", file, "-o", png];
/** The MCP server's name, so its tools are `mcp__figcraft__...`. */
export const MCP_SERVER = "figcraft";
export const TOOL_PREFIX = `mcp__${MCP_SERVER}__`;
/** The app the Mac opens a design in (`open -a`). */
export const APP_NAME = "Figcraft";

export const RENDER_TIMEOUT_MS = 10_000;
export const DEBOUNCE_MS = 1_500;
export const POLL_MS = 2_000;
export const MAX_RENDERS = 20;
const PENDING_TTL_MS = 10 * 60_000;
const DETECT_CACHE_MS = 30_000;

/** One finished picture of a design, as clients read it. */
export interface FigcraftRender {
  file: string;
  renderPath: string;
  /** ISO time the picture was made. */
  renderedAt: string;
  sessionId: string;
  projectId: string | null;
  /** What "Open in Figcraft" opens: the design file (the Mac runs `open -a <openApp> <openPath>`). */
  openPath: string;
}

/** The `figcraft` key of `/state`. Additive and optional: clients that do not know it ignore it. */
export interface FigcraftView {
  installed: boolean;
  enabled: boolean;
  openApp: string;
  renders: FigcraftRender[];
}

/** A completed Figcraft tool call, as the source reports it. */
export interface ToolDone {
  sessionId: string;
  projectId: string | null;
  cwd: string;
  toolName: string;
  input: Record<string, unknown>;
}

export interface ToolSource {
  /** Tool calls that finished since the last poll (never the history before the first). */
  poll(): ToolDone[];
  /** Forget the position: the next poll starts from now. */
  reset(): void;
}

export type Runner = (bin: string, argv: string[], timeoutMs: number) => Promise<boolean>;

export const execRunner: Runner = (bin, argv, timeoutMs) =>
  new Promise((resolve) => {
    try {
      execFile(bin, argv, { timeout: timeoutMs, killSignal: "SIGKILL", windowsHide: true }, (error) => resolve(!error));
    } catch {
      resolve(false);
    }
  });

/** Where a launch agent's thin PATH would miss a user-installed tool. */
function extraDirs(): string[] {
  const home = os.homedir();
  return [path.join(home, ".cargo", "bin"), path.join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
}

/** The absolute path of `figcraft-cli` on PATH (plus the usual install dirs), or null. */
export function findFigcraft(env: NodeJS.ProcessEnv = process.env, dirs: string[] = extraDirs()): string | null {
  const seen = new Set<string>();
  for (const dir of [...(env.PATH ?? "").split(path.delimiter), ...dirs]) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    const candidate = path.join(dir, FIGCRAFT_BIN);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // not here
    }
  }
  return null;
}

/** The design file a tool call names: the first string input that is an existing file (relative ones from `cwd`). */
export function figcraftFile(input: Record<string, unknown>, cwd: string): string | null {
  const preferred = ["file", "path", "file_path", "filePath", "project", "document", "input"];
  const keys = [...preferred.filter((k) => k in input), ...Object.keys(input).filter((k) => !preferred.includes(k))];
  for (const key of keys) {
    const value = input[key];
    if (typeof value !== "string" || !value || value.length > 4096) continue;
    const resolved = path.resolve(cwd, value);
    try {
      if (fs.statSync(resolved).isFile()) return resolved;
    } catch {
      // not a file
    }
  }
  return null;
}

type Row = Record<string, unknown>;

function blocks(payload: unknown): Row[] {
  const content = ((payload as { message?: { content?: unknown } } | null)?.message ?? {}).content;
  return Array.isArray(content) ? (content.filter((b) => b && typeof b === "object") as Row[]) : [];
}

/**
 * Reads the session host's `native.db` (read-only, like the fleet's own observer) for Figcraft tool calls whose
 * result has arrived. The first poll only sets the position, so history never replays as renders.
 */
export class NativeToolSource implements ToolSource {
  private cursor: number | null = null;
  private readonly pending = new Map<
    string,
    { seq: number; at: number; sessionId: string; name: string; input: Row }
  >();

  constructor(
    private readonly dbPath: string,
    private readonly now: () => number = Date.now,
  ) {}

  reset(): void {
    this.cursor = null;
    this.pending.clear();
  }

  poll(): ToolDone[] {
    if (!fs.existsSync(this.dbPath)) return [];
    let db: InstanceType<typeof Database>;
    try {
      db = new Database(this.dbPath, { readonly: true, fileMustExist: true });
    } catch {
      return [];
    }
    try {
      const top = (db.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM messages").get() as { m: number }).m;
      if (this.cursor === null) {
        this.cursor = top;
        return [];
      }
      const calls = db
        .prepare(
          "SELECT seq, session_id, payload FROM messages WHERE seq > ? AND kind = 'assistant' AND payload LIKE ? ORDER BY seq LIMIT 500",
        )
        .all(this.cursor, `%${TOOL_PREFIX}%`) as Row[];
      this.cursor = top;
      for (const row of calls) {
        let payload: unknown;
        try {
          payload = JSON.parse(row.payload as string);
        } catch {
          continue;
        }
        for (const block of blocks(payload)) {
          const name = typeof block.name === "string" ? block.name : "";
          if (block.type !== "tool_use" || !name.startsWith(TOOL_PREFIX) || typeof block.id !== "string") continue;
          const input = block.input && typeof block.input === "object" ? (block.input as Row) : {};
          this.pending.set(block.id, {
            seq: row.seq as number,
            at: this.now(),
            sessionId: row.session_id as string,
            name,
            input,
          });
        }
      }
      const done: ToolDone[] = [];
      const result = db.prepare(
        "SELECT payload FROM messages WHERE session_id = ? AND seq > ? AND kind = 'user' AND payload LIKE ? LIMIT 5",
      );
      const session = db.prepare(
        `SELECT s.cwd AS cwd, COALESCE(p.id, pm.id) AS project_id
           FROM sessions s
           LEFT JOIN workspaces w ON w.id = s.workspace_id
           LEFT JOIN projects p ON p.id = w.project_id
           LEFT JOIN projects pm ON pm.root_path = s.cwd AND w.id IS NULL
          WHERE s.id = ?`,
      );
      for (const [id, call] of [...this.pending]) {
        if (this.now() - call.at > PENDING_TTL_MS) {
          this.pending.delete(id);
          continue;
        }
        const rows = result.all(call.sessionId, call.seq, `%${id}%`) as Row[];
        let outcome: "ok" | "failed" | null = null;
        for (const r of rows) {
          try {
            for (const block of blocks(JSON.parse(r.payload as string))) {
              if (block.type === "tool_result" && block.tool_use_id === id)
                outcome = block.is_error === true ? "failed" : "ok";
            }
          } catch {
            // unreadable row
          }
        }
        if (!outcome) continue;
        this.pending.delete(id);
        if (outcome === "failed") continue;
        const info = session.get(call.sessionId) as Row | undefined;
        done.push({
          sessionId: call.sessionId,
          projectId: typeof info?.project_id === "string" ? info.project_id : null,
          cwd: typeof info?.cwd === "string" ? info.cwd : "/",
          toolName: call.name,
          input: call.input,
        });
      }
      return done;
    } catch {
      return [];
    } finally {
      db.close();
    }
  }
}

export interface FigcraftOptions {
  /** The add-on's own folder under the support dir; pictures and `renders.json` live here. */
  dataDir: string;
  /** The `figcraft-cli` path, or null when it is not installed (asked at most every 30 s). */
  detect: () => string | null;
  enabled: () => boolean;
  source: ToolSource;
  run?: Runner;
  now?: () => number;
  /** Told when a render was recorded (the daemon refreshes `/state`). */
  changed?: () => void;
  log?: (message: string, data?: Record<string, unknown>) => void;
}

interface FileState {
  inFlight: boolean;
  last: number;
  timer: NodeJS.Timeout | null;
  job: ToolDone | null;
}

/** Live renders of a Duck's Figcraft work: off and inert unless enabled and installed. */
export class Figcraft {
  private readonly run: Runner;
  private readonly now: () => number;
  private readonly files = new Map<string, FileState>();
  private renders: FigcraftRender[] = [];
  private detected: { at: number; bin: string | null } | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly options: FigcraftOptions) {
    this.run = options.run ?? execRunner;
    this.now = options.now ?? Date.now;
    this.renders = this.load();
  }

  /** The `figcraft-cli` path now (cached 30 s), or null. */
  bin(): string | null {
    const at = this.now();
    if (!this.detected || at - this.detected.at > DETECT_CACHE_MS) {
      let bin: string | null;
      try {
        bin = this.options.detect();
      } catch {
        bin = null;
      }
      this.detected = { at, bin };
    }
    return this.detected.bin;
  }

  active(): boolean {
    return this.options.enabled() && this.bin() !== null;
  }

  view(): FigcraftView {
    return {
      installed: this.bin() !== null,
      enabled: this.options.enabled(),
      openApp: APP_NAME,
      renders: this.active() ? this.renders : [],
    };
  }

  /** The MCP server offered to Ducks: only when enabled and installed. */
  mcpServers(): Record<string, { command: string; args: string[] }> {
    const bin = this.active() ? this.bin() : null;
    return bin ? { [MCP_SERVER]: { command: bin, args: [...MCP_ARGV] } } : {};
  }

  start(pollMs = POLL_MS): void {
    this.stop();
    this.timer = setInterval(() => this.tick(), pollMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const state of this.files.values()) if (state.timer) clearTimeout(state.timer);
    this.files.clear();
  }

  /** One look for finished Figcraft tool calls; never throws. */
  tick(): void {
    try {
      if (!this.active()) {
        this.options.source.reset();
        return;
      }
      for (const done of this.options.source.poll()) this.request(done);
    } catch (error) {
      this.options.log?.("figcraft poll failed", { error: String(error) });
    }
  }

  /** A completed Figcraft tool call: render its file (debounced, one in flight per file). */
  request(done: ToolDone): void {
    if (!done.toolName.startsWith(TOOL_PREFIX)) return;
    const file = figcraftFile(done.input, done.cwd);
    if (!file) return;
    let state = this.files.get(file);
    if (!state) this.files.set(file, (state = { inFlight: false, last: 0, timer: null, job: null }));
    state.job = done;
    if (state.inFlight || state.timer) return;
    this.schedule(file, state);
  }

  private schedule(file: string, state: FileState): void {
    const wait = Math.max(0, state.last + DEBOUNCE_MS - this.now());
    state.timer = setTimeout(() => {
      state.timer = null;
      void this.render(file, state);
    }, wait);
    state.timer.unref();
  }

  private async render(file: string, state: FileState): Promise<void> {
    const job = state.job;
    state.job = null;
    const bin = this.bin();
    if (!job || !bin || !this.options.enabled()) return;
    state.inFlight = true;
    const dir = path.join(this.options.dataDir, "renders");
    const name = crypto.createHash("sha1").update(file).digest("hex").slice(0, 16);
    const final = path.join(dir, `${name}.png`);
    const temp = path.join(dir, `${name}.${process.pid}.tmp.png`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const ok = await this.run(bin, renderArgv(file, temp), RENDER_TIMEOUT_MS);
      if (ok && fs.existsSync(temp)) {
        fs.renameSync(temp, final);
        this.record({
          file,
          renderPath: final,
          renderedAt: new Date(this.now()).toISOString(),
          sessionId: job.sessionId,
          projectId: job.projectId,
          openPath: file,
        });
      } else {
        this.options.log?.("figcraft render failed", { file });
      }
    } catch (error) {
      this.options.log?.("figcraft render failed", { file, error: String(error) });
    } finally {
      fs.rmSync(temp, { force: true });
      state.inFlight = false;
      state.last = this.now();
      if (state.job && !state.timer) this.schedule(file, state);
    }
  }

  private record(render: FigcraftRender): void {
    this.renders = [render, ...this.renders.filter((r) => r.file !== render.file)].slice(0, MAX_RENDERS);
    try {
      const file = path.join(this.options.dataDir, "renders.json");
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ renders: this.renders }), { mode: 0o600 });
      fs.renameSync(temp, file);
    } catch {
      // the picture is on disk; only the list across restarts is lost
    }
    this.options.changed?.();
  }

  private load(): FigcraftRender[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(this.options.dataDir, "renders.json"), "utf8")) as {
        renders?: unknown;
      };
      if (!Array.isArray(parsed.renders)) return [];
      return parsed.renders
        .filter((r): r is FigcraftRender => {
          const x = r as Partial<FigcraftRender> | null;
          return (
            !!x && typeof x.file === "string" && typeof x.renderPath === "string" && typeof x.renderedAt === "string"
          );
        })
        .slice(0, MAX_RENDERS);
    } catch {
      return [];
    }
  }
}
