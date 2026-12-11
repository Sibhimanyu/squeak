export interface Args {
  pos: string[];
  flags: Record<string, string | true>;
  json: boolean;
}

const BOOLEAN = new Set([
  "json",
  "hook",
  "undo",
  "once",
  "no-open",
  "help",
  "version",
  "person",
  "peek",
  "mine",
  "force",
  "headless",
  "install",
  "uninstall",
  "create",
  "yes",
  "no-hook",
  "check",
  "test",
]);

export function parseArgs(argv: string[]): Args {
  const pos: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--") {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-h") flags["help"] = true;
    else if (arg.startsWith("--") && arg.length > 2) {
      const eq = arg.indexOf("=");
      if (eq > 0) flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (BOOLEAN.has(key) || next === undefined || next.startsWith("--")) flags[key] = true;
        else {
          flags[key] = next;
          i++;
        }
      }
    } else pos.push(arg);
  }
  return { pos, flags, json: flags["json"] === true };
}

/** A flag's text value, or undefined when absent or given bare. */
export function flag(a: Args, name: string): string | undefined {
  const v = a.flags[name];
  return typeof v === "string" ? v : undefined;
}

export function has(a: Args, name: string): boolean {
  return a.flags[name] !== undefined;
}
