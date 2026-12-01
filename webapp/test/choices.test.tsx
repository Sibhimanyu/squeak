// @vitest-environment jsdom
// 13.8b: the web draws a `choices` ask as buttons in the order the Pond sent them (the recommended one the single primary), a
// `whenever` ask quieter and uncounted, and keeps the order the Owner's Mac computed (`needsYouOrder`) instead of ranking itself.
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openAt } from "../../src/flotilla/crypto.js";
import { orderNeedsYou, type NeedsYouItem } from "../src/pond/derive.js";
import { readDuck, readDuckEvent } from "../src/pond/duck-format.js";
import { readMemberDoc } from "../src/pond/people-format.js";
import { type Booted, bootApp, makePond, newWorld, poll, until, type PondSetup } from "./harness.js";
import { TOKEN } from "./helpers.js";
import type { OwnerMac } from "./owner-mac.js";

let app: Booted | null = null;
let world: ReturnType<typeof newWorld>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  world = newWorld();
});
afterEach(() => {
  app?.unmount();
  app = null;
  vi.useRealTimers();
});
const q = <T extends Element = HTMLElement>(sel: string): T | null => app!.root.querySelector<T>(sel);
const qa = (sel: string): HTMLElement[] => [...app!.root.querySelectorAll<HTMLElement>(sel)];
const texts = (sel: string): (string | undefined)[] => qa(sel).map((e) => e.textContent?.trim());

const NOW = Date.now();
const duck = (mac: OwnerMac, id: string, over: Record<string, unknown> = {}) =>
  mac.put("threads", id, {
    id,
    title: id,
    starter: mac.ownerId,
    starterName: "Sibhi",
    nest: "mac",
    agent: "claude",
    model: "default",
    state: "waiting",
    waitingFor: "question",
    private: false,
    mode: "shared",
    updatedAt: NOW - 400_000,
    ...over,
  });
const ask = (mac: OwnerMac, id: string, at: number, extra: Record<string, unknown>) =>
  mac.put("tevents", `${id}-1`, {
    events: [{ seq: 1, at, type: "question", requestId: `r-${id}`, text: `Question of ${id}?`, options: [], ...extra }],
  });
const ownerOrder = (mac: OwnerMac, order: string[]) =>
  mac.put("members", mac.ownerId, {
    id: mac.ownerId,
    name: "Sibhi",
    publicKey: mac.ownerKey,
    role: "owner",
    addedAt: 1,
    needsYouOrder: order,
  });

async function open(hash: string, fill: (s: PondSetup) => void) {
  const setup = makePond(world.state, { pondId: "p-green", name: "greenroom", role: "owner" });
  world.state.overviews[TOKEN] = { ponds: [setup.summary], invitations: [] };
  fill(setup);
  app = bootApp(world, { hash });
  await until(() => world.state.ponds["p-green"]!.requests.length > 0, "the device request");
  setup.mac.approveRequests();
  await poll();
  await until(() => !q('[data-state="connecting"]'), "access");
  return setup;
}

describe("the new fields are read from the signed documents", () => {
  it("a question event carries format, urgency and recommended; an unknown value is dropped", () => {
    const ev = readDuckEvent({
      seq: 1,
      at: 1,
      type: "question",
      requestId: "r",
      text: "t",
      options: ["a", "b"],
      format: "choices",
      urgency: "whenever",
      recommended: 1,
    });
    expect(ev).toMatchObject({ format: "choices", urgency: "whenever", recommended: 1 });
    const bad = readDuckEvent({
      seq: 1,
      at: 1,
      type: "question",
      requestId: "r",
      text: "t",
      options: ["a"],
      format: "x",
      recommended: 9,
    });
    expect(bad).not.toHaveProperty("format");
    expect(bad).not.toHaveProperty("recommended");
  });

  it("the thread status carries urgency, and only the Owner's member document carries the order", () => {
    const raw = {
      id: "d",
      title: "d",
      starter: "s",
      starterName: "S",
      agent: "claude",
      state: "waiting",
      private: false,
      updatedAt: 1,
    };
    expect(readDuck({ ...raw, status: { needsYou: { reason: "question", urgency: "whenever" } } })!.urgency).toBe(
      "whenever",
    );
    expect(readDuck({ ...raw, status: { needsYou: { reason: "question" } } })!.urgency).toBeUndefined();
    const member = { id: "m", name: "M", publicKey: "k", needsYouOrder: ["a", "access:k1", "a"] };
    expect(readMemberDoc({ ...member, role: "owner" })!.needsYouOrder).toEqual(["a", "access:k1"]);
    expect(readMemberDoc({ ...member, role: "member" })!.needsYouOrder).toBeUndefined();
  });
});

