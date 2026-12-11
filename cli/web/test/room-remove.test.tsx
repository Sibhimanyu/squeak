// @vitest-environment jsdom
// The full Room page, and the Owner removing a Member from a Pond, through the views and a fake relay.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "preact/test-utils";
import { render } from "preact";
import type { Api } from "../src/api";
import { PondPage } from "../src/views/pond";
import type { BoardDuck, PondState } from "../src/types";

const priya = { userId: "u-p", name: "Priya Nair" };
const sibhi = { userId: "u-s", name: "Sibhi Raj" };
const priyaMe = { ...priya, email: "p@x.com" };
const sibhiMe = { ...sibhi, email: "s@x.com" };
const pond = { id: "pd1", name: "payments", remote: "github.com/acme/payments", role: "owner" as const, createdAt: 1 };
const duck = (id: string, name: string, owner: typeof priya, goal?: string): BoardDuck => ({
  id,
  name,
  harness: "claude-code",
  owner,
  presence: "active",
  lastSeen: 1,
  claim: [],
  changed: [],
  state: "idle",
  status: "away",
  ...(goal ? { goal } : {}),
});
const stateOf = (role: "owner" | "member", asked: boolean): PondState => ({
  pond: { ...pond, role },
  members: [
    { ...sibhi, email: "s@x.com", role: "owner" },
    { ...priya, email: "p@x.com", role: "member" },
  ],
  ducks: [duck("d1", "Ember", sibhi, "Ship refunds"), duck("d2", "Pip", priya)],
  counts: { ducks: 2, working: 0, waiting: 0, needs_you: 0, away: 2 },
  tasks: [],
  questions: asked
    ? [{ n: 1, to: priya, from: duck("d1", "Ember", sibhi), text: "Refunds in EUR or USD?", answered: false }]
    : [],
  seq: 3,
});
const say = (seq: number, text: string) => ({ seq, at: seq * 1000, kind: "say", person: true, member: sibhi, text });

const fakeApi = (state: PondState, extra: Record<string, unknown> = {}): Api =>
  ({
    state: async () => ({ status: "ok", value: state }),
    events: async () => ({
      status: "ok",
      value: { events: [say(1, "first"), say(2, "second"), say(3, "third")], seq: 3 },
    }),
    pond: async () => ({ status: "ok", value: { pond: state.pond, members: state.members, invites: [] } }),
    post: async () => ({ status: "ok", value: {} }),
    ...extra,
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
const click = (el: Element | null) => act(() => (el as HTMLElement).click());

describe("the full Room", () => {
  it("opens from the Room panel's expand button", async () => {
    window.location.hash = "";
    const el = await mount(
      <PondPage api={fakeApi(stateOf("owner", false))} me={sibhiMe} id="pd1" tab="board" onEnded={() => {}} />,
    );
    const open = el.querySelector('[aria-label="Open the Room"]');
    expect(open).not.toBeNull();
    await click(open);
    expect(window.location.hash).toBe("#/ponds/pd1/room");
  });

  it("shows the conversation oldest to newest, the people with their goals, and a way back", async () => {
    const el = await mount(
      <PondPage api={fakeApi(stateOf("owner", false))} me={sibhiMe} id="pd1" tab="room" onEnded={() => {}} />,
    );
    expect([...el.querySelectorAll(".fr-feed .text")].map((n) => n.textContent)).toEqual(["first", "second", "third"]);
    expect(el.querySelector(".back")?.textContent).toContain("payments");
    expect(el.querySelector(".fr-people")?.textContent).toContain("Ship refunds");
    expect(el.querySelector(".fullroom textarea")).not.toBeNull();
  });

  it("pins the Question waiting on you at the top, with its answer box", async () => {
    const el = await mount(
      <PondPage api={fakeApi(stateOf("member", true))} me={priyaMe} id="pd1" tab="room" onEnded={() => {}} />,
    );
    expect(el.querySelector(".fr-pinned")?.textContent).toContain("Refunds in EUR or USD?");
    expect(el.querySelector(".fr-pinned input")).not.toBeNull();
    expect(el.querySelector(".fr-feed")?.textContent).not.toContain("Refunds in EUR or USD?");
  });
});

describe("removing a Member", () => {
  it("lets the Owner remove another Member after a confirm, then says what is left on GitHub", async () => {
    const removeMember = vi.fn(async () => ({ status: "ok" as const, value: null }));
    const el = await mount(
      <PondPage
        api={fakeApi(stateOf("owner", false), { removeMember })}
        me={sibhiMe}
        id="pd1"
        tab="board"
        onEnded={() => {}}
      />,
    );
    const dots = el.querySelectorAll(".member-menu .dots");
    expect(dots.length).toBe(1);
    await click(dots[0]!);
    await click(el.querySelector(".member-card .menu-item"));
    expect(el.querySelector(".member-card")?.textContent).toContain(
      "Remove Priya Nair? Their Ducks leave and their Tasks go back to open.",
    );
    expect(removeMember).not.toHaveBeenCalled();
    await click(el.querySelector(".member-card .btn.danger"));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(removeMember).toHaveBeenCalledWith("pd1", "u-p");
    expect(el.querySelector(".removed-note")?.textContent).toContain(
      "They still have GitHub access to acme/payments; ask your agent to remove it.",
    );
  });

  it("shows no remove menu to a Member", async () => {
    const el = await mount(
      <PondPage api={fakeApi(stateOf("member", false))} me={priyaMe} id="pd1" tab="board" onEnded={() => {}} />,
    );
    expect(el.querySelector(".member-menu")).toBeNull();
  });
});
