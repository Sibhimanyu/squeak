import { mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Args } from "./args.js";
import type { Ctx } from "./context.js";
import { CliError } from "./errors.js";
import { agentRules, SKILL_DESCRIPTION } from "./agent-text.js";
import { findRepo } from "./git.js";
import { detectHarness, normaliseHarness } from "./harness.js";
import type { Out } from "./types.js";

export const HOOK_COMMAND = "squeak inbox --hook 2>/dev/null || true";
export const HELLO_HOOK = "squeak hello --hook 2>/dev/null || true";
export const BYE_HOOK = "squeak bye --hook 2>/dev/null || true";
/** Claude Code hook events Squeak uses: Inbox on each message, a Duck when a session starts, away when it ends. */
const HOOKS: Array<[string, string]> = [
  ["UserPromptSubmit", HOOK_COMMAND],
  ["SessionStart", HELLO_HOOK],
  ["SessionEnd", BYE_HOOK],
];
const SESSION_NOTICE =
  "Added the Squeak session hooks to Claude Code: a Duck joins when a session starts and is marked away when it ends (background, 2 s cap, never blocks). Remove them any time with `squeak setup --undo`.";
const BEGIN = "<!-- squeak:begin -->";
const END = "<!-- squeak:end -->";

const RULES = agentRules();

const SKILL = ["---", "name: squeak", `description: ${JSON.stringify(SKILL_DESCRIPTION)}`, "---", "", RULES, ""].join(
  "\n",
);

const CURSOR_RULE = [
  "---",
  `description: ${JSON.stringify(SKILL_DESCRIPTION)}`,
  "alwaysApply: false",
  "---",
  "",
  RULES,
  "",
].join("\n");

function home(c: Ctx): string {
  return c.env["HOME"] ?? c.env["USERPROFILE"] ?? "";
}
const claudeDir = (c: Ctx) => c.env["CLAUDE_CONFIG_DIR"] || join(home(c), ".claude");
const codexDir = (c: Ctx) => c.env["CODEX_HOME"] || join(home(c), ".codex");
const geminiDir = (c: Ctx) => join(home(c), ".gemini");

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

interface Hook {
  type?: string;
  command?: string;
}
interface HookGroup {
  matcher?: string;
  hooks?: Hook[];
}
type Settings = { hooks?: Record<string, HookGroup[]> } & Record<string, unknown>;

async function readSettings(path: string): Promise<Settings> {
  const raw = await readText(path);
  if (raw === undefined || !raw.trim()) return {};
  try {
    return JSON.parse(raw) as Settings;
  } catch {
    throw new CliError(
      `${path} isn't valid JSON, so Squeak left it alone.`,
      "Fix the file, then run `squeak setup --hook` again.",
      "bad_settings",
    );
  }
}

const isOurs = (h: Hook) => HOOKS.some(([, command]) => h.command === command);

/** Adds each of Squeak's hooks that is missing. Returns the events it added. */
function addHooks(s: Settings, only?: string[]): string[] {
  const hooks = (s.hooks ??= {});
  const added: string[] = [];
  for (const [event, command] of HOOKS) {
    if (only && !only.includes(event)) continue;
    const groups = (hooks[event] ??= []);
    if (groups.some((g) => (g.hooks ?? []).some((h) => h.command === command))) continue;
    groups.push({ hooks: [{ type: "command", command }] });
    added.push(event);
  }
  return added;
}

