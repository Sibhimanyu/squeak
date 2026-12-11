import type { Args } from "./args.js";
import { nextLine } from "./next.js";
import type { Ctx } from "./context.js";
import { duckBoardLines } from "./commands/board.js";
import { clock, duckLabel, eventLine } from "./render.js";
import { openSession } from "./session.js";
import type { Duck, EventRec, Out, PondState } from "./types.js";

// The one accent is the duck's yellow (#FFDA1A). A pixel dot travels round a Duck that is working.
const YELLOW = "\x1b[38;2;255;218;26m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";
const GLYPH_FRAMES = ["⠁", "⠂", "⠄", "⡀", "⢀", "⠠", "⠐", "⠈"];
const FRAME_MS = 250;
const REFRESH_MS = 3000;

const fit = (s: string, width: number) => (s.length > width ? s.slice(0, Math.max(0, width - 1)) + "…" : s);

interface Paint {
  color: boolean;
  width: number;
  frame: number;
}

function mark(d: Duck, p: Paint): string {
  const paint = (s: string) => (p.color ? `${YELLOW}${s}${RESET}` : s);
  if (d.presence !== "away" && d.state === "working")
    return paint(GLYPH_FRAMES[p.frame % GLYPH_FRAMES.length] as string);
  if (d.state === "waiting") return paint("▲");
  return " ";
}

/** One screenful: Ducks (the Board), Tasks, then the newest Room lines that fit. Plain text, 80 columns or whatever
 * the terminal says. */
export function renderWatch(state: PondState, events: EventRec[], p: Paint, rows = 40): string[] {
  const out: string[] = [];
  const bold = (s: string) => (p.color ? `${BOLD}${s}${RESET}` : s);
  const dim = (s: string) => (p.color ? `${DIM}${s}${RESET}` : s);
  const inner = p.width - 2;
  out.push(bold(fit(`Squeak · ${state.pond.name}`, p.width)));
  out.push("");
  out.push(dim("Board"));
  for (const d of state.ducks) {
    const [head, ...rest] = duckBoardLines(d);
    out.push(`${mark(d, p)} ${fit(head as string, inner)}`);
    for (const line of rest) out.push(`  ${fit(line.trim(), inner)}`);
  }
  if (!state.ducks.length) out.push("  Nobody has said hello yet.");
  out.push("");
  out.push(dim("Tasks"));
  const tasks = state.tasks
    .filter((t) => t.state !== "done")
    .concat(state.tasks.filter((t) => t.state === "done").slice(-3));
  for (const t of tasks) {
    const who = t.by ? `${duckLabel(t.by)}${t.away ? " (away)" : ""}` : "";
    out.push(`  ${fit(`#${t.n} ${t.state}${who ? ` · ${who}` : ""} · ${t.title}`, inner)}`);
  }
  if (!tasks.length) out.push("  No Tasks yet.");
  out.push("");
  out.push(dim("Room"));
  const room = events.map((e) => `  ${fit(`${clock(e.at)} ${eventLine(e)}`.trim(), inner)}`);
  const room_rows = Math.max(3, rows - out.length);
  out.push(...(room.length ? room.slice(-room_rows) : ["  The Room is quiet."]));
  return out;
}

async function load(s: Awaited<ReturnType<typeof openSession>>): Promise<{ state: PondState; events: EventRec[] }> {
  const id = s.pond().id;
  const state = await s.call<PondState>("GET", `/cli/ponds/${id}/state`);
  const r = await s.call<{ events: EventRec[] }>(
    "GET",
    `/cli/ponds/${id}/events?after=${Math.max(0, state.seq - 30)}&limit=200`,
  );
  return { state, events: r.events };
}

/** `view`: a live view that redraws when the Pond changes. Without a terminal (or with `--once`) it prints one frame. */
export async function view(a: Args, c: Ctx): Promise<Out> {
  const s = await openSession(c, a);
  s.pond();
  const color = c.tty && !c.env["NO_COLOR"];
  const live = c.tty && a.flags["once"] !== true;
  let { state, events } = await load(s);
  const paint = (frame: number) => renderWatch(state, events, { color, width: c.columns, frame });
  if (!live) {
    return {
      data: { ducks: state.ducks, tasks: state.tasks, events },
      lines: paint(0),
      next: nextLine("board_shown", {}),
    };
  }
  c.write("\x1b[?25l");
  try {
    let frame = 0;
    let lastFetch = c.now();
    while (!c.signal?.aborted) {
      c.write("\x1b[H\x1b[2J" + paint(frame).join("\n") + "\n");
      await c.sleep(FRAME_MS);
      frame++;
      if (c.now() - lastFetch >= REFRESH_MS) {
        lastFetch = c.now();
        try {
          const next = await load(s);
          state = next.state;
          events = next.events;
        } catch {
          // A missed refresh keeps the last picture on screen.
        }
      }
    }
  } finally {
    c.write("\x1b[?25h\n");
  }
  return { data: {}, lines: [] };
}
