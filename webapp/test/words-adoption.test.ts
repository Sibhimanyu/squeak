import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as format from "../src/format.js";
import { deviceLine } from "../src/views/Settings.js";
import { inviteLine, lastSeen } from "../src/views/People.js";
import { agoLong } from "../../src/shared/words.js";

// 05.2: "x ago" is worded by src/shared/words.ts alone; the web no longer carries its own ladder.
const NOW = Date.UTC(2026, 11, 1, 12, 0);
const before = (seconds: number): number => NOW - seconds * 1000;

describe("relative time on the web is Words", () => {
  it("format.ts has no ago ladder of its own", () => {
    expect("ago" in format).toBe(false);
    expect(readFileSync(new URL("../src/format.ts", import.meta.url), "utf8")).not.toMatch(/days ago|" ago"/);
  });

  it("People and Settings lines read the Mac's wording", () => {
    const invite = { state: "pending", createdAt: before(2 * 3600 + 5 * 60), settledAt: 0 } as Parameters<
      typeof inviteLine
    >[1];
    expect(inviteLine(NOW, invite)).toBe(`Invited · ${agoLong(2 * 3600 + 5 * 60)}`);
    expect(inviteLine(NOW, invite)).toBe("Invited · 2 h 5 min ago");
    expect(inviteLine(NOW, { ...invite, state: "declined", settledAt: before(3 * 86_400) })).toBe("Declined · 3 d ago");
    expect(lastSeen(NOW, { lastSeenAt: before(90_000) } as Parameters<typeof lastSeen>[1])).toBe("last seen 1 d ago");
    const device = { thisDevice: false, kind: "mac", lastSeenAt: before(30) } as unknown as Parameters<
      typeof deviceLine
    >[1];
    expect(deviceLine(NOW, device)).toMatch(/last seen just now$/);
  });
});