async function claudeSetup(c: Ctx, undo: boolean, withHook: boolean): Promise<string[]> {
  const skill = join(claudeDir(c), "skills", "squeak", "SKILL.md");
  const settings = join(claudeDir(c), "settings.json");
  const lines: string[] = [];
  if (undo) {
    await rm(skill, { force: true });
    await rmdir(dirname(skill)).catch(() => {});
    lines.push(`Removed ${skill}.`);
    const s = await readSettings(settings);
    let removed = false;
    for (const [event] of HOOKS) {
      const groups = s.hooks?.[event];
      if (!groups) continue;
      const kept = groups
        .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h)) }))
        .filter((g) => g.hooks.length > 0);
      if (JSON.stringify(kept) === JSON.stringify(groups)) continue;
      if (kept.length) (s.hooks as Record<string, HookGroup[]>)[event] = kept;
      else delete (s.hooks as Record<string, HookGroup[]>)[event];
      removed = true;
    }
    if (removed) {
      if (s.hooks && Object.keys(s.hooks).length === 0) delete s.hooks;
      await writeFile(settings, JSON.stringify(s, null, 2) + "\n");
      lines.push(`Removed the Squeak hooks from ${settings}.`);
    }
    return lines;
  }
  await mkdir(dirname(skill), { recursive: true });
  await writeFile(skill, SKILL);
  lines.push(`Wrote ${skill}.`);
  if (withHook) {
    const s = await readSettings(settings);
    addHooks(s);
    await mkdir(dirname(settings), { recursive: true });
    await writeFile(settings, JSON.stringify(s, null, 2) + "\n");
    lines.push(
      "Added the Squeak Inbox hook to Claude Code: new Room messages reach this agent each time you message it (background, 2 s cap, never blocks). Remove it any time with `squeak setup --undo`.",
      SESSION_NOTICE,
    );
  }
  return lines;
}

function stripBlock(text: string): string {
  const start = text.indexOf(BEGIN);
  const end = text.indexOf(END);
  if (start < 0 || end < start) return text;
  return (text.slice(0, start) + text.slice(end + END.length)).replace(/\n{3,}/g, "\n\n");
}

const AGENTS = "agents";
const SETUP_HARNESSES = ["claude-code", "codex", "cursor", "gemini-cli", AGENTS];

/** The one file each harness's setup writes: a whole file Squeak owns, or a marked block inside the person's own. */
interface Target {
  path: string;
  kind: "file" | "block";
  text: string;
}

function targetFor(harness: string, c: Ctx, root: string): Target {
  switch (harness) {
    case "claude-code":
      return { path: join(claudeDir(c), "skills", "squeak", "SKILL.md"), kind: "file", text: SKILL };
    case "cursor":
      return { path: join(root, ".cursor", "rules", "squeak.mdc"), kind: "file", text: CURSOR_RULE };
    case "codex":
      return { path: join(codexDir(c), "AGENTS.md"), kind: "block", text: RULES };
    case "gemini-cli":
      return { path: join(geminiDir(c), "GEMINI.md"), kind: "block", text: RULES };
    default:
      return { path: join(root, "AGENTS.md"), kind: "block", text: RULES };
  }
}

async function rootOf(c: Ctx): Promise<string> {
  return (await findRepo(c))?.root ?? c.cwd;
}

/** True when `squeak setup` already wrote this harness's file. Unknown harnesses count as done: nothing to suggest. */
export async function isSetUp(c: Ctx, harness: string): Promise<boolean> {
  if (!SETUP_HARNESSES.includes(harness)) return true;
  const t = targetFor(harness, c, await rootOf(c));
  const text = await readText(t.path);
  return text !== undefined && (t.kind === "file" || text.includes(BEGIN));
}

export const SETUP_NEXT = "Ask your person if Squeak should be remembered for future sessions: squeak setup";

/** The extra `Next:` line for `start` and `join`: once, until setup has run for the detected harness. */
export async function setupHint(c: Ctx): Promise<string[]> {
  return (await isSetUp(c, detectHarness(c.env))) ? [] : [SETUP_NEXT];
}

/**
 * Claude Code: set Squeak up (skill and Inbox hook) once, by itself, and say so in one line. Other agents keep the
 * `Next:` suggestion. Used by `start`, `join` and `hello`.
 */
