import fs from "node:fs";
import path from "node:path";

import type { NewChatAgent } from "../fleet/chat-starter.js";
import { isSqueakReadOnlyTool } from "./agent-tools.js";
import { findCatalogModel, resolveRequestedModel } from "./model-catalog.js";

/**
 * Duck roles (spec 22): plain Markdown files a person writes. Pond roles live in `<pond root>/.squeak/roles/*.md`,
 * personal ones in `<support dir>/roles/*.md`; a Pond role replaces a personal one of the same name (case-insensitive).
 *
 *     ---
 *     name: Reviewer
 *     description: Reads the change and says what is wrong with it
 *     model: sonnet-5-5-1m
 *     effort: high
 *     tools: read, shell
 *     ---
 *     Instructions: the body, which goes in front of the Duck's first prompt.
 *
 * A bad file is skipped and reported (`invalid`); it never breaks a list or a start.
 */

/**
 * The closed vocabulary of tool kinds (22.8 enforces it), Claude's tools grouped as the permission hook groups them.
 * `read`: Read, Glob, Grep. `edit`: Edit, Write, NotebookEdit. `shell`: Bash. `web`: WebFetch, WebSearch.
 * `squeak`: the `mcp__squeak__*` tools.
 */
export const TOOL_KINDS = ["read", "edit", "shell", "web", "squeak"] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

export const EFFORTS = ["low", "medium", "high"] as const;
export type RoleEffort = (typeof EFFORTS)[number];

export type RoleSource = "pond" | "personal";

export interface DuckRole {
  name: string;
  description: string;
  /** As written in the file (an id or alias); null when the role does not say. Use `resolveModel`. */
  model: string | null;
  effort: RoleEffort | null;
  /** Never empty: a file without `tools` allows every kind. */
  tools: ToolKind[];
  /** The body: what goes in front of the Duck's first prompt (may be empty). */
  instructions: string;
  source: RoleSource;
}

export interface InvalidRole {
  file: string;
  reason: string;
}

/** What the Mac's role picker draws (`GET /native/projects/<id>/roles`): no instructions, Pond roles first. */
export interface RoleList {
  roles: Array<Omit<DuckRole, "instructions">>;
  invalid: InvalidRole[];
}

const MAX_BYTES = 32 * 1024;
const KEYS = new Set(["name", "description", "model", "effort", "tools"]);

const unquote = (v: string): string =>
  v
    .trim()
    .replace(/^(["'])(.*)\1$/, "$2")
    .trim();

/** Parses one role file's text; a string is the one-line reason it is not a role. */
export function parseRole(text: string, source: RoleSource): DuckRole | string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines[0]?.trim() !== "---") return "it must start with a --- front matter block";
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) return "the front matter block has no closing ---";
  const seen = new Map<string, string>();
  for (const line of lines.slice(1, end)) {
    if (!line.trim()) continue;
    const m = /^([A-Za-z]+):(.*)$/.exec(line.trim());
    if (!m) return `“${line.trim().slice(0, 40)}” is not a key: value line`;
    const key = m[1]!.toLowerCase();
    if (!KEYS.has(key)) return `unknown key “${key}”`;
    if (seen.has(key)) return `“${key}” is given twice`;
    seen.set(key, unquote(m[2]!));
  }
  const name = seen.get("name");
  if (!name) return "it has no name";
  if (name.length > 40) return "the name is longer than 40 characters";
  let effort: RoleEffort | null = null;
  const rawEffort = seen.get("effort");
  if (rawEffort) {
    const e = rawEffort.toLowerCase();
    if (!(EFFORTS as readonly string[]).includes(e)) return `effort “${rawEffort}” is not low, medium or high`;
    effort = e as RoleEffort;
  }
  let tools: ToolKind[] = [...TOOL_KINDS];
  const rawTools = seen.get("tools");
  if (rawTools !== undefined) {
    const kinds = rawTools
      .split(",")
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    const bad = kinds.find((k) => !(TOOL_KINDS as readonly string[]).includes(k));
    if (bad) return `tool kind “${bad}” is not one of ${TOOL_KINDS.join(", ")}`;
    if (!kinds.length) return "tools is empty; leave the line out to allow every kind";
    tools = TOOL_KINDS.filter((k) => kinds.includes(k));
  }
  return {
    name,
    description: (seen.get("description") ?? "").slice(0, 240),
    model: seen.get("model") || null,
    effort,
    tools,
    instructions: lines
      .slice(end + 1)
      .join("\n")
      .trim(),
    source,
  };
}

