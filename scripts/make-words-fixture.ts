/**
 * Regenerate the Words fixture (macos/Tests/SqueakMacCoreTests/Fixtures/words/words.json): every Words function over
 * edge-case inputs, answered by src/shared/words.ts. The Swift test (WordsTests) feeds the same inputs to Words.swift and
 * must get the same bytes. Never edit the file by hand:
 *
 *   npx tsx scripts/make-words-fixture.ts           write it
 *   npx tsx scripts/make-words-fixture.ts --check   exit 1 if the checked-in file is stale (words.test.ts runs this)
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  ago,
  agoLong,
  count,
  duckStatusLine,
  noun,
  pads,
  shortAge,
  span,
  type DuckStatusInput,
} from "../src/shared/words.js";

export const WORDS_FIXTURE = path.resolve("macos/Tests/SqueakMacCoreTests/Fixtures/words/words.json");

// Edges: the thresholds (44/45 s, 59/60 s, 1 h, 1 d, 2 d, 7 d, 8 weeks), a negative, and the minute carry in a span.
const SECONDS = [
  -30, 0, 10, 44, 45, 59, 60, 89, 90, 300, 3599, 3600, 3660, 7200, 7500, 86_340, 86_399, 86_400, 172_799, 172_800,
  259_200, 604_799, 604_800, 1_209_600, 4_838_399, 4_838_400, 9_000_000,
];
const COUNTS = [0, 1, 2, 5, 12];
const ACTIVITIES: DuckStatusInput["activity"][] = ["working", "needsYou", "error", "idle", "ready"];
const WORK: [string | null, [number, number] | null][] = [
  [null, null],
  ["  Fix login ", null],
  ["   ", null],
  [null, [3, 5]],
  ["Fix login", [1, 2]],
];

export function buildWordsFixture(): string {
  const cases: Record<string, unknown>[] = [];
  for (const n of COUNTS) {
    cases.push({ fn: "count", n, one: "file", many: null, out: count(n, "file") });
    cases.push({ fn: "count", n, one: "person", many: "people", out: count(n, "person", "people") });
    cases.push({ fn: "noun", n, one: "step", many: null, out: noun(n, "step") });
    cases.push({ fn: "pads", n, long: false, out: pads(n) });
    cases.push({ fn: "pads", n, long: true, out: pads(n, true) });
  }
  for (const seconds of SECONDS) {
    cases.push({ fn: "span", seconds, out: span(seconds) });
    cases.push({ fn: "ago", seconds, out: ago(seconds) });
    cases.push({ fn: "agoLong", seconds, out: agoLong(seconds) });
    cases.push({ fn: "shortAge", seconds, out: shortAge(seconds) });
  }
  for (const activity of ACTIVITIES) {
    for (const open of [true, false]) {
      for (const idleSeconds of [null, 5, 7200]) {
        for (const [task, progress] of WORK) {
          const input: DuckStatusInput = { activity, open, task, progress, idleSeconds };
          cases.push({ fn: "duckStatusLine", ...input, out: duckStatusLine(input) });
        }
      }
    }
  }
  return `${JSON.stringify(cases, null, 1)}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fresh = buildWordsFixture();
  if (process.argv.includes("--check")) {
    const have = fs.existsSync(WORDS_FIXTURE) ? fs.readFileSync(WORDS_FIXTURE, "utf8") : null;
    if (have !== fresh) {
      console.error("words fixture is stale\nRun: npx tsx scripts/make-words-fixture.ts");
      process.exit(1);
    }
    console.log("words fixture is current");
  } else {
    fs.mkdirSync(path.dirname(WORDS_FIXTURE), { recursive: true });
    fs.writeFileSync(WORDS_FIXTURE, fresh);
    console.log(`saved ${WORDS_FIXTURE}`);
  }
}
