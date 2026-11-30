// Syncs phase-2 slices to GitHub: creates new sub-issues, edits changed titles/bodies, syncs blocked-by edges.
// Usage: node gh-sync.mjs <repo> [--apply]
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { SLICES, SPEC } from "./phase2-slices.mjs";

const repo = process.argv[2];
const apply = process.argv.includes("--apply");
const R = "Sibhimanyu/squeak";
const ticketsPath = path.join(repo, "docs/specs/tickets.json");
const tickets = JSON.parse(fs.readFileSync(ticketsPath, "utf8"));
const oldTickets = JSON.parse(execFileSync("git", ["-C", repo, "show", "origin/master:docs/specs/tickets.json"], { encoding: "utf8" }));
const gh = (args, input) => execFileSync("gh", args, { encoding: "utf8", input, maxBuffer: 1 << 26 });
const api = (args) => JSON.parse(gh(["api", ...args]) || "null");
const log = (...a) => console.log(apply ? "" : "[dry]", ...a);

const plain = (t) => t.replace(/`/g, "");
const titleOf = (s) => {
  let t = plain(s.what).split("; ")[0];
  if (t.length > 110) t = t.slice(0, 110).replace(/\s+\S*$/, "") + "…";
  return `[${s.id}] ${t}`;
};
const LANES = { A: "A (status)", B: "B (standing, Ask the Owner, idempotency)", C: "C (wire and shared pieces)", D: "D (residue)", "-": "acceptance" };
const LANDS = { now: "may land before the phase-1 release (behaviour-neutral)", "after-p1-merge": "may land before the phase-1 release once its phase-1 `after:` slices have merged (behaviour-neutral)", release: "lands for the phase-2 release (changes what people see)" };
const bodyOf = (s, num) => {
  const spec = SPEC[s.id.split(".")[0]];
  const after = s.after.length ? s.after.map((a) => `${a} (#${tickets.slices[a]})`).join(", ") : "none";
  return `Part of #148

**Spec:** https://github.com/${R}/blob/master/docs/specs/${spec}.md
**Plan:** https://github.com/${R}/blob/master/docs/specs/PLAN.md (slice ${s.id})
**Brief:** https://github.com/${R}/blob/master/docs/specs/phase-2-briefs.md (slice ${s.id}: files with lines, first failing test, done when, risks)

${s.what}.${s.files === "-" ? "" : ` ${s.files}.`} ${s.size}.

**After:** ${after}
**Gates:** flag: ${s.flag} · migration: ${s.migration} · mock: ${s.mock}
**Lane:** ${LANES[s.lane]} · **Lands:** ${LANDS[s.early]}

Done when: the slice's behaviour and its tests (vitest, Swift) land green beside the code; shape changes regenerate fixtures in both suites; the matching docs/agents/*.md is updated.`;
};

// 1. Create new issues.
const idCache = {};
const issueId = (n) => (idCache[n] ??= api([`repos/${R}/issues/${n}`, "--jq", "{id: .id}"]).id);
for (const s of SLICES) {
  if (tickets.slices[s.id]) continue;
  log("create", titleOf(s));
  if (!apply) { tickets.slices[s.id] = 0; continue; }
  const url = gh(["issue", "create", "-R", R, "--title", titleOf(s), "--body-file", "-", "--label", "ready-for-agent", "--label", "phase:2"], bodyOf(s)).trim();
  const num = Number(url.split("/").pop());
  tickets.slices[s.id] = num;
  fs.writeFileSync(ticketsPath, JSON.stringify(tickets, null, 2).replace(/\[\n\s+"([^"]+)",\n\s+"([^"]+)"\n\s+\]/g, '["$1", "$2"]') + "\n");
  gh(["api", "-X", "POST", `repos/${R}/issues/148/sub_issues`, "-F", `sub_issue_id=${issueId(num)}`]);
  console.log("created", s.id, num);
}

// 2. Edit titles and bodies of existing phase-2 issues where they differ.
for (const s of SLICES) {
  const num = tickets.slices[s.id];
  if (!num) continue;
  const cur = apply || s.orig ? api([`repos/${R}/issues/${num}`, "--jq", "{title: .title, body: .body}"]) : null;
  if (!cur) continue;
  const t = titleOf(s), b = bodyOf(s);
  if (cur.title === t && cur.body === b) continue;
  log("edit", s.id, num, cur.title === t ? "(body)" : "(title+body)");
  if (apply) gh(["issue", "edit", String(num), "-R", R, "--title", t, "--body-file", "-"], b);
}

// 3. Blocked-by edges: for each source whose edge set changed, make GitHub match tickets.json.
const setOf = (t) => { const m = {}; for (const [a, b] of t.edges) (m[a] ??= new Set()).add(b); return m; };
const oldE = setOf(oldTickets), newE = setOf(tickets);
const sources = new Set([...Object.keys(newE), ...Object.keys(oldE)]);
for (const src of sources) {
  const num = tickets.slices[src] ?? oldTickets.slices[src];
  const want = new Set([...(newE[src] ?? [])].map((b) => tickets.slices[b]));
  const had = new Set([...(oldE[src] ?? [])].map((b) => oldTickets.slices[b]));
  const same = want.size === had.size && [...want].every((x) => had.has(x));
  if (same && tickets.slices[src]) continue;
  if (!num) continue;
  const cur = apply ? new Set(api([`repos/${R}/issues/${num}/dependencies/blocked_by`, "--paginate", "--jq", "[.[].number]"]) ?? []) : had;
  for (const w of want) if (!cur.has(w)) { log("block", src, num, "by", w); if (apply) gh(["api", "-X", "POST", `repos/${R}/issues/${num}/dependencies/blocked_by`, "-F", `issue_id=${issueId(w)}`]); }
  for (const c of cur) if (!want.has(c)) { log("unblock", src, num, "from", c); if (apply) gh(["api", "-X", "DELETE", `repos/${R}/issues/${num}/dependencies/blocked_by/${issueId(c)}`]); }
}
console.log("done");
