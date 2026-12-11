// @vitest-environment jsdom
// What a person sees on Home and on a Pond, through the views and a fake relay: a Question for them can be answered from
// Home, and the Board appears only when two Ducks' claims meet.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "preact/test-utils";
import { render } from "preact";
import type { Api } from "../src/api";
import { PondsList } from "../src/views/ponds";
import { PondPage } from "../src/views/pond";
import type { BoardDuck, PondState } from "../src/types";

const priya = { userId: "u-p", name: "Priya Nair" };
const sibhi = { userId: "u-s", name: "Sibhi Raj" };
const me = { ...priya, email: "p@x.com" };
const pond = { id: "pd1", name: "payments", remote: "github.com/acme/payments", role: "owner" as const, createdAt: 1 };
const ember = { id: "d1", name: "Ember", harness: "claude-code", owner: sibhi };
const pip = { id: "d2", name: "Pip", harness: "codex", owner: priya };
const duck = (d: typeof ember, claim: string[]): BoardDuck => ({
  ...d,
  presence: "active",
  lastSeen: 1,
  claim,
  changed: [],
  state: "idle",
  status: "away",
});
const stateOf = (claims: [string[], string[]], asked = true): PondState => ({
  pond,
  members: [
    { ...sibhi, email: "s@x.com", role: "owner" },
    { ...priya, email: "p@x.com", role: "member" },
  ],
  ducks: [duck(ember, claims[0]), duck(pip, claims[1])],
  counts: { ducks: 2, working: 0, waiting: 0, needs_you: 0, away: 2 },
  tasks: [],
  questions: asked ? [{ n: 1, to: priya, from: ember, text: "Refunds in EUR or USD?", answered: false }] : [],
  seq: 5,
});

const fakeApi = (state: PondState, post = vi.fn(async () => ({ status: "ok" as const, value: {} }))): Api =>
  ({
    ponds: async () => ({ status: "ok", value: [pond] }),
    state: async () => ({ status: "ok", value: state }),
    events: async () => ({ status: "ok", value: { events: [], seq: 5 } }),
    pond: async () => ({ status: "ok", value: { pond, members: state.members, invites: [] } }),
    post,
  }) as unknown as Api;

let host: HTMLElement | null = null;
afterEach(() => {
  if (host) render(null, host);
  host?.remove();
  host = null;
});
const mount = async (ui: preact.VNode) => {
  host = document.createElement("div");
  document.body.append(host);
  await act(() => render(ui, host!));
  await act(() => new Promise((r) => setTimeout(r, 20)));
  return host;
};

