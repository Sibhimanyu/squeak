import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { words } from "./decider.js";
import { tokens } from "./room-tasks.js";
import { STOP_WORDS } from "./words.js";

// Frozen copies of the two implementations as they were on master before 07.7: the oracle.
const OLD_STOP = new Set(
  "the and for with that this from into have has not but are was were you your can could would should please just then them they there their what when where which will its our out all any new use using about also more some like need want make let get got one two".split(
    " ",
  ),
);

function oldWords(text: string): string[] {
  const spaced = text.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  const out: string[] = [];
  for (const raw of spaced.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    let w = raw;
    if (w.length > 4 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
    if (w.length >= 3 && !OLD_STOP.has(w)) out.push(w);
  }
  return out;
}

function oldTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) ?? []) {
    let w = raw.replace(/'s$/, "");
    if (w.length > 4 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
    if (w.length >= 3 && !OLD_STOP.has(w)) out.add(w);
  }
  return out;
}

const SAMPLES = [
  "",
  "   ",
  "the and for with that this from into",
  "Fix the login bug, please!",
  "fixLoginBug in src/native/roomTasks.ts",
  "HTTPServer parseURLString XMLHttpRequest",
  "Don't break Sam's well-known pre-existing tests",
  "users' accounts and the user's accounts",
  "classes class glass address process access buses",
  "Ünïcödé café naïve résumé 日本語 テスト emoji 🙂 text",
  "version 2.0.1 build 4096 port 8479 v1-beta",
  "UPPER CASE TEXT ONLY WITH CAPS",
  "mixedCASE camelCaseWords snake_case_words kebab-case-words",
  "a b c d e f g",
  "--dash-- 'quote' -'-",
  "it's 's 'ss' ss's",
  "path/to/some/File.test.ts and ../relative/Thing.swift",
  "need want make let get got one two use using about also more some like",
  "Add retry to the uploader; remove dead code. Update docs!",
  "tabs\tand\nnewlines\r\nand   spaces",
  "numbers 123 4567 89012 and 1s 22s 333s 4444s 55555s",
  "emails like me@example.com and urls https://a.b/c?d=e#f",
  "Refactor RoomTasks to share tokens with Decider words",
  "ending s: tests, files, tools, status, news, lens, bus",
  "trailing apostrophes: dogs' cats' it's that's",
  "Mixed 'single' and \"double\" quotes (parens) [brackets] {braces}",
  "ALLCAPS123abc 123ABC abcDEF456 aB1cD",
  "hyphen-ated-words-with-many-parts and under_scored",
  "The quick brown fox jumps over the lazy dog".repeat(3),
  "word ".repeat(5000),
  "LongCamelCaseIdentifierName ".repeat(2000),
];

describe("words.ts: one list, one tokenizer, identical output for both callers", () => {
  it("has the same stop words the two old lists had", () => {
    expect([...STOP_WORDS].sort()).toEqual([...OLD_STOP].sort());
  });

  it("has at least 30 varied samples", () => {
    expect(SAMPLES.length).toBeGreaterThanOrEqual(30);
  });

  for (const [i, text] of SAMPLES.entries()) {
    it(`sample ${i} gives identical words and tokens`, () => {
      expect(words(text)).toEqual(oldWords(text));
      const got = tokens(text);
      const want = oldTokens(text);
      expect([...got]).toEqual([...want]);
    });
  }

  it("both consumers import the one STOP_WORDS and keep no list of their own", () => {
    for (const file of ["decider.ts", "room-task-text.ts"]) {
      const src = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      expect(src, file).toMatch(/from "\.\/words\.js"/);
      expect(src, file).not.toMatch(/new Set\(\s*"the and for/);
    }
    const own = readFileSync(new URL("./words.ts", import.meta.url), "utf8");
    expect(own.match(/export const STOP_WORDS/g)).toHaveLength(1);
  });
});