describe("Needs you keeps the daemon's order", () => {
  const item = (key: string, at: number, urgency: "now" | "whenever", pondId = "p"): NeedsYouItem => ({
    id: `${pondId}:${key}`,
    pondId,
    pondName: pondId,
    duckId: key,
    duckName: key,
    requestId: key,
    title: key,
    at,
    reason: "question",
    urgency,
    orderKey: key,
  });
  const keys = (list: NeedsYouItem[]) => list.map((i) => i.orderKey);

  it("follows needsYouOrder, not `at`; a whenever sits below a now however new it is", () => {
    const items = [item("old-now", 1, "now"), item("new-whenever", 99, "whenever"), item("mid-now", 50, "now")];
    expect(keys(orderNeedsYou(items, () => ["mid-now", "old-now", "new-whenever"]))).toEqual([
      "mid-now",
      "old-now",
      "new-whenever",
    ]);
    // The daemon's order wins even where it is not newest first.
    expect(keys(orderNeedsYou(items, () => ["old-now", "mid-now", "new-whenever"]))).toEqual([
      "old-now",
      "mid-now",
      "new-whenever",
    ]);
  });

  it("unlisted items follow the listed ones by `at`; with no order a whenever still sits below a now", () => {
    const items = [item("a", 1, "now"), item("b", 5, "now"), item("c", 9, "now")];
    expect(keys(orderNeedsYou(items, () => ["a"]))).toEqual(["a", "c", "b"]);
    const mixed = [item("w", 99, "whenever"), item("n", 1, "now")];
    expect(keys(orderNeedsYou(mixed, () => []))).toEqual(["n", "w"]);
  });

  it("across Ponds a whenever never leads a now, and each Pond keeps its own order", () => {
    const items = [
      item("a", 1, "now", "p1"),
      item("b", 2, "now", "p1"),
      item("w", 99, "whenever", "p2"),
      item("n", 3, "now", "p2"),
    ];
    const out = orderNeedsYou(items, (id) => (id === "p1" ? ["a", "b"] : []));
    expect(out.filter((i) => i.pondId === "p1").map((i) => i.orderKey)).toEqual(["a", "b"]);
    expect(out[out.length - 1]!.orderKey).toBe("w");
  });
});

