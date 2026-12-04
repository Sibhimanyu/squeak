/* global process, console */
// Top self-time frames of a `node --cpu-prof` profile: node scripts/cpuprof-top.mjs file.cpuprofile [rows]
import fs from "node:fs";

const file = process.argv[2];
const rows = Number(process.argv[3] || 25);
const profile = JSON.parse(fs.readFileSync(file, "utf8"));
const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
const selfTime = new Map();
let total = 0;
profile.samples.forEach((id, i) => {
  selfTime.set(id, (selfTime.get(id) || 0) + profile.timeDeltas[i]);
  total += profile.timeDeltas[i];
});
const byFrame = new Map();
for (const [id, t] of selfTime) {
  const cf = nodes.get(id).callFrame;
  const key = `${cf.functionName || "(anonymous)"} ${cf.url.replace(/.*\/(src|node_modules)\//, "$1/")}:${cf.lineNumber + 1}`;
  byFrame.set(key, (byFrame.get(key) || 0) + t);
}
console.log(`total ${(total / 1000).toFixed(0)} ms`);
for (const [key, t] of [...byFrame].sort((a, b) => b[1] - a[1]).slice(0, rows)) {
  console.log(`${(t / 1000).toFixed(0).padStart(7)} ms  ${key}`);
}

// Where a frame's time comes from: node scripts/cpuprof-top.mjs file rows spawnSync  prints the busiest call stacks.
const wanted = process.argv[4];
if (wanted) {
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
  const stacks = new Map();
  for (const [id, t] of selfTime) {
    if (nodes.get(id).callFrame.functionName !== wanted) continue;
    const chain = [];
    for (let cur = id; cur; cur = parent.get(cur)) {
      const cf = nodes.get(cur).callFrame;
      if (cf.url.includes("/src/") || cf.url.includes("/addons/"))
        chain.push(`${cf.functionName || "(anon)"}@${cf.url.replace(/.*\/src\//, "")}:${cf.lineNumber + 1}`);
    }
    const key = chain.slice(0, 6).join(" < ");
    stacks.set(key, (stacks.get(key) || 0) + t);
  }
  console.log(`\nstacks for ${wanted}`);
  for (const [key, t] of [...stacks].sort((a, b) => b[1] - a[1]).slice(0, 10))
    console.log(`${(t / 1000).toFixed(0).padStart(7)} ms  ${key}`);
}
