import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CliError } from "./errors.js";

export interface LocalDuck {
  id: string;
  name: string;
  harness: string;
  owner: string;
  /** The harness session this Duck was made for: a resumed session finds its Duck again. */
  session?: string;
}

export interface LocalState {
  pond?: { id: string; name: string; remote: string };
  ducks: LocalDuck[];
  /** Inbox read position per Duck id. */
  seen: Record<string, number>;
}

const FILE = "squeak-cli.json";

/** Local state lives in the Git directory, so every worktree has its own and nothing lands in the working tree. */
export async function readState(gitDir: string): Promise<LocalState> {
  try {
    const raw = JSON.parse(await readFile(join(gitDir, FILE), "utf8")) as Partial<LocalState>;
    return {
      ...(raw.pond ? { pond: raw.pond } : {}),
      ducks: raw.ducks ?? [],
      seen: raw.seen ?? {},
    };
  } catch {
    return { ducks: [], seen: {} };
  }
}

export async function writeState(gitDir: string, st: LocalState): Promise<void> {
  await mkdir(gitDir, { recursive: true });
  await writeFile(join(gitDir, FILE), JSON.stringify(st, null, 2) + "\n");
}

/** Which Duck this command acts as: `--as`, `$SQUEAK_DUCK`, or the folder's only Duck. */
export function pickDuck(st: LocalState, as: string | undefined, session?: string): LocalDuck {
  if (st.ducks.length === 0) {
    throw new CliError("You haven't said hello in this folder yet.", "Run `squeak hello`.", "no_hello", true);
  }
  if (as) {
    const wanted = as.replace(/^@/, "").toLowerCase();
    const hit = st.ducks.find((d) => d.name.toLowerCase() === wanted || d.id === as);
    if (!hit) {
      throw new CliError(
        `No Duck called ${as} here. This folder has ${st.ducks.map((d) => d.name).join(", ")}.`,
        "Pass one of those with `--as <name>`.",
        "unknown_duck",
      );
    }
    return hit;
  }
  const mine = session ? st.ducks.filter((d) => d.session === session) : [];
  if (mine.length === 1) return mine[0] as LocalDuck;
  if (st.ducks.length > 1) {
    throw new CliError(
      `This folder has more than one Duck: ${st.ducks.map((d) => d.name).join(", ")}.`,
      "Say which one you are with `--as <name>` (or set SQUEAK_DUCK=<name>).",
      "ambiguous_duck",
    );
  }
  return st.ducks[0] as LocalDuck;
}