/** Every `*.md` in `dir`, parsed; a missing folder is no roles. Files are read in name order, so the result is stable. */
export function readRoleDir(dir: string, source: RoleSource): { roles: DuckRole[]; invalid: InvalidRole[] } {
  const roles: DuckRole[] = [];
  const invalid: InvalidRole[] = [];
  let names: string[];
  try {
    names = fs.readdirSync(dir).sort();
  } catch {
    return { roles, invalid };
  }
  const byName = new Map<string, string>();
  for (const file of names) {
    if (file.startsWith(".") || !file.toLowerCase().endsWith(".md")) continue;
    let text: string;
    try {
      const full = path.join(dir, file);
      const stat = fs.statSync(full);
      if (!stat.isFile()) continue;
      if (stat.size > MAX_BYTES) {
        invalid.push({ file, reason: "it is larger than 32 KB" });
        continue;
      }
      text = fs.readFileSync(full, "utf8");
    } catch {
      invalid.push({ file, reason: "it could not be read" });
      continue;
    }
    const parsed = parseRole(text, source);
    if (typeof parsed === "string") {
      invalid.push({ file, reason: parsed });
      continue;
    }
    const key = parsed.name.toLowerCase();
    const first = byName.get(key);
    if (first) {
      invalid.push({ file, reason: `${first} already has the name “${parsed.name}”` });
      continue;
    }
    byName.set(key, file);
    roles.push(parsed);
  }
  return { roles, invalid };
}

export interface RoleFolders {
  /** The Pond's project folder; null when there is none (only personal roles then). */
  pondRoot: string | null;
  /** The daemon's support directory; absent means no personal roles. */
  supportDir?: string | undefined;
}

export const pondRolesDir = (pondRoot: string): string => path.join(pondRoot, ".squeak", "roles");
export const personalRolesDir = (supportDir: string): string => path.join(supportDir, "roles");

/** All usable roles, Pond first then personal (a Pond role hides a personal one of the same name), and the bad files. */
export function loadRoles(f: RoleFolders): { roles: DuckRole[]; invalid: InvalidRole[] } {
  const pond = f.pondRoot ? readRoleDir(pondRolesDir(f.pondRoot), "pond") : { roles: [], invalid: [] };
  const mine = f.supportDir ? readRoleDir(personalRolesDir(f.supportDir), "personal") : { roles: [], invalid: [] };
  const taken = new Set(pond.roles.map((r) => r.name.toLowerCase()));
  return {
    roles: [...pond.roles, ...mine.roles.filter((r) => !taken.has(r.name.toLowerCase()))],
    invalid: [
      ...pond.invalid.map((i) => ({ file: `.squeak/roles/${i.file}`, reason: i.reason })),
      ...mine.invalid.map((i) => ({ file: `roles/${i.file}`, reason: i.reason })),
    ],
  };
}

export function listRoles(f: RoleFolders): RoleList {
  const { roles, invalid } = loadRoles(f);
  return {
    roles: roles.map((r) => ({
      name: r.name,
      description: r.description,
      model: r.model,
      effort: r.effort,
      tools: r.tools,
      source: r.source,
    })),
    invalid,
  };
}

export function findRole(f: RoleFolders, name: string): DuckRole | null {
  const want = name.trim().toLowerCase();
  return loadRoles(f).roles.find((r) => r.name.toLowerCase() === want) ?? null;
}

export interface ModelChoice {
  agent: NewChatAgent;
  model: string;
  /** The requested model is in the catalog (false: the start's own model was used). */
  known: boolean;
  /** The levels the model takes (an effort outside them is dropped). */
  levels: string[];
  /** The named second model the chat retries with once if the runner refuses `model`; null when none is known. */
  fallback: string | null;
}

