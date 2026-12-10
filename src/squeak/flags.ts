import fs from "node:fs";
import path from "node:path";

import { logger } from "../utils/logger.js";

/**
 * One registry for Squeak's on/off switches (docs/flags.md).
 *
 * A flag's value comes from, in order: its environment variable (today's exact parsing), `flags.json` in the
 * support dir (staged rollout, read once at start), then the default. The registry decides nothing new: every
 * flag here parses exactly as its scattered call site did before.
 */
export type FlagStage = "stable" | "beta" | "off-switch";

/**
 * How an environment value is read.
 * - `off-word`: on unless the trimmed, lower-cased value is exactly `off`.
 * - `off-word-extended`: on unless the trimmed value is `off`, `0`, `false` or `no` (any case).
 * - `on-word`: off unless the trimmed value is `on`, `1`, `true` or `yes` (any case).
 */
export type FlagParse = "off-word" | "off-word-extended" | "on-word";

export interface FlagDefinition {
  name: string;
  env: string;
  default: boolean;
  description: string;
  stage: FlagStage;
  parse: FlagParse;
  /** Older environment variables that still set this flag (deprecated; the primary `env` wins when both are set). */
  envAliases?: readonly string[];
}

export const FLAGS = [
  {
    name: "cloud",
    env: "SQUEAK_CLOUD",
    default: false,
    description:
      "Squeak's hosted cloud: account sign-in, shared Ponds and Members, the phone and web channel, history and live uploads, Cliq's two-way mirror. Off (the default while the cloud is rebuilt) the daemon makes no cloud request at all; set SQUEAK_CLOUD=on to bring it back.",
    stage: "off-switch",
    parse: "on-word",
  },
  {
    name: "remote.verbose",
    env: "SQUEAK_REMOTE_VERBOSE",
    default: true,
    description:
      "Let a phone that opens a chat see its whole live turn (Show thinking live). Off refuses it on the Mac.",
    stage: "off-switch",
    parse: "off-word",
  },
  {
    name: "remote.local",
    env: "SQUEAK_REMOTE_LOCAL",
    default: true,
    description: "The direct same-Wi-Fi path to a paired phone.",
    stage: "off-switch",
    parse: "off-word",
  },
  {
    name: "caffeinate",
    env: "SQUEAK_CAFFEINATE",
    default: true,
    description: "Keep the Mac awake while an agent works. SQUEAK_CAFFEINATE=working also stops the plugged-in hold.",
    stage: "off-switch",
    parse: "off-word",
  },
  {
    name: "askFormat",
    env: "SQUEAK_ASK_FORMAT",
    default: true,
    description: "Tell agents how to ask, so a closing question becomes buttons (install-hooks).",
    stage: "off-switch",
    parse: "off-word-extended",
  },
  {
    name: "autoTitle",
    env: "SQUEAK_AUTO_TITLE",
    default: true,
    description: "Name a new native chat with one small Claude call; off names it from the first message locally.",
    stage: "off-switch",
    parse: "off-word",
  },
  {
    name: "roomSummary",
    env: "SQUEAK_ROOM_SUMMARY",
    default: true,
    description: "Write a pond room's working line for a chat that did not post one, with one small Claude call.",
    stage: "off-switch",
    parse: "off-word",
  },
  {
    name: "roomJobs",
    env: "SQUEAK_ROOM_JOBS",
    default: true,
    description:
      "Check each person message in a pond room for a job with one small Claude call (manual jobs still work).",
    stage: "off-switch",
    parse: "off-word",
  },
  {
    name: "ownDucks",
    env: "SQUEAK_OWN_DUCKS",
    envAliases: ["SQUEAK_POND_OWN_THREADS"],
    default: false,
    description:
      "Beta (spec 26): a Member may run a Duck on their own Mac in a joined Git Pond, when the Owner has set the Pond's runOwnDucks to Members (or allowed one request). Off, Members' Ducks run on the Owner's Mac. SQUEAK_POND_OWN_THREADS and the name pondOwnThreads are deprecated aliases.",
    stage: "beta",
    parse: "on-word",
  },
  {
    name: "ducksOwnBranch",
    env: "SQUEAK_DUCKS_OWN_BRANCH",
    default: true,
    description:
      "Ducks start Pond-wide and choose their Streams (docs/adr/0003): a new Duck runs in the Pond's main folder, which is read-only for Ducks in a git pond, and opens or joins Streams with its agent tools streams, open_stream and leave_stream, several at once. On by default; off (SQUEAK_DUCKS_OWN_BRANCH=off or flags.json) keeps streams as the container. The name is from the earlier design and is kept so Macs and phones keep reading it.",
    stage: "stable",
    parse: "off-word-extended",
  },
  {
    name: "roomPostThreads",
    env: "SQUEAK_ROOM_POST_THREADS",
    default: true,
    description:
      "On by default; SQUEAK_ROOM_POST_THREADS=off (or flags.json false) turns it off. Room posts carry threads, reactions, edit and delete (spec 19): a reply joins its parent's thread, reactions and edits are applied and written to the Room's documents. The columns and readers are always there; off, no post gets a thread, no reaction or edit is written and the documents are what they were.",
    stage: "off-switch",
    parse: "off-word-extended",
  },
  {
    name: "shareMemory",
    env: "SQUEAK_SHARE_MEMORY",
    default: true,
    description:
      "Publish a shared Pond's Memory (the entries' text, who wrote them and when) as one document the Owner's Mac writes and Members and the web read (spec 10, slice 10.1c). Off, nothing is written and a copy already in the cloud is removed.",
    stage: "off-switch",
    parse: "off-word-extended",
  },
  {
    name: "roomCards",
    env: "SQUEAK_ROOM_CARDS",
    default: true,
    description:
      "On by default; SQUEAK_ROOM_CARDS=off (or flags.json false) turns it off. A Duck's Room message is a card (spec 17): post_to_room takes headline, status, points, forYou and details instead of prose, and refuses prose with a reason to rewrite. Off, post_to_room takes text as before.",
    stage: "off-switch",
    parse: "off-word-extended",
  },
  {
    name: "handoverNote",
    env: "SQUEAK_HANDOVER_NOTE",
    default: true,
    description:
      "On by default; SQUEAK_HANDOVER_NOTE=off (or flags.json false) turns it off. Before a Duck compacts its chat or hands a Task on, it writes a short note of what was decided and what is still open into the Task's thread (spec 21.16; needs roomPostThreads). The daemon also fills each Squeak chat's contextPercent in /state from its stored token usage. Off, nothing is posted and contextPercent stays null for Squeak chats.",
    stage: "off-switch",
    parse: "off-word-extended",
  },
  {
    name: "taskPause",
    env: "SQUEAK_TASK_PAUSE",
    default: true,
    description:
      "On by default; SQUEAK_TASK_PAUSE=off (or flags.json false) turns it off. A Task whose Duck fails 3 turns in a row becomes needs-you with a plain reason, and a Task can be paused and resumed (spec 19.17): the Task act route takes pause and resume, a paused Task is held and never auto-started, and the Task carries failures, needsYou and paused. Off, none of that exists and a failed turn blocks the Task as before.",
    stage: "off-switch",
    parse: "off-word-extended",
  },
  {
    name: "planFirst",
    env: "SQUEAK_PLAN_FIRST",
    default: true,
    description:
      "On by default; SQUEAK_PLAN_FIRST=off (or flags.json false) turns it off. Big or risky Tasks are plan-first (spec 21.14): the Duck posts a short plan into the Task's thread and waits, in plan mode, until a person approves it; the decider picks which Tasks, and the mode can be switched on the Task before it starts. Off, every Task starts and works straight away as before.",
    stage: "off-switch",
    parse: "off-word-extended",
  },
  {
    name: "notificationChoices",
    env: "SQUEAK_NOTIFICATION_CHOICES",
    default: true,
    description:
      "On by default; SQUEAK_NOTIFICATION_CHOICES=off (or flags.json false) turns it off. Each person chooses what notifies them (mentions, Needs you, my Tasks finishing, any Task finishing) and the daemon drops the notices they turned off (spec 19.14). Off, every notice is made as before.",
    stage: "off-switch",
    parse: "off-word-extended",
  },
  {
    name: "taskFolder",
    env: "SQUEAK_TASK_FOLDER",
    default: true,
    description:
      "On by default; SQUEAK_TASK_FOLDER=off (or flags.json false) turns it off. Each Task has a folder of small text files (plans, notes, findings, deliverables) that any Duck working on it reads and adds to with the agent tools task_files, task_file_read and task_file_add (spec 19.16); the Task lists them as files. Off, those tools are not listed or answered, nothing is written and the Task lists no files.",
    stage: "off-switch",
    parse: "off-word-extended",
  },
  {
    name: "pondFolderMigration",
    env: "SQUEAK_POND_FOLDER_MIGRATION",
    default: false,
    description:
      "Beta, off until the owner approves it: the session host moves Pond folders into Squeak's layout (~/squeak/<pond>/main and ~/squeak/<pond>/streams/<stream>) once, from ~/squeak/repos, ~/squeak/workspaces and loose ~/squeak/<Name>, after a copy of native.db, skipping a Pond with a chat working and retrying later (docs/ponds.md, Folders). Off, nothing moves; new Ponds and Streams use the new layout either way.",
    stage: "beta",
    parse: "on-word",
  },
] as const satisfies readonly FlagDefinition[];

