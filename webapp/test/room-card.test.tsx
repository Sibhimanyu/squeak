// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "preact";
import { act } from "preact/test-utils";
import { RoomCardView } from "../src/views/room-card.js";
import { type Booted, bootApp, makePond, newWorld, poll, until } from "./harness.js";
import { TOKEN } from "./helpers.js";

// 17.6: the web draws the Room card the Mac draws, only when the post carries `card` (daemon flag `roomCards`).
const CARD = {
  headline: "Sign-in page ready",
  status: "Ready to try",
  points: ["Email and Google both work", "Wrong password says so"],
  forYou: "Try it on your phone",
  details: "Full write-up of the sign-in change.",
};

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

async function openRoom(fill: (mac: ReturnType<typeof makePond>["mac"]) => void) {
  const setup = makePond(world.state, { pondId: "p-green", name: "greenroom", role: "member" });
  world.state.overviews[TOKEN] = { ponds: [setup.summary], invitations: [] };
  fill(setup.mac);
  app = bootApp(world, { hash: "#/ponds/p-green/room" });
  await until(() => world.state.ponds["p-green"]!.requests.length > 0, "the device request");
  setup.mac.approveRequests();
  await poll();
  await until(() => !app!.root.querySelector('[data-state="connecting"]'), "access");
}
const duckPost = (mac: { put: (k: string, id: string, v: unknown) => void }, id: string, seq: number, extra = {}) =>
  mac.put("room", id, {
    v: 1,
    seq,
    id,
    author: { kind: "agent", name: "room-tabs" },
    kind: "done",
    level: "room",
    text: "plain text of the post",
    at: Date.now() - 500_000 + seq * 1000,
    ...extra,
  });

describe("a Room post with a card", () => {
  it("draws headline, chip, points and For you, and Details opens the write-up inline", async () => {
    await openRoom((mac) => duckPost(mac, "c1", 1, { card: CARD, detail: "the post body" }));
    const q = (s: string) => app!.root.querySelector<HTMLElement>(s);
    expect(q('[data-post="c1"] .rc-headline')?.textContent).toBe("Sign-in page ready");
    expect(q(".rc-chip")?.textContent).toBe("Ready to try");
    expect([...app!.root.querySelectorAll(".room-card li")].map((e) => e.textContent)).toEqual(CARD.points);
    expect(q(".rc-foryou")?.textContent).toBe("For you: Try it on your phone");
    expect(q(".rc-more")).toBeNull();
    const details = q(".rc-details")!;
    await act(() => details.click());
    expect(q(".rc-more")?.textContent).toBe(CARD.details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    await act(() => details.click());
    expect(q(".rc-more")).toBeNull();
  });

  it("a post without a card is today's text line, unchanged", async () => {
    await openRoom((mac) => duckPost(mac, "p1", 1));
    expect(app!.root.querySelector('[data-post="p1"]')?.className).toBe("state-line");
    expect(app!.root.querySelector(".room-card")).toBeNull();
    expect(app!.root.querySelector('[data-post="p1"]')?.textContent).toContain("plain text of the post");
  });

  it("an invalid card (unknown status) is dropped by the shared reader: the post draws as text", async () => {
    await openRoom((mac) => duckPost(mac, "p2", 1, { card: { ...CARD, status: "Someday" } }));
    expect(app!.root.querySelector('[data-post="p2"]')?.className).toBe("state-line");
  });
});

describe("the card component", () => {
  const draw = (card: Parameters<typeof RoomCardView>[0]["card"], detail: string | null = null) => {
    const root = document.createElement("div");
    render(<RoomCardView card={card} detail={detail} />, root);
    return root;
  };

  it("an unknown status draws a neutral chip and does not crash", () => {
    const root = draw({ ...CARD, status: "Someday" });
    expect(root.querySelector(".rc-chip")?.className).toBe("rc-chip neutral");
    expect(root.querySelector(".rc-chip")?.textContent).toBe("Someday");
  });

  it("Blocked and Needs you are amber, never red", () => {
    for (const status of ["Blocked", "Needs you"]) {
      expect(draw({ ...CARD, status }).querySelector(".rc-chip")?.className).toBe("rc-chip warn");
    }
  });

  it("Details falls back to the post's body, and is absent with neither", async () => {
    const bare = { headline: CARD.headline, status: CARD.status, points: CARD.points };
    const root = draw(bare, "the post body");
    document.body.append(root);
    await act(() => root.querySelector<HTMLElement>(".rc-details")!.click());
    expect(root.querySelector(".rc-more")?.textContent).toBe("the post body");
    root.remove();
    expect(draw(bare).querySelector(".rc-details")).toBeNull();
  });
});
