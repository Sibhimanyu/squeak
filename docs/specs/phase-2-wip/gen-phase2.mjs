// Generates PLAN.md's phase-2 section and updates tickets.json from phase2-slices.mjs.
// Usage: node gen-phase2.mjs <repo>   (writes files; prints a summary)
import fs from "node:fs";
import path from "node:path";
import { SLICES, SPEC } from "./phase2-slices.mjs";

const repo = process.argv[2];
const ticketsPath = path.join(repo, "docs/specs/tickets.json");
const planPath = path.join(repo, "docs/specs/PLAN.md");
const tickets = JSON.parse(fs.readFileSync(ticketsPath, "utf8"));

const ids = new Set(SLICES.map((s) => s.id));
const famOf = (id) => id.replace(/[a-z]$/, "");
// Original phase-2 ids (from the old tickets map: everything mapped to a phase-2 issue).
const oldPhase2 = Object.entries(tickets.slices).filter(([, n]) => n >= 183 && n <= 235).map(([k]) => k);

// 24.2 after: every phase-2 slice nothing else in phase 2 waits on.
const needed = new Set(SLICES.filter((s) => s.id !== "24.2").flatMap((s) => s.after));
const leaves = SLICES.filter((s) => s.id !== "24.2" && !needed.has(s.id)).map((s) => s.id);
SLICES.find((s) => s.id === "24.2").after = leaves;

// Validate: after ids exist; no cycles inside phase 2.
for (const s of SLICES) for (const a of s.after) if (!ids.has(a) && !(a in tickets.slices)) throw new Error(`${s.id}: unknown after ${a}`);
const byId = Object.fromEntries(SLICES.map((s) => [s.id, s]));
const seen = new Set(), stack = new Set();
const visit = (id) => { if (stack.has(id)) throw new Error(`cycle at ${id}`); if (seen.has(id) || !byId[id]) return; stack.add(id); byId[id].after.forEach(visit); stack.delete(id); seen.add(id); };
SLICES.forEach((s) => visit(s.id));

// Families: original id -> sub-slice ids; terminals = members no other member waits on.
const families = {};
for (const s of SLICES) if (/[a-z]$/.test(s.id)) (families[famOf(s.id)] ??= []).push(s.id);
const terminals = Object.fromEntries(Object.entries(families).map(([f, m]) => [f, m.filter((x) => !m.some((y) => byId[y].after.includes(x)))]));

// tickets.json slices map: replace phase-2 entries in place (keep order), new ones get null until created.
const prior = tickets.slices;
const out = {};
let inserted = false;
for (const [k, v] of Object.entries(prior)) {
  if (oldPhase2.includes(k)) {
    if (!inserted) { for (const s of SLICES) out[s.id] = s.orig ? prior[s.orig] : (s.issue ?? null); inserted = true; }
    continue;
  }
  out[k] = v;
}
// keep already-created issue numbers if the script is re-run
for (const s of SLICES) if (!s.orig && prior[s.id]) out[s.id] = prior[s.id];
tickets.slices = out;

// Edges: drop edges from phase-2 slices (old ids and new); add from SLICES; remap other edges targeting split families.
const p2src = new Set([...oldPhase2, ...ids]);
const edges = [];
const seenEdge = new Set();
const add = (a, b) => { const k = `${a}>${b}`; if (!seenEdge.has(k)) { seenEdge.add(k); edges.push([a, b]); } };
let insertedEdges = false;
for (const [a, b] of tickets.edges) {
  if (p2src.has(a)) {
    if (!insertedEdges) { for (const s of SLICES) for (const x of s.after) add(s.id, x); insertedEdges = true; }
    continue;
  }
  if (families[b]) for (const t of terminals[b]) add(a, t);
  else add(a, b);
}
tickets.edges = edges;
fs.writeFileSync(ticketsPath, JSON.stringify(tickets, null, 2).replace(/\[\n\s+"([^"]+)",\n\s+"([^"]+)"\n\s+\]/g, '["$1", "$2"]') + "\n");

// PLAN.md phase-2 section.
const groups = [
  ["01", "Spec 01, chat status"], ["02", "Spec 02, Pond standing"], ["13", "Spec 13, Ask the Owner"],
  ["21", "Spec 21, early piece (13.2 needs it)"], ["03", "Spec 03, shared wire shapes"], ["07", "Spec 07, small shared pieces"],
  ["06", "Spec 06, residue"], ["24", "Spec 24, acceptance"],
];
const line = (s) => {
  const mark = s.early === "release" ? "" : "[early] ";
  const files = s.files === "-" ? "" : ` ${s.files}.`;
  return `- ${s.id} ${mark}${s.what}.${files} ${s.size}. after: ${s.after.length ? s.after.join(", ") : "none"}. flag: ${s.flag}. migration: ${s.migration}. mock: ${s.mock}. lane: ${s.lane}.`;
};
const wrap = (text, width = 130) => {
  const words = text.split(" "); const lines = []; let cur = "";
  for (const w of words) { if ((cur + " " + w).trim().length > width && cur) { lines.push(cur); cur = "  " + w; } else cur = cur ? cur + " " + w : w; }
  if (cur) lines.push(cur); return lines.join("\n");
};
let sec = `### Phase 2: Foundations (01, 02, 13, 03, 07, 06; plus 21.6)

Checked against master \`db5f042a\` on 2026-11-30 and split where a slice was more than one Sonnet agent's day or mixed an
additive step with a visible one; agent briefs, lanes and the early-landing list are in \`docs/specs/phase-2-briefs.md\`.
\`[early]\` marks a slice that changes nothing people see: it may land on master before the phase-1 release once its \`after:\`
slices have merged. \`lane:\` is the planner lane (A status, B standing, Ask the Owner and idempotency, C wire and shared
pieces, D residue). A split slice keeps its id with a letter; an \`after:\` elsewhere in this plan that names the unsplit id
(e.g. \`01.7\`, \`02.2\`, \`03.2\`, \`21.6\`) means every slice of that family.
`;
for (const [g, title] of groups) {
  const rows = SLICES.filter((s) => s.id.split(".")[0] === g);
  if (!rows.length) continue;
  sec += `\n${title}\n\n` + rows.map((s) => wrap(line(s))).join("\n") + "\n";
}
const plan = fs.readFileSync(planPath, "utf8");
const start = plan.indexOf("### Phase 2: Foundations");
const end = plan.indexOf("### Phase 3:");
fs.writeFileSync(planPath, plan.slice(0, start) + sec + "\n" + plan.slice(end));

fs.writeFileSync(new URL("./phase2-derived.json", import.meta.url), JSON.stringify({ families, terminals, leaves }, null, 2));
console.log("slices", SLICES.length, "new", SLICES.filter((s) => !s.orig).length, "families", Object.keys(families).length);
console.log("24.2 after:", leaves.join(", "));