export type FlagName = (typeof FLAGS)[number]["name"];
/** Deprecated names that read and write the flag they point to (`flags.json`, `flag("pondOwnThreads")`). */
const LEGACY_NAMES = { pondOwnThreads: "ownDucks" } as const satisfies Record<string, FlagName>;
/** A name `flag()` accepts: a registered flag or a deprecated alias of one. */
export type FlagKey = FlagName | keyof typeof LEGACY_NAMES;
const canonical = (name: FlagKey): FlagName =>
  Object.hasOwn(LEGACY_NAMES, name) ? LEGACY_NAMES[name as keyof typeof LEGACY_NAMES] : (name as FlagName);
export type FlagSource = "env" | "file" | "default";

export interface FlagView {
  name: FlagName;
  env: string;
  value: boolean;
  source: FlagSource;
  default: boolean;
  stage: FlagStage;
  description: string;
}

export const FLAGS_FILE_NAME = "flags.json";

/** Parse a raw environment value with a flag's own rule. Unset or blank reads as the default (on). */
export function parseFlagEnv(parse: FlagParse, raw: string | undefined): boolean {
  const value = (raw ?? "").trim();
  if (parse === "on-word") return /^(?:on|1|true|yes)$/i.test(value);
  return parse === "off-word" ? value.toLowerCase() !== "off" : !/^(?:off|0|false|no)$/i.test(value);
}