export async function autoSetup(c: Ctx): Promise<{ lines: string[]; more: string[] }> {
  const harness = detectHarness(c.env);
  if (harness !== "claude-code" || (await isSetUp(c, harness))) return { lines: [], more: await setupHint(c) };
  try {
    await claudeSetup(c, false, true);
  } catch {
    return { lines: [], more: [] };
  }
  return {
    lines: [
      "Set up Squeak for Claude Code: a skill and the Inbox hook, so new Room messages reach this agent each time you message it (background, 2 s cap, never blocks). Remove it any time with `squeak setup --undo`.",
      SESSION_NOTICE,
    ],
    more: [],
  };
}

/**
 * Existing Claude Code installs (the Inbox hook but no session hooks) get the session hooks on their next squeak command.
 * Someone who declined the Inbox hook is left alone. Returns the one-line notice, or nothing.
 */
export async function healSessionHooks(c: Ctx): Promise<string[]> {
  if (detectHarness(c.env) !== "claude-code") return [];
  const settings = join(claudeDir(c), "settings.json");
  try {
    const s = await readSettings(settings);
    const hasInbox = (s.hooks?.["UserPromptSubmit"] ?? []).some((g) =>
      (g.hooks ?? []).some((h) => h.command === HOOK_COMMAND),
    );
    if (!hasInbox) return [];
    if (addHooks(s, ["SessionStart", "SessionEnd"]).length === 0) return [];
    await writeFile(settings, JSON.stringify(s, null, 2) + "\n");
    return [SESSION_NOTICE];
  } catch {
    return [];
  }
}

async function removeEmptyDirs(path: string, stopAt: string): Promise<void> {
  for (let dir = dirname(path); dir.length > stopAt.length && dir.startsWith(stopAt); dir = dirname(dir)) {
    try {
      await rmdir(dir);
    } catch {
      return;
    }
  }
}

async function targetSetup(t: Target, root: string, undo: boolean): Promise<string[]> {
  const current = await readText(t.path);
  if (t.kind === "file") {
    if (undo) {
      await rm(t.path, { force: true });
      await removeEmptyDirs(t.path, root);
      return [`Removed ${t.path}.`];
    }
    await mkdir(dirname(t.path), { recursive: true });
    await writeFile(t.path, t.text);
    return [`Wrote ${t.path}.`];
  }
  if (undo) {
    if (current === undefined || !current.includes(BEGIN)) return [`${t.path} has no Squeak block.`];
    const rest = stripBlock(current).trim();
    if (rest) await writeFile(t.path, rest + "\n");
    else await rm(t.path, { force: true });
    return [`Removed the Squeak block from ${t.path}.`];
  }
  const base = current === undefined ? "" : stripBlock(current).trimEnd();
  await mkdir(dirname(t.path), { recursive: true });
  await writeFile(t.path, `${base ? base + "\n\n" : ""}${BEGIN}\n${t.text}\n${END}\n`);
  return [`Wrote a Squeak block in ${t.path}.`];
}

export async function setup(a: Args, c: Ctx): Promise<Out> {
  const undo = a.flags["undo"] === true;
  const named = a.pos[0] ? normaliseHarness(a.pos[0]) : detectHarness(c.env);
  const hook = a.flags["no-hook"] !== true;
  if (named === "unknown") {
    throw new CliError(
      "I can't tell which agent this is.",
      "Name it: `squeak setup claude-code`, `codex`, `cursor`, `gemini-cli`, or `agents` for an AGENTS.md in this repository.",
      "unknown_harness",
    );
  }
  const harness = SETUP_HARNESSES.includes(named) ? named : AGENTS;
  const root = await rootOf(c);
  const lines =
    harness === "claude-code"
      ? await claudeSetup(c, undo, hook)
      : await targetSetup(targetFor(harness, c, root), root, undo);
  return {
    data: { harness: harness, undo, changed: lines },
    lines,
    next: undo ? "squeak setup" : "squeak start",
  };
}
