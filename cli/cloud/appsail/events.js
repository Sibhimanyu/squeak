// The Squeak CLI Pond's event log, as pure functions (cli/docs/api.md, "Events"). Everything that happens in a Pond is one
// event in the Pond's append-only log (feed.js gives each its seq); Tasks, the Board and questions are the log folded
// into a state. No store, no clock and no network here: routes.js and ponds.js do the I/O and call these.
//
//   plan(state, ctx, input)  validates one request against the state and returns the event to append, plus warnings
//   apply(state, event)      folds one stored event (with its seq) into the state, in place
//   emptyState()             the state of a Pond with no events
//
// Numbers a person reads (#n for Tasks, q<n> for questions) come from counters in the state (nextTask, nextQuestion), taken by the caller before the event is written and
// are stored in the event, so folding the same log always gives the same state, whoever reads it.

const WAKE_CAP = 8;
/** A Duck with no live `squeak wait` and no activity for this long is away (ADR 0005). `squeak wait` reconnects every 50 s. */
const AWAY_MS = 2 * 60 * 1000;
/** An away Duck keeps its Claims this long, for a resume; then they are released with a notice in the Room. */
const CLAIM_HOLD_MS = 2 * 60 * 60 * 1000;
const GOODBYE_MS = 24 * 60 * 60 * 1000;

/** Duck names Squeak hands out: short, friendly, easy to @mention. */
const DUCK_NAMES = [
  "Ember",
  "Pip",
  "Puddle",
  "Quill",
  "Biscuit",
  "Marlow",
  "Dot",
  "Waddle",
  "Juniper",
  "Sprout",
  "Fennel",
  "Tansy",
  "Mochi",
  "Pebble",
  "Clover",
  "Nutmeg",
  "Wren",
  "Olive",
  "Maple",
  "Sorrel",
  "Bramble",
  "Cricket",
  "Dill",
  "Fig",
  "Gus",
  "Hazel",
  "Indigo",
  "Jelly",
  "Kiwi",
  "Lark",
  "Mallow",
  "Nimbus",
  "Otter",
  "Poppy",
  "Rumble",
  "Saffron",
  "Toast",
  "Umber",
  "Violet",
  "Willow",
];

/**
 * The Pond's colours: dark enough to read on Paper (all above 4.5:1), none in the duck's yellow band. Members and Ducks each
 * take the first colour no one else in the Pond of their kind holds; surfaces only draw `colorOf(index)`.
 */
const PALETTE = [
  "#C8366B",
  "#13877B",
  "#6B5BD6",
  "#2A6FB8",
  "#C8532B",
  "#3F8F3F",
  "#8E3FA8",
  "#0F7C9A",
  "#B3403F",
  "#4A55B8",
  "#A33D8C",
  "#2F6B4F",
  "#6D4C2F",
  "#5F6B7A",
];

