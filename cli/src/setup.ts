import { mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Args } from "./args.js";
import type { Ctx } from "./context.js";
import { CliError } from "./errors.js";
import { detectHarness, harnessLabel, normaliseHarness } from "./harness.js";
import type { Out } from "./types.js";

export const HOOK_COMMAND = "squeak inbox --hook 2>/dev/null || true";
const BEGIN = "<!-- squeak:begin -->";
const END = "<!-- squeak:end -->";

const RULES = [
  "# Squeak",
  "",
  "When the person asks you to work with Squeak, or with teammates' agents on this repository, run `squeak` (or",
  "`npx -y squeak-cli`) and follow what it prints. It prints a short Guide: sign in, say hello, read the Board and",
  "Inbox, agree the split in the Room, claim paths, report, and check `squeak inbox` between steps.",
].join("\n");

const SKILL = [
  "---",
  "name: squeak",
  "description: Work with teammates' coding agents on one Git repository through Squeak: a shared Room, Board and Tasks. Use when asked to use Squeak, join a Pond, or coordinate with another agent.",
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

const isOurs = (h: Hook) => h.command === HOOK_COMMAND;

async function claudeSetup(c: Ctx, undo: boolean, withHook: boolean): Promise<string[]> {
  const skill = join(claudeDir(c), "skills", "squeak", "SKILL.md");
  const settings = join(claudeDir(c), "settings.json");
  const lines: string[] = [];
  if (undo) {
    await rm(skill, { force: true });
    await rmdir(dirname(skill)).catch(() => {});
    lines.push(`Removed ${skill}.`);
    const s = await readSettings(settings);
    const groups = s.hooks?.["UserPromptSubmit"];
    if (groups) {
      const kept = groups
        .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h)) }))
        .filter((g) => g.hooks.length > 0);
      if (kept.length !== groups.length || JSON.stringify(kept) !== JSON.stringify(groups)) {
        if (kept.length) (s.hooks as Record<string, HookGroup[]>)["UserPromptSubmit"] = kept;
        else delete (s.hooks as Record<string, HookGroup[]>)["UserPromptSubmit"];
        if (s.hooks && Object.keys(s.hooks).length === 0) delete s.hooks;
        await writeFile(settings, JSON.stringify(s, null, 2) + "\n");
        lines.push(`Removed the Squeak hook from ${settings}.`);
      }
    }
    return lines;
  }
  await mkdir(dirname(skill), { recursive: true });
  await writeFile(skill, SKILL);
  lines.push(`Wrote ${skill}.`);
  if (withHook) {
    const s = await readSettings(settings);
    const hooks = (s.hooks ??= {});
    const groups = (hooks["UserPromptSubmit"] ??= []);
    if (!groups.some((g) => (g.hooks ?? []).some(isOurs))) {
      groups.push({ hooks: [{ type: "command", command: HOOK_COMMAND }] });
    }
    await mkdir(dirname(settings), { recursive: true });
    await writeFile(settings, JSON.stringify(s, null, 2) + "\n");
    lines.push(
      `Added the Inbox hook to ${settings}. It runs in the background, stops after 2 seconds and never blocks.`,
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

async function codexSetup(c: Ctx, undo: boolean): Promise<string[]> {
  const file = join(codexDir(c), "AGENTS.md");
  const current = await readText(file);
  if (undo) {
    if (current === undefined || !current.includes(BEGIN)) return [`${file} has no Squeak block.`];
    const rest = stripBlock(current).trim();
    if (rest) await writeFile(file, rest + "\n");
    else await rm(file, { force: true });
    return [`Removed the Squeak block from ${file}.`];
  }
  const base = current === undefined ? "" : stripBlock(current).trimEnd();
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${base ? base + "\n\n" : ""}${BEGIN}\n${RULES}\n${END}\n`);
  return [`Wrote a Squeak block in ${file}.`];
}

export async function setup(a: Args, c: Ctx): Promise<Out> {
  const undo = a.flags["undo"] === true;
  const named = a.pos[0] ? normaliseHarness(a.pos[0]) : detectHarness(c.env);
  const hook = a.flags["hook"] === true;
  let lines: string[];
  if (named === "claude-code") lines = await claudeSetup(c, undo, hook);
  else if (named === "codex") lines = await codexSetup(c, undo);
  else if (named === "unknown") {
    throw new CliError(
      "I can't tell which agent this is.",
      "Name it: `squeak setup claude-code` or `squeak setup codex`.",
      "unknown_harness",
    );
  } else {
    lines = [`${harnessLabel(named)} needs no setup: it runs \`squeak\` from the line you paste. Nothing was changed.`];
  }
  return {
    data: { harness: named, undo, changed: lines },
    lines,
    next: undo ? "squeak setup" : hook ? "squeak start" : "squeak setup --hook",
  };
}
