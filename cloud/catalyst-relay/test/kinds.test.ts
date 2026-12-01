// The relay's kind sets, ids and email shapes come from the generated wire files (kinds.json, kind-tags.json, ids.js) via
// kinds.js and ids.js; every file that used its own copy now reads the one set.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const kinds = require(`${fn}kinds.js`);
const ids = require(`${fn}ids.js`);
const feed = require(`${fn}feed.js`);
const gate = require(`${fn}client-gate.js`);
const scoped = require(`${fn}scoped.js`);
const blobs = require(`${fn}blobs.js`);
const rules = require(`${fn}rules.js`);
const mail = require(`${fn}mail.js`);
const people = require(`${fn}people.js`);
const keys = require(`${fn}relay-keys.js`);

const sorted = (s: Iterable<string>) => [...s].sort();

describe("kinds.js", () => {
  it("the feed kinds and the Pond kinds are one derived set", () => {
    expect(sorted(kinds.FEED_KINDS)).toEqual(sorted(kinds.POND_KINDS));
    expect(feed.FEED_KINDS).toBe(kinds.FEED_KINDS);
    expect(gate.POND_KINDS).toBe(kinds.POND_KINDS);
    expect(kinds.FEED_KINDS.size).toBe(13);
  });
  it("the guest write scope is the derived write-scope set", () => {
    expect(sorted(scoped.GUEST_WRITE)).toEqual(sorted(kinds.WRITE_SCOPE_KINDS));
    expect(sorted(kinds.WRITE_SCOPE_KINDS)).toEqual(["holds", "joins", "rposts", "tcmds"]);
    // A member also writes its threads and their event batches; a joining device writes nothing.
    expect(sorted(scoped.MEMBER_WRITE)).toEqual(["holds", "joins", "rposts", "tcmds", "tevents", "threads"]);
    expect(scoped.JOIN_WRITE.size).toBe(0);
  });
  it("the other sets are the ones each file declared before", () => {
    expect(sorted(kinds.RELAY_OWNED_KINDS)).toEqual(["devreqs", "devresults"]);
    expect(sorted(kinds.NO_KEY_PUT_KINDS)).toEqual(["devreqs", "roomnote"]);
    expect(sorted(kinds.ROOM_KINDS)).toEqual(["room", "rposts"]);
    expect(sorted(blobs.REF_KINDS)).toEqual(["room", "rposts"]);
    expect(sorted(rules.KINDS)).toEqual(sorted(kinds.ALL_KINDS));
    expect(kinds.ALL_KINDS.size).toBe(28);
  });
  it("every tagged kind is a real kind", () => {
    for (const set of [kinds.FEED_KINDS, kinds.WRITE_SCOPE_KINDS, kinds.RELAY_OWNED_KINDS, kinds.ROOM_KINDS]) {
      for (const k of set) expect(kinds.ALL_KINDS.has(k)).toBe(true);
    }
  });
});

describe("Room post reactions need no new kind (19.1)", () => {
  it("reactions, edits and deletes travel as `rposts` acts, which every relay already takes", () => {
    expect(kinds.ALL_KINDS.has("rposts")).toBe(true);
    expect(kinds.WRITE_SCOPE_KINDS.has("rposts")).toBe(true);
    expect(kinds.ALL_KINDS.size).toBe(28);
  });
  it("a kind a relay does not know is refused, so a new kind would need the relay first", () => {
    expect(rules.parseDocPath("channels/" + "a".repeat(22) + "/rreacts/doc1")).toBeNull();
    expect(rules.parseDocPath("channels/" + "a".repeat(22) + "/rposts/doc1")).not.toBeNull();
  });
});

describe("one Pond id regex", () => {
  const cases: Array<[string, boolean]> = [
    ["a".repeat(21), false],
    ["a".repeat(22), true],
    ["a".repeat(64), true],
    ["a".repeat(65), false],
    ["a".repeat(21) + "!", false],
    ["a".repeat(21) + " ", false],
    ["a".repeat(21) + ".", false],
    ["A_-9".repeat(6), true],
  ];
  it.each(cases)("%s -> %s", (id, ok) => {
    expect(ids.POND_ID.test(id)).toBe(ok);
  });
  it("rules.js and scoped.js use it", () => {
    expect(rules.CHANNEL).toBe(ids.POND_ID);
    expect(scoped.POND).toBe(ids.POND_ID);
  });
});

describe("email shapes and normEmail", () => {
  const host = (n: number) => "h".repeat(n);
  const shape: Array<[string, boolean, boolean]> = [
    // address, EMAIL_SHAPE, EMAIL_SHAPE_PEOPLE
    ["pat@example.com", true, true],
    ["pat@example", true, true],
    ["pat@@example.com", false, false],
    ["pat example@x.com", false, false],
    ["@example.com", false, false],
    ["a".repeat(65) + "@x.com", false, false],
    ["a@" + host(190), true, true],
    ["a@" + host(191), true, false],
    ["a@" + host(255), true, false],
    ["a@" + host(256), false, false],
  ];
  it.each(shape)("%s shape %s, people %s", (e, loose, peopleShape) => {
    expect(ids.EMAIL_SHAPE.test(e)).toBe(loose);
    expect(people.EMAIL_SHAPE_PEOPLE.test(e)).toBe(peopleShape);
  });
  it("the strict deliverable check wants a dotted host", () => {
    expect(ids.EMAIL_STRICT.test("pat@example.com")).toBe(true);
    expect(ids.EMAIL_STRICT.test("pat@example")).toBe(false);
    expect(ids.EMAIL_STRICT.test("pat@-example.com")).toBe(false);
    expect(mail.EMAIL_STRICT).toBe(ids.EMAIL_STRICT);
    expect(mail.validEmail("pat@example.com")).toBe(true);
    expect(mail.validEmail("pat@example")).toBe(false);
    expect(mail.validEmail(null)).toBe(false);
  });
  it("normEmail trims, lower-cases and is null-safe", () => {
    expect(ids.normEmail("  Pat@Example.COM ")).toBe("pat@example.com");
    expect(ids.normEmail(null)).toBe("");
    expect(ids.normEmail(undefined)).toBe("");
    expect(mail.normEmail).toBe(ids.normEmail);
  });
});

describe("one invitation lifetime and the key names", () => {
  it("INVITE_TTL_MS is a week", () => {
    expect(people.INVITE_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });
  it("relay-keys.js names the partitions", () => {
    expect(feed.FEED_PK).toBe(keys.FEED_PK);
    expect(keys.kindPk("c", "room")).toBe("channels/c/room");
    expect(keys.revokedPk("p")).toBe("revoked/p");
  });
});