/** Rotates a hex colour's hue by `deg` (past the palette's end: the same colours, shifted, never a repeat). */
function shiftHue(hex, deg) {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d) {
    s = d / (1 - Math.abs(2 * l - 1));
    h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  h = (((h + deg) % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [rr, gg, bb] =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x];
  const hx = (v) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${hx(rr)}${hx(gg)}${hx(bb)}`.toUpperCase();
}

/** The colour at an index: `{ c, soft }` (the colour and its 12% tint on white). Past the palette, a deterministic hue shift. */
function colorOf(index) {
  const base = PALETTE[index % PALETTE.length];
  const round = Math.floor(index / PALETTE.length);
  const c = round ? shiftHue(base, 23 * round) : base;
  const n = parseInt(c.slice(1), 16);
  const mix = (v) =>
    Math.round(v * 0.12 + 255 * 0.88)
      .toString(16)
      .padStart(2, "0");
  return { c, soft: `#${mix((n >> 16) & 255)}${mix((n >> 8) & 255)}${mix(n & 255)}`.toUpperCase() };
}

/** The first colour index not in `used` (a Set of numbers). */
function freeColor(used) {
  let i = 0;
  while (used.has(i)) i++;
  return i;
}

/**
 * Colour indices for `items` (`{ key, color?, order }`): the ones that have one keep it; the rest, oldest first, take the first free.
 * Returns Map(key -> index). Pure, so every reader sees the same colours.
 */
function assignColors(items) {
  const used = new Set(items.filter((i) => Number.isInteger(i.color)).map((i) => i.color));
  const out = new Map();
  for (const i of items) if (Number.isInteger(i.color)) out.set(i.key, i.color);
  for (const i of [...items].filter((x) => !Number.isInteger(x.color)).sort((a, b) => a.order - b.order)) {
    const c = freeColor(used);
    used.add(c);
    out.set(i.key, c);
  }
  return out;
}

/** What a person in a browser may post (cli/docs/api.md, "A person in a browser"). */
const PERSON_KINDS = ["say", "answer", "task.add", "task.give"];

const emptyState = () => ({
  seq: 0,
  ducks: {},
  tasks: {},
  questions: {},
  streak: 0,
  paused: false,
  nextTask: 1,
  nextQuestion: 1,
});

class CliError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
const bad = (message) => new CliError(400, "bad_request", message);

/** A Duck's name that is free among the live Ducks (random start, so two Ponds don't all begin with Ember). */
function pickName(state, random = Math.random) {
  const taken = new Set(Object.values(state.ducks).map((d) => d.name.toLowerCase()));
  const start = Math.floor(random() * DUCK_NAMES.length);
  for (let i = 0; i < DUCK_NAMES.length; i++) {
    const name = DUCK_NAMES[(start + i) % DUCK_NAMES.length];
    if (!taken.has(name.toLowerCase())) return name;
  }
  for (let n = 2; ; n++) {
    const name = `${DUCK_NAMES[start]} ${n}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

const duckRef = (d) => ({ id: d.id, name: d.name, harness: d.harness, owner: d.owner });

// ---- paths -------------------------------------------------------------------------------------------------------

const GLOB_CHARS = /[*?[{]/;
const literalPrefix = (g) => {
  const i = g.search(GLOB_CHARS);
  return i < 0 ? g : g.slice(0, i);
};
const cleanPath = (p) => String(p).trim().replace(/^\.\//, "").replace(/^\/+/, "");
/** True when two path globs may name the same file: advisory, so a literal-prefix comparison is enough. */
function globsOverlap(a, b) {
  const x = cleanPath(a);
  const y = cleanPath(b);
  if (!x || !y) return false;
  const hasX = GLOB_CHARS.test(x);
  const hasY = GLOB_CHARS.test(y);
  if (!hasX && !hasY) return x === y;
  const lx = literalPrefix(x);
  const ly = literalPrefix(y);
  return lx.startsWith(ly) || ly.startsWith(lx);
}

/** Paths named in free text: words with a slash or a file extension (src/api/users.ts, README.md). */
function pathsIn(text) {
  const out = new Set();
  for (const w of String(text || "").split(/[\s,;()`'"]+/)) {
    const t = w.replace(/[.:]+$/, "");
    if (/^[\w.@*-]+(\/[\w.@*-]+)+\/?$/.test(t) || /^[\w-]+\.[A-Za-z]{1,5}$/.test(t)) out.add(cleanPath(t));
  }
  return [...out];
}

const STOP = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "will",
  "have",
  "make",
  "some",
  "then",
  "work",
  "task",
]);
const words = (text) =>
  new Set(
    String(text || "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4 && !STOP.has(w)),
  );

/** Whether a Duck is active: seen in the last 2 minutes and not said away (its session ended). `seen` maps duck id to presence. */
const lastSeenOf = (duck, seen) => Math.max(duck.helloAt || 0, (seen[duck.id] && seen[duck.id].at) || 0);
const isActive = (duck, seen, now) => !(seen[duck.id] && seen[duck.id].away) && now - lastSeenOf(duck, seen) < AWAY_MS;

/**
 * Where an unaddressed Task goes: the active Duck (not the sender) whose Claim overlaps the Task's paths, else the one whose
 * goal and intent share the most words with the Task, if enough. No model: a score. Null leaves the Task open for everyone.
 */
function routeTask(state, ctx, task, senderId) {
  const taskPaths = [...new Set([...(task.paths || []), ...pathsIn(task.title), ...pathsIn(task.detail)])];
  const taskWords = words(`${task.title} ${task.detail || ""}`);
  let best = null;
  for (const d of Object.values(state.ducks)) {
    if (d.id === senderId || !isActive(d, ctx.seen, ctx.now)) continue;
    let overlaps = 0;
    for (const p of taskPaths) if ((d.claim || []).some((g) => globsOverlap(p, g))) overlaps++;
    let score = 0;
    let why = "paths";
    if (overlaps > 0) score = 100 * overlaps;
    else {
      const mine = words(`${d.goal || ""} ${d.intent || ""}`);
      let shared = 0;
      for (const w of taskWords) if (mine.has(w)) shared++;
      if (shared >= 2) {
        score = shared;
        why = "goal";
      }
    }
    if (score > 0 && (!best || score > best.score || (score === best.score && d.name < best.duck.name)))
      best = { score, duck: d, why };
  }
  return best && { to: { id: best.duck.id, name: best.duck.name }, why: best.why };
}

// ---- who a name means --------------------------------------------------------------------------------------------

/** A duck (by id or name) or a person (by account id, name or first name) of this Pond; null when nobody. */
function resolveTarget(state, members, text) {
  const t = String(text || "")
    .trim()
    .replace(/^@/, "");
  if (!t) return null;
  const low = t.toLowerCase();
  const ducks = Object.values(state.ducks);
  const duck = ducks.find((d) => d.id === t) || ducks.find((d) => d.name.toLowerCase() === low);
  if (duck) return { kind: "duck", id: duck.id, name: duck.name, duck };
  const people = Object.values(members);
  const byId = people.find((m) => m.userId === t);
  if (byId) return { kind: "person", id: byId.userId, name: byId.name, userId: byId.userId };
  const full = people.filter((m) => m.name.toLowerCase() === low || m.name.toLowerCase().replace(/\s+/g, "") === low);
  const firsts = full.length ? full : people.filter((m) => m.name.toLowerCase().split(/\s+/)[0] === low);
  if (firsts.length === 1)
    return { kind: "person", id: firsts[0].userId, name: firsts[0].name, userId: firsts[0].userId };
  return null;
}

const mentionsIn = (state, members, text) => {
  const found = [];
  const seen = new Set();
  for (const m of String(text || "").matchAll(/@([A-Za-z][\w-]*)/g)) {
    const r = resolveTarget(state, members, m[1]);
    if (r && !seen.has(r.id)) {
      seen.add(r.id);
      found.push(r);
    }
  }
  return found;
};

// ---- Task lookups ------------------------------------------------------------------------------------------------

const taskOf = (state, n) => {
  const t = state.tasks[String(Number(n))];
  if (!t) throw bad(`There is no Task #${n} in this Pond.`);
  return t;
};
const text = (v, max, what) => {
  if (typeof v !== "string" || !v.trim()) throw bad(`${what} is needed.`);
  return v.trim().slice(0, max);
};
const optText = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const pathList = (v) => {
  if (!Array.isArray(v)) throw bad("paths must be a list.");
  return v
    .filter((p) => typeof p === "string" && p.trim())
    .map((p) => cleanPath(p).slice(0, 300))
    .slice(0, 50);
};
const toRefOf = (r) => ({ kind: r.kind, id: r.id, name: r.name });

/**
 * Validates one request from a Duck and returns { event, warnings, alloc } to append: `event` is the document to store (no
 * seq yet), `alloc` says which number the caller must allocate first ("task" or "question"). `input` is the request body.
 * ctx = { now, members, seen, duck }.
 */
function plan(state, ctx, input) {
  // A person in a browser has no Duck: they post as themselves (ctx.person = {userId, name}), with `person:true`, only these kinds.
  const duck = ctx.duck || { id: "", owner: ctx.person };
  if (!input || typeof input.kind !== "string") throw bad("An event needs a kind.");
  if (!ctx.duck && !PERSON_KINDS.includes(input.kind)) throw bad("A person can say, answer, add a Task or give one.");
  const base = {
    at: ctx.now,
    kind: input.kind,
    ...(ctx.duck
      ? { duck: duckRef(ctx.duck), person: input.person === true }
      : { member: { userId: ctx.person.userId, name: ctx.person.name }, person: true }),
  };
  const warnings = [];
  const inbox = [];
  const notify = (entry) => {
    if (ctx.duck && entry.duck === duck.id) return;
    inbox.push(entry);
  };
  let wakes = false;
  let alloc = null;
  const ev = { ...base };

  switch (input.kind) {
    case "say": {
      ev.text = text(input.text, 4000, "Text");
      const hits = mentionsIn(state, ctx.members, ev.text);
      ev.mentions = hits.map((h) => h.id);
      for (const h of hits) {
        if (h.kind === "duck") notify({ duck: h.id, why: "mention" });
        else if (h.userId !== duck.owner.userId) notify({ user: h.userId, why: "mention" });
      }
      wakes = inbox.length > 0;
      break;
    }
    case "task.add": {
      ev.title = text(input.title, 200, "A title");
      const detail = optText(input.detail, 4000);
      if (detail) ev.detail = detail;
      const paths = input.paths === undefined ? [] : pathList(input.paths);
      if (paths.length) ev.paths = paths;
      if (input.parent !== undefined) ev.parent = taskOf(state, input.parent).n;
      alloc = "task";
      if (input.to !== undefined && input.to !== null && input.to !== "") {
        const r = resolveTarget(state, ctx.members, input.to);
        if (!r) throw bad(`There is nobody called ${String(input.to).slice(0, 60)} in this Pond.`);
        ev.to = toRefOf(r);
        if (r.kind === "duck") notify({ duck: r.id, why: "task" });
        else notify({ user: r.userId, why: "task" });
        wakes = true;
      } else {
        const routed = routeTask(state, ctx, { title: ev.title, detail, paths }, duck.id || null);
        if (routed) {
          ev.routed = routed;
          ev.to = { kind: "duck", id: routed.to.id, name: routed.to.name };
          notify({ duck: routed.to.id, why: "task" });
          wakes = true;
        }
      }
      break;
    }
    case "task.give": {
      const t = taskOf(state, input.task);
      if (t.state === "done") throw bad(`Task #${t.n} is already done.`);
      const r = resolveTarget(state, ctx.members, input.to);
      if (!r) throw bad(`There is nobody called ${String(input.to).slice(0, 60)} in this Pond.`);
      ev.task = t.n;
      ev.to = toRefOf(r);
      if (r.kind === "duck") notify({ duck: r.id, why: "task" });
      else notify({ user: r.userId, why: "task" });
      wakes = true;
      break;
    }
    case "task.edit": {
      const t = taskOf(state, input.task);
      if (t.state === "done") throw bad(`Task #${t.n} is already done.`);
      ev.task = t.n;
      const title = optText(input.title, 200);
      const detail = optText(input.detail, 4000);
      if (!title && !detail) throw bad("Give the new text for the Task.");
      if (title) ev.title = title;
      if (detail) ev.detail = detail;
      // Whoever holds it, and whoever it was given to, learns the words changed; nobody is woken by it.
      if (t.by && t.by.id !== duck.id) notify({ duck: t.by.id, why: "task" });
      break;
    }
    case "task.take": {
      const t = taskOf(state, input.task);
      if (t.state === "done") throw bad(`Task #${t.n} is already done.`);
      if (t.state === "taken" && t.by.id !== duck.id) throw bad(`Task #${t.n} is already taken by ${t.by.name}.`);
      if (t.state === "blocked" && t.by.id !== duck.id) throw bad(`Task #${t.n} is blocked, held by ${t.by.name}.`);
      ev.task = t.n;
      if (t.createdBy && t.createdBy.id !== duck.id) notify({ duck: t.createdBy.id, why: "task" });
      break;
    }
    case "task.release": {
      const t = taskOf(state, input.task);
      if (t.by && t.by.id !== duck.id) throw bad(`Task #${t.n} is held by ${t.by.name}, not you.`);
      ev.task = t.n;
      if (t.createdBy && t.createdBy.id !== duck.id) notify({ duck: t.createdBy.id, why: "task" });
      break;
    }
    case "task.block": {
      const t = taskOf(state, input.task);
      if (!t.by || t.by.id !== duck.id) throw bad(`Take Task #${t.n} before blocking it.`);
      ev.task = t.n;
      ev.reason = text(input.reason, 1000, "A reason");
      if (t.createdBy && t.createdBy.id !== duck.id) notify({ duck: t.createdBy.id, why: "task" });
      break;
    }
    case "task.done": {
      const t = taskOf(state, input.task);
      if (t.state === "done") throw bad(`Task #${t.n} is already done.`);
      if (t.by && t.by.id !== duck.id) throw bad(`Task #${t.n} is held by ${t.by.name}, not you.`);
      ev.task = t.n;
      const summary = optText(input.summary, 2000);
      if (summary) ev.summary = summary;
      const pr = optText(input.pr, 500);
      if (pr) ev.pr = pr;
      const branch = optText(input.branch, 200);
      if (branch) ev.branch = branch;
      ev.milestone = true;
      if (t.createdBy && t.createdBy.id !== duck.id) notify({ duck: t.createdBy.id, why: "task" });
      break;
    }
    case "claim": {
      const paths = pathList(input.paths);
      if (!paths.length) throw bad("A claim needs at least one path.");
      ev.paths = paths;
      for (const other of Object.values(state.ducks)) {
        if (other.id === duck.id) continue;
        let hit = false;
        for (const p of paths) {
          const g = (other.claim || []).find((c) => globsOverlap(p, c));
          if (g) {
            warnings.push({ kind: "overlap", path: p, duck: duckRef(other), claim: g });
            hit = true;
          }
        }
        if (hit) notify({ duck: other.id, why: "claim" });
      }
      break;
    }
    case "unclaim":
      break;
    case "goal":
      ev.text = text(input.text, 500, "A goal");
      break;
    case "ask": {
      const r = resolveTarget(state, ctx.members, input.to);
      if (!r || r.kind !== "person") throw bad(`There is nobody called ${String(input.to || "").slice(0, 60)} to ask.`);
      ev.to = { userId: r.userId, name: r.name };
      ev.text = text(input.text, 4000, "A question");
      alloc = "question";
      notify({ user: r.userId, why: "question" });
      break;
    }
    case "answer": {
      const q = state.questions[String(Number(String(input.question).replace(/^q/i, "")))];
      if (!q) throw bad(`There is no question ${String(input.question).slice(0, 20)} in this Pond.`);
      if (q.to.userId !== duck.owner.userId) throw bad(`That question is for ${q.to.name}.`);
      if (q.answered) throw bad(`${q.n === undefined ? "That question" : `Question q${q.n}`} is already answered.`);
      ev.question = q.n;
      ev.text = text(input.text, 4000, "An answer");
      ev.person = true;
      if (state.ducks[q.from.id]) notify({ duck: q.from.id, why: "answer" });
      break;
    }
    case "milestone": {
      const what = ["pr.opened", "pr.merged", "note"].includes(input.what) ? input.what : null;
      if (!what) throw bad("A milestone is pr.opened, pr.merged or note.");
      ev.what = what;
      ev.text = text(input.text, 2000, "Text");
      const pr = optText(input.pr, 500);
      if (pr) ev.pr = pr;
      ev.milestone = true;
      break;
    }
    default:
      throw bad("That kind of event is not known.");
  }

  ev.wakes = wakes;
  ev.inbox = inbox;
  // While the Pond is paused, what an event wakes is marked, so a Duck knows to wait for a person.
  if (state.paused && !ev.person && inbox.length) ev.paused = true;
  if (state.paused) warnings.push({ kind: "paused" });
  return { event: ev, warnings, alloc };
}

/**
 * Work moving: a Task taken or finished, a claim, a pull request or note. The wake cap exists to stop Ducks chattering at each
 * other, so only wakes with no progress between them count.
 */
function isProgress(ev) {
  return ["task.take", "task.done", "claim", "milestone"].includes(ev.kind);
}

/** Whether, after `event`, the wake cap is reached and the relay must write the `paused` event. */
function reachesCap(state, event) {
  if (event.person || isProgress(event) || state.paused || !event.wakes) return false;
  return state.streak + 1 >= WAKE_CAP;
}

/** Folds one stored event (with its seq) into `state`, in place. */
function apply(state, ev) {
  state.seq = ev.seq;
  const task = ev.task !== undefined ? state.tasks[String(ev.task)] : undefined;
  switch (ev.kind) {
    case "hello":
      state.ducks[ev.duck.id] = {
        id: ev.duck.id,
        name: ev.duck.name,
        owner: ev.duck.owner,
        harness: ev.harness,
        ...(ev.model ? { model: ev.model } : {}),
        ...(ev.intent ? { intent: ev.intent } : {}),
        helloAt: ev.at,
        ...(Number.isInteger(ev.color) ? { color: ev.color } : {}),
        claim: [],
      };
      break;
    case "bye": {
      const id = ev.duck.id;
      delete state.ducks[id];
      for (const t of Object.values(state.tasks)) {
        if (t.state === "done") continue;
        if (t.by && t.by.id === id) {
          t.state = "open";
          delete t.by;
          delete t.to;
          delete t.reason;
        } else if (t.to && t.to.id === id && t.state === "open") delete t.to;
      }
      break;
    }
    case "task.add":
      state.tasks[String(ev.task)] = {
        n: ev.task,
        title: ev.title,
        ...(ev.detail ? { detail: ev.detail } : {}),
        ...(ev.paths ? { paths: ev.paths } : {}),
        ...(ev.parent ? { parent: ev.parent } : {}),
        ...(ev.to ? { to: ev.to } : {}),
        createdBy: ev.duck,
        state: "open",
      };
      break;
    case "task.give":
      if (task && task.state !== "done") {
        task.state = "open";
        delete task.by;
        delete task.reason;
        task.to = ev.to;
      }
      break;
    case "task.take":
      if (task && task.state !== "done" && (task.state === "open" || (task.by && task.by.id === ev.duck.id))) {
        task.state = "taken";
        task.by = ev.duck;
        delete task.reason;
        // Taking a Task is starting something: the Duck's goal becomes the Task's title.
        if (state.ducks[ev.duck.id]) {
          state.ducks[ev.duck.id].goal = task.title;
          state.ducks[ev.duck.id].goalAt = ev.at;
        }
      }
      break;
    case "task.release":
      if (task && task.state !== "done" && (!task.by || task.by.id === ev.duck.id)) {
        task.state = "open";
        delete task.by;
        delete task.to;
        delete task.reason;
      }
      break;
    case "task.block":
      if (task && task.by && task.by.id === ev.duck.id && task.state !== "done") {
        task.state = "blocked";
        task.reason = ev.reason;
      }
      break;
    case "task.done":
      if (task && task.state !== "done") {
        task.state = "done";
        task.by = ev.duck;
        delete task.reason;
        if (ev.pr) task.pr = ev.pr;
        if (ev.branch) task.branch = ev.branch;
        if (ev.summary) task.summary = ev.summary;
        // Finished work leaves the Board: its claim goes, and the goal moves to what the Duck still holds, or clears.
        const finisher = state.ducks[ev.duck.id];
        if (finisher) {
          const next = Object.values(state.tasks).find(
            (x) => x.n !== task.n && x.state === "taken" && x.by && x.by.id === finisher.id,
          );
          if (!next) finisher.claim = [];
          if (finisher.goal === task.title || (!next && finisher.goal)) {
            if (next) {
              finisher.goal = next.title;
              finisher.goalAt = ev.at;
            } else {
              delete finisher.goal;
              delete finisher.goalAt;
            }
          }
        }
      }
      break;
    case "task.edit":
      if (task && task.state !== "done") {
        const before = task.title;
        if (ev.title) task.title = ev.title;
        if (ev.detail) task.detail = ev.detail;
        const holder = task.by && state.ducks[task.by.id];
        if (ev.title && holder && holder.goal === before) holder.goal = ev.title;
      }
      break;
    case "claim":
      if (state.ducks[ev.duck.id]) state.ducks[ev.duck.id].claim = ev.paths;
      break;
    case "unclaim":
      if (state.ducks[ev.duck.id]) state.ducks[ev.duck.id].claim = [];
      break;
    case "goal":
      if (state.ducks[ev.duck.id]) {
        state.ducks[ev.duck.id].goal = ev.text;
        state.ducks[ev.duck.id].goalAt = ev.at;
      }
      break;
    case "ask":
      state.questions[String(ev.question)] = {
        n: ev.question,
        to: ev.to,
        from: ev.duck,
        text: ev.text,
        answered: false,
      };
      break;
    case "answer":
      if (state.questions[String(ev.question)]) state.questions[String(ev.question)].answered = true;
      break;
    case "paused":
      state.paused = true;
      break;
    default:
      break;
  }
  noteUpdate(state, ev);
  if (ev.person) {
    state.streak = 0;
    state.paused = false;
  } else if (isProgress(ev)) state.streak = 0;
  else if (ev.wakes) state.streak += 1;
}

/** A Duck's latest update: its last Milestone or Room line, kept to one line, with when. */
function noteUpdate(state, ev) {
  const d = ev.duck && state.ducks[ev.duck.id];
  if (!d || ev.person || ev.notice || ev.auto) return;
  let text = "";
  if (ev.kind === "say" || ev.kind === "milestone") text = ev.text;
  else if (ev.kind === "task.done") text = ev.summary || `Finished Task #${ev.task}`;
  if (!text) return;
  d.update = { text: String(text).replace(/\s+/g, " ").trim().slice(0, 160), at: ev.at };
}

/** The Pond's open question numbers each Duck is waiting on. */
const waitingDucks = (state) => {
  const set = new Set();
  for (const q of Object.values(state.questions)) if (!q.answered) set.add(q.from.id);
  return set;
};

/** What the public sees of a stored event: no routing internals. */
function publicEvent(ev) {
  const { inbox: _inbox, wakes: _wakes, ...rest } = ev;
  return rest;
}

/** `why` items of one Duck's Inbox from stored events (after the CLI's own read position): questions first. */
function inboxItems(events, duck) {
  const items = [];
  for (const ev of events) {
    if (ev.duck && ev.duck.id === duck.id) continue;
    const hit = (ev.inbox || []).find(
      (i) => i.all === true || i.duck === duck.id || (i.user !== undefined && i.user === duck.owner.userId),
    );
    if (!hit) continue;
    items.push({ why: hit.why, event: publicEvent(ev), ...(ev.paused ? { paused: true } : {}) });
  }
  const rank = (i) => (i.why === "question" ? 0 : 1);
  return items
    .map((it, i) => ({ it, i }))
    .sort((a, b) => rank(a.it) - rank(b.it) || a.i - b.i)
    .map((x) => x.it);
}

module.exports = {
  PALETTE,
  colorOf,
  freeColor,
  assignColors,
  CliError,
  WAKE_CAP,
  PERSON_KINDS,
  AWAY_MS,
  CLAIM_HOLD_MS,
  GOODBYE_MS,
  emptyState,
  plan,
  apply,
  reachesCap,
  pickName,
  resolveTarget,
  globsOverlap,
  pathsIn,
  duckRef,
  isActive,
  lastSeenOf,
  waitingDucks,
  publicEvent,
  inboxItems,
};
