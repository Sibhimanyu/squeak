// The Owner's Mac seals `status.needsYou` into each Duck document (01.9a). The web does not read it yet (01.9b): its
// Duck reader and the Mac's `readThread` must still accept the document and ignore the field.
import { describe, expect, it } from "vitest";

import { readThread } from "../../src/flotilla/types.js";
import { readDuck } from "../src/pond/duck-format.js";

const doc = {
  id: "t1",
  title: "Fix login",
  starter: "m1",
  starterName: "Sibhi",
  nest: "mac",
  agent: "claude",
  model: "m",
  state: "waiting",
  private: false,
  mode: "shared",
  updatedAt: 5,
  waitingFor: "approval",
  status: { needsYou: { reason: "plan", since: "2026-12-01T00:00:00Z" } },
};

describe("a Duck document with a status", () => {
  it("is still read by the web, which ignores the status", () => {
    const duck = readDuck(doc);
    expect(duck).toMatchObject({ id: "t1", state: "waiting", waitingFor: "approval" });
    expect(duck).not.toHaveProperty("status");
  });
  it("is still read by a Member's Mac, which ignores the status", () => {
    expect(readThread(doc)).toMatchObject({ id: "t1", state: "waiting" });
    expect(readThread(doc)).not.toHaveProperty("status");
  });
});