function definitionOf(name: FlagName): FlagDefinition {
  return FLAGS.find((flag) => flag.name === name)!;
}

/** The raw environment value of a flag: its own variable, else the first deprecated alias that is set. */
function rawEnv(definition: FlagDefinition, env: NodeJS.ProcessEnv): string | undefined {
  for (const key of [definition.env, ...(definition.envAliases ?? [])]) {
    const raw = env[key];
    if (raw !== undefined && raw.trim() !== "") return raw;
  }
  return env[definition.env];
}

/**
 * Read `<supportDir>/flags.json`: a flat `{ "<flag name>": true | false }`. A missing file is empty; an invalid
 * file, and any unknown name or non-boolean value, is logged and ignored.
 */
export function readFlagFile(supportDir: string): Partial<Record<FlagName, boolean>> {
  const file = path.join(supportDir, FLAGS_FILE_NAME);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return {};
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    logger.warn(`flags: ${file} is not valid JSON; ignoring it`);
    return {};
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    logger.warn(`flags: ${file} must be an object of flag names to true/false; ignoring it`);
    return {};
  }
  const result: Partial<Record<FlagName, boolean>> = {};
  for (const [key, value] of Object.entries(data)) {
    const known = FLAGS.some((flag) => flag.name === key) || Object.hasOwn(LEGACY_NAMES, key);
    if (known && typeof value === "boolean") {
      const name = canonical(key as FlagKey);
      // The current name wins over a deprecated one when a file carries both.
      if (!(key !== name && Object.hasOwn(result, name))) result[name] = value;
    } else logger.warn(`flags: ignoring "${key}" in ${file} (${known ? "not true or false" : "unknown flag"})`);
  }
  return result;
}

export class FlagRegistry {
  constructor(private readonly overrides: Partial<Record<FlagName, boolean>> = {}) {}

  /** The value and where it came from. The environment is read on every call, so it always wins. */
  resolve(key: FlagKey, env: NodeJS.ProcessEnv = process.env): { value: boolean; source: FlagSource } {
    const name = canonical(key);
    const definition = definitionOf(name);
    const raw = rawEnv(definition, env);
    if (raw !== undefined && raw.trim() !== "") return { value: parseFlagEnv(definition.parse, raw), source: "env" };
    const override = this.overrides[name];
    if (override !== undefined) return { value: override, source: "file" };
    return { value: parseFlagEnv(definition.parse, raw), source: "default" };
  }

  flag(name: FlagKey, env: NodeJS.ProcessEnv = process.env): boolean {
    return this.resolve(name, env).value;
  }

  list(env: NodeJS.ProcessEnv = process.env): FlagView[] {
    return FLAGS.map((definition) => ({
      name: definition.name,
      env: definition.env,
      ...this.resolve(definition.name, env),
      default: definition.default,
      stage: definition.stage,
      description: definition.description,
    }));
  }
}

let current = new FlagRegistry();

/** Called once at start (config load): reads `flags.json` from the support dir. */
export function initFlags(supportDir: string): FlagRegistry {
  current = new FlagRegistry(readFlagFile(supportDir));
  return current;
}

export function flags(): FlagRegistry {
  return current;
}

/** The flag's value now. Without `initFlags` it is the environment and the default, as before the registry. */
export function flag(name: FlagKey, env: NodeJS.ProcessEnv = process.env): boolean {
  return current.flag(name, env);
}