/**
 * The model a role asks for, as the catalog knows it (an id, case-insensitive, or a Claude family alias such as `opus`),
 * else the start's own default; either way through the catalog's one resolver, so a model refused earlier this run is
 * already swapped for its named second.
 */
export function resolveModel(requested: string | null, fallback: { agent: NewChatAgent; model: string }): ModelChoice {
  const asked = resolveRequestedModel(requested);
  const hit = asked ? findCatalogModel(asked.model) : undefined;
  if (asked && hit)
    return { agent: hit.agent, model: hit.id, known: true, levels: hit.levels, fallback: asked.fallback };
  const own = resolveRequestedModel(fallback.model);
  const ownHit = own ? findCatalogModel(own.model) : undefined;
  if (own && ownHit) {
    return { agent: ownHit.agent, model: ownHit.id, known: false, levels: ownHit.levels, fallback: own.fallback };
  }
  return { agent: fallback.agent, model: fallback.model, known: false, levels: [], fallback: null };
}

/** What a start takes from a role: the model and effort, and the text that goes in front of the first prompt. */
export function roleStart(
  role: DuckRole,
  fallback: { agent: NewChatAgent; model: string },
): { agent: NewChatAgent; model: string; effort?: string; prefix: string } {
  // No model named: keep the start's own agent and model together, so they never disagree.
  const choice = resolveModel(role.model, fallback);
  const effort = role.effort && choice.levels.includes(role.effort) ? role.effort : undefined;
  const head = `For this task you act as the ${role.name}${role.description ? `: ${role.description}` : "."}`;
  return {
    agent: choice.agent,
    model: choice.model,
    ...(effort ? { effort } : {}),
    prefix: role.instructions ? `${head}\n\n${role.instructions}` : head,
  };
}

/** Claude's tools by kind. A tool in none of these (and not a Squeak tool) is refused to a Duck with a role, unless it is in `ALWAYS`. */
const KIND_OF_TOOL: Record<string, ToolKind> = {
  Read: "read",
  Glob: "read",
  Grep: "read",
  Edit: "edit",
  MultiEdit: "edit",
  Write: "edit",
  NotebookEdit: "edit",
  Bash: "shell",
  BashOutput: "shell",
  KillShell: "shell",
  WebFetch: "web",
  WebSearch: "web",
};

/** Tools that touch nothing: the agent's own bookkeeping and talking to the person. Never refused. */
const ALWAYS = new Set([
  "TodoWrite",
  "TodoRead",
  "Task",
  "Agent",
  "AskUserQuestion",
  "ExitPlanMode",
  "Skill",
  "ToolSearch",
  "SlashCommand",
]);

const KIND_PHRASE: Record<ToolKind, string> = {
  read: "read",
  edit: "edit files",
  shell: "run commands",
  web: "use the web",
  squeak: "use Squeak's tools",
};

/** The tool kind a tool name belongs to; null for a tool in no kind (another MCP server's, say). */
export function toolKindOf(toolName: string): ToolKind | null {
  if (toolName.startsWith("mcp__squeak__")) return "squeak";
  return KIND_OF_TOOL[toolName] ?? null;
}

const joinPhrases = (items: string[]): string =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/**
 * Why a Duck started with a role may not call this tool, as a sentence the agent can act on; null when it may. Only the
 * role's kinds are allowed. Squeak's own read-only tools stay allowed whatever the role says. Claude only: Codex does
 * not go through this (docs/agents/codex-runner.md).
 */
export function toolDenial(roleName: string, allowed: readonly string[], toolName: string): string | null {
  if (ALWAYS.has(toolName) || isSqueakReadOnlyTool(toolName)) return null;
  const kind = toolKindOf(toolName);
  if (kind && allowed.includes(kind)) return null;
  const may = joinPhrases(TOOL_KINDS.filter((k) => allowed.includes(k)).map((k) => KIND_PHRASE[k]));
  const not = kind ? KIND_PHRASE[kind] : `use ${toolName}`;
  return `This Duck is a ${roleName}: it may ${may || "only talk"}, not ${not}.`;
}