describe("the screens", () => {
  it("a choices ask on the Duck is N buttons in sent order, the recommended one primary, and a tap sends its exact label", async () => {
    const setup = await open("#/ponds/p-green/ducks/d1", (s) => {
      duck(s.mac, "d1");
      ask(s.mac, "d1", NOW - 1000, {
        options: ["At the top", "Under the field", "In a toast"],
        format: "choices",
        recommended: 1,
      });
    });
    expect(texts('[data-block="question"] .option span:last-child')).toEqual([
      "At the top",
      "Under the field",
      "In a toast",
    ]);
    expect(qa(".option").map((b) => b.hasAttribute("data-recommended"))).toEqual([false, true, false]);
    expect(qa(".option.recommended")).toHaveLength(1);
    act(() => qa(".option")[2]!.click());
    await until(() => setup.mac.pond.writes.length === 1, "the answer");
    const write = setup.mac.pond.writes[0]!;
    const cmd = openAt<Record<string, unknown>>(setup.mac.keys.get(1)!, write.path, write.doc.box.slice(2));
    expect(cmd).toMatchObject({ kind: "answer", requestId: "r-d1", answer: "In a toast" });
  });

  it("a yes/no ask is two buttons and a text ask is the plain reply box", async () => {
    await open("#/ponds/p-green/ducks/d1", (s) => {
      duck(s.mac, "d1");
      ask(s.mac, "d1", NOW - 1000, { options: ["Yes", "No"], format: "yesno", recommended: 0 });
    });
    expect(texts(".option span:last-child")).toEqual(["Yes", "No"]);
    app!.unmount();
    app = null;
    world = newWorld();
    await open("#/ponds/p-green/ducks/d1", (s) => {
      duck(s.mac, "d1");
      ask(s.mac, "d1", NOW - 1000, { options: [], format: "text" });
    });
    expect(qa(".option")).toHaveLength(0);
    expect(q('[data-block="question"] textarea')).not.toBeNull();
  });

  it("the Pond pin draws the first ask's buttons, a whenever ask is a quiet tagged card and is not counted", async () => {
    await open("#/ponds/p-green/room", (s) => {
      duck(s.mac, "d-now", { title: "Upma" });
      duck(s.mac, "d-when", { title: "Pixel" });
      // The whenever ask is the newer one: `at` alone would put it first.
      ask(s.mac, "d-now", NOW - 200_000, { options: ["A", "B", "C"], format: "choices", recommended: 2 });
      ask(s.mac, "d-when", NOW - 1000, { options: ["Yes", "No"], format: "yesno", urgency: "whenever" });
      ownerOrder(s.mac, ["d-now", "d-when"]);
    });
    await until(() => q('[data-block="pin"]'), "the pin");
    const pin = q('[data-block="pin"]')!;
    expect(pin.querySelector("strong")?.textContent).toBe("Question of d-now?");
    expect([...pin.querySelectorAll(".choices button")].map((b) => b.textContent)).toEqual(["A", "B", "C"]);
    expect([...pin.querySelectorAll(".choices button")].map((b) => b.className)).toEqual([
      "outline",
      "outline",
      "primary",
    ]);
    expect(pin.textContent).not.toContain("more waiting");
    const quiet = q('[data-block="pin-quiet"]')!;
    expect(quiet.textContent).toContain("Whenever");
    expect(quiet.querySelector('[aria-label="Needs you"] svg, .warn')).toBeNull();
    expect([...quiet.querySelectorAll(".choices button")].map((b) => b.textContent)).toEqual(["Yes", "No"]);
  });

  it("the Pond list keeps the daemon order, tags a whenever and counts only the now asks", async () => {
    await open("#/ponds", (s) => {
      duck(s.mac, "d-now", { title: "Upma" });
      duck(s.mac, "d-when", { title: "Pixel" });
      ask(s.mac, "d-now", NOW - 200_000, { options: ["A", "B"], format: "choices" });
      ask(s.mac, "d-when", NOW - 1000, { options: ["Yes", "No"], format: "yesno", urgency: "whenever" });
      ownerOrder(s.mac, ["d-now", "d-when"]);
    });
    await until(() => qa('[data-block="needs-you"] .item').length === 2, "Needs you");
    expect(texts('[data-block="needs-you"] .item strong')).toEqual([
      "Question of d-now?",
      "Question of d-when?Whenever",
    ]);
    expect(app!.text('[data-block="needs-you"] h2 .count')).toBe("1");
    expect(qa('[data-block="needs-you"] .item')[1]!.querySelector(".warning, svg")).toBeNull();
    expect(qa('[data-block="ponds"] .waiting')).toHaveLength(1);
  });

  it("a typed ask (a waiting Duck with urgency, no question) shows urgency only: a link, no buttons", async () => {
    await open("#/ponds", (s) => {
      duck(s.mac, "d-typed", { title: "Upma", status: { needsYou: { reason: "question", urgency: "whenever" } } });
    });
    await until(() => qa('[data-block="needs-you"] .item').length === 1, "Needs you");
    expect(qa('[data-block="needs-you"] button')).toHaveLength(0);
    expect(app!.text('[data-block="needs-you"] .tag')).toBe("Whenever");
    expect(app!.text('[data-block="needs-you"] h2 .count')).toBe("0");
  });
});