describe("Home", () => {
  it("shows a Question for you with its Pond and lets you answer it right there", async () => {
    const post = vi.fn(async () => ({ status: "ok" as const, value: {} }));
    const el = await mount(<PondsList api={fakeApi(stateOf([["a/**"], ["b/**"]]), post)} me={me} onEnded={() => {}} />);
    expect(el.querySelector(".needs")?.textContent).toContain("Refunds in EUR or USD?");
    expect(el.querySelector(".needs")?.textContent).toContain("payments");
    const input = el.querySelector<HTMLInputElement>(".needs input")!;
    await act(() => {
      input.value = "USD";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(() => {
      el.querySelector<HTMLFormElement>(".needs form")!.dispatchEvent(
        new Event("submit", { cancelable: true, bubbles: true }),
      );
    });
    expect(post).toHaveBeenCalledWith("pd1", { kind: "answer", question: 1, text: "USD" });
  });

  it("shows nothing for Needs you when nothing waits", async () => {
    const el = await mount(
      <PondsList api={fakeApi(stateOf([["a/**"], ["b/**"]], false))} me={me} onEnded={() => {}} />,
    );
    expect(el.querySelector(".needs")).toBeNull();
    expect(el.textContent).toContain("payments");
  });
});

describe("a Pond mirrored to Cliq", () => {
  const page = (state: PondState) =>
    mount(<PondPage api={fakeApi(state)} me={me} id="pd1" tab="board" onEnded={() => {}} />);
  it("says which channel the Room is mirrored to, and nothing when it is not", async () => {
    const base = stateOf([["a/**"], ["b/**"]]);
    expect((await page(base)).textContent).not.toContain("Cliq");
    const live = await page({ ...base, cliq: { channel: "squeak-payments", state: "live" } });
    expect(live.querySelector(".cliq-note")?.textContent).toBe("Mirrored to Cliq #squeak-payments");
  });
  it("says so when the mirror is paused", async () => {
    const el = await page({ ...stateOf([["a/**"], ["b/**"]]), cliq: { channel: "c1", state: "paused", reason: "x" } });
    expect(el.querySelector(".cliq-note")?.textContent).toBe("Cliq mirror to #c1 is paused");
  });
});

describe("a Pond's Board", () => {
  const page = (state: PondState) =>
    mount(<PondPage api={fakeApi(state)} me={me} id="pd1" tab="board" onEnded={() => {}} />);
  it("is not on the page when no two Ducks claim the same ground", async () => {
    const el = await page(stateOf([["src/refunds/**"], ["src/invoices/**"]]));
    expect(el.querySelector('[aria-label="Board"]')).toBeNull();
    expect(el.textContent).toContain("src/refunds/**");
  });
  it("appears with both claims when two Ducks' paths meet", async () => {
    const el = await page(stateOf([["src/refunds/**"], ["src/refunds/shared/**"]]));
    const board = el.querySelector('[aria-label="Board"]')!;
    expect(board.textContent).toContain("Ember");
    expect(board.textContent).toContain("Pip");
    expect(board.textContent).toContain("src/refunds/shared/**");
  });
});

describe("People", () => {
  it("says where a person is watching, and says nothing for someone who is not", async () => {
    const state = stateOf([["a/**"], ["b/**"]]);
    state.members[1] = { ...state.members[1]!, watching: [{ name: "Priya's Mac" }] };
    const el = await mount(<PondPage api={fakeApi(state)} me={me} id="pd1" tab="board" onEnded={() => {}} />);
    const rows = [...el.querySelectorAll(".person")];
    expect(rows.find((r) => r.textContent?.includes("Priya"))?.textContent).toContain("Watching on Priya's Mac");
    expect(rows.find((r) => r.textContent?.includes("Sibhi"))?.textContent).not.toContain("Watching");
  });
});

describe("a Duck's card", () => {
  it("carries the Duck's coloured duck, whoever owns it", async () => {
    const el = await mount(
      <PondPage api={fakeApi(stateOf([["a/**"], ["b/**"]]))} me={me} id="pd1" tab="board" onEnded={() => {}} />,
    );
    const cards = [...el.querySelectorAll(".duckcard")];
    expect(cards.length).toBe(2);
    for (const card of cards) {
      const glyph = card.querySelector<HTMLElement>("svg.duckglyph path");
      expect(glyph, card.textContent ?? "").not.toBeNull();
    }
  });
});

describe("what a Duck is doing now", () => {
  it("shows its status, what it is on, for how long, and its latest update", async () => {
    const state = stateOf([["a/**"], ["b/**"]]);
    const now = Date.now();
    state.ducks[1] = {
      ...state.ducks[1]!,
      status: "working",
      doing: "Add the refund route",
      since: now - 25 * 60 * 1000,
      update: { text: "Route compiles", at: now - 2 * 60 * 1000 },
    };
    state.counts = { ducks: 2, working: 1, waiting: 0, needs_you: 0, away: 1 };
    const el = await mount(<PondPage api={fakeApi(state)} me={me} id="pd1" tab="board" onEnded={() => {}} />);
    expect(el.querySelector(".phero")?.textContent).toContain("2 Ducks · 1 working · 1 away");
    const card = [...el.querySelectorAll(".duckcard")].find((c) => c.textContent?.includes("Pip"))!;
    expect(card.textContent).toContain("Working");
    expect(card.textContent).toContain("Add the refund route");
    expect(card.textContent).toContain("On this for 25 min");
    expect(card.textContent).toContain("Route compiles");
    const other = [...el.querySelectorAll(".duckcard")].find((c) => c.textContent?.includes("Ember"))!;
    expect(other.textContent).toContain("No goal set");
  });
});

describe("Start an agent", () => {
  it("is on your own card only, and Copy puts the exact prompt on the clipboard", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const el = await mount(
      <PondPage api={fakeApi(stateOf([["a/**"], ["b/**"]]))} me={me} id="pd1" tab="board" onEnded={() => {}} />,
    );
    const cards = [...el.querySelectorAll(".person")];
    const starters = el.querySelectorAll(".starter");
    expect(starters.length).toBe(1);
    expect(cards.find((c) => c.textContent?.includes("Priya"))?.querySelector(".starter")).not.toBeNull();
    const want =
      "Use Squeak to work on acme/payments with my team. Run `npx -y squeak-cli@latest join github.com/acme/payments` and follow what it prints.";
    expect(starters[0]!.textContent).toContain(want);
    await act(() => {
      starters[0]!.querySelector("button")!.click();
    });
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(writeText).toHaveBeenCalledWith(want);
    expect(starters[0]!.querySelector("button")!.textContent).toBe("Copied");
  });
});

describe("a Member's repository access", () => {
  it("shows their GitHub login, and 'No repo access yet' until access is known", async () => {
    const state = stateOf([["a/**"], ["b/**"]]);
    state.members[1] = { ...priya, email: "p@x.com", role: "member", github: "priya-gh", repoAccess: "none" };
    state.members[0] = { ...sibhi, email: "s@x.com", role: "owner", github: "sibhi-gh", repoAccess: "ok" };
    const el = await mount(<PondPage api={fakeApi(state)} me={me} id="pd1" tab="board" onEnded={() => {}} />);
    const cards = [...el.querySelectorAll(".person")];
    const text = (name: string) => cards.find((c) => c.textContent?.includes(name))?.textContent ?? "";
    expect(text("Priya")).toContain("@priya-gh");
    expect(text("Priya")).toContain("No repo access yet");
    expect(text("Sibhi")).toContain("@sibhi-gh");
    expect(text("Sibhi")).not.toContain("No repo access yet");
  });
});
