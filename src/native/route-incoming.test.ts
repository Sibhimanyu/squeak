import { describe, expect, it } from "vitest";
import { routeIncoming } from "./route-incoming.js";

const sibhi = { id: "u-sibhi", name: "Sibhi" };
const asha = { id: "u-asha", name: "Asha" };
const ravi = { id: "u-ravi", name: "Ravi" };

describe("routeIncoming", () => {
  it("starts a turn when the Duck is idle, whoever sends", () => {
    expect(routeIncoming({ from: asha }, null)).toBe("start");
    expect(routeIncoming({}, null)).toBe("start");
  });

  it("queues a message from someone other than the starter", () => {
    expect(routeIncoming({ from: asha }, { startedBy: sibhi })).toBe("queue");
    expect(routeIncoming({ from: asha }, { startedBy: ravi })).toBe("queue");
  });

  it("steers when the sender started the turn", () => {
    expect(routeIncoming({ from: sibhi }, { startedBy: sibhi })).toBe("steer");
    expect(routeIncoming({ from: asha }, { startedBy: { id: "u-asha", name: "Asha K" } })).toBe("steer");
  });

  it("treats no author as the Owner on both sides", () => {
    expect(routeIncoming({}, {})).toBe("steer");
    expect(routeIncoming({}, { startedBy: asha })).toBe("queue");
    expect(routeIncoming({ from: asha }, {})).toBe("queue");
  });

  it("stops on a Stop from the starter or the Owner", () => {
    expect(routeIncoming({ from: sibhi, stop: true }, { startedBy: sibhi })).toBe("stop");
    expect(routeIncoming({ stop: true }, { startedBy: asha })).toBe("stop");
    expect(routeIncoming({ stop: true }, {})).toBe("stop");
  });

  it("drops a Stop from anyone else", () => {
    expect(routeIncoming({ from: ravi, stop: true }, { startedBy: asha })).toBe("drop");
    expect(routeIncoming({ from: asha, stop: true }, {})).toBe("drop");
  });

  it("drops a Stop to an idle Duck", () => {
    expect(routeIncoming({ stop: true }, null)).toBe("drop");
    expect(routeIncoming({ from: asha, stop: true }, null)).toBe("drop");
  });

  it("drops an empty message", () => {
    expect(routeIncoming({ empty: true }, { startedBy: sibhi })).toBe("drop");
    expect(routeIncoming({ from: asha, empty: true }, null)).toBe("drop");
  });
});
