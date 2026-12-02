// @vitest-environment jsdom
// 21.12b: the web shows the messages waiting for a working Duck, and a person who may change one withdraws, edits or sends it now.
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openAt } from "../../src/flotilla/crypto.js";
import { conversationOf } from "../src/pond/derive.js";
import { readDuck, readDuckEvents } from "../src/pond/duck-format.js";
import { type Booted, bootApp, makePond, newWorld, poll, until } from "./harness.js";
import { TOKEN } from "./helpers.js";
import type { OwnerMac } from "./owner-mac.js";

const duck = readDuck({
  id: "d1",
  title: "T",
  starter: "m0",
  starterName: "Sibhi",
  agent: "claude",
  state: "working",
  private: false,
  updatedAt: 1,
})!;
const tl = (seq: number, ev: Record<string, unknown>) => ({
  seq,
  at: seq,
  type: "timeline",
  ev: { seq, at: "2026-12-02T10:00:00Z", ...ev },
});
const queued = (seq: number, queuedId: string, who: string, text: string) =>
  tl(seq, {
    type: "prompt.queued",
    queuedId,
    text,
    author: { id: who.toLowerCase(), name: who, initial: who[0] },
  });

describe("the queue is read from the timeline events", () => {
  it("shows prompt.queued minus prompt.dequeued, and a turn made from a queued message", () => {
    const events = readDuckEvents({
      events: [
        queued(1, "q1", "Asha", "one"),
        queued(2, "q2", "Ravi", "two"),
        queued(3, "q3", "Asha", "three"),
        tl(4, { type: "prompt.dequeued", queuedId: "q1" }),
        tl(5, { type: "turn.started", turnId: "t", promptMessageId: "p", text: "three", queuedId: "q3" }),
      ],
    });
    const queue = conversationOf(duck, events, "asha").queue;
    expect(queue.map((q) => [q.id, q.who, q.mine, q.text])).toEqual([["q2", "Ravi", false, "two"]]);
  });

  it("a wrong entry drops only itself, and other timeline events are not drawn", () => {
    const events = readDuckEvents({
      events: [
        tl(1, { type: "prompt.queued", queuedId: "q1" }),
        queued(2, "q2", "Asha", "ok"),
        tl(3, { type: "turn.completed", turnId: "t" }),
        { seq: 4, at: 4, type: "timeline", ev: "junk" },
      ],
    });
    expect(conversationOf(duck, events, "asha").queue.map((q) => q.id)).toEqual(["q2"]);
  });
});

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
const click = (el: HTMLElement | null) => act(() => el!.click());

async function openDuck(role: "owner" | "member") {
  const setup = makePond(world.state, { pondId: "p-green", name: "greenroom", role });
  world.state.overviews[TOKEN] = { ponds: [setup.summary], invitations: [] };
  const mac = setup.mac;
  mac.put("threads", "d1", {
    id: "d1",
    title: "d1",
    starter: mac.ownerId,
    starterName: "Sibhi",
    nest: "mac",
    agent: "claude",
    model: "default",
    state: "working",
    private: false,
    mode: "shared",
    updatedAt: Date.now() - 400_000,
  });
  const me = setup.asha!.id;
  const items = [
    tl(1, {
      type: "prompt.queued",
      queuedId: "q1",
      text: "Does that fix the external display?",
      author: { id: me, name: "Asha", initial: "A" },
    }),
    tl(2, {
      type: "prompt.queued",
      queuedId: "q2",
      text: "Use the new export name.",
      author: { id: "ravi", name: "Ravi", initial: "R" },
    }),
  ];
  mac.put("tevents", "d1-1", { events: items.map((e) => ({ ...e, at: Date.now() - 300_000 + e.seq })) });
  app = bootApp(world, { hash: "#/ponds/p-green/ducks/d1" });
  await until(() => world.state.ponds["p-green"]!.requests.length > 0, "the device request");
  mac.approveRequests();
  await poll();
  await until(() => !q('[data-state="connecting"]'), "access");
  return setup;
}
const sent = (mac: OwnerMac, n: number) => {
  const w = mac.pond.writes[n]!;
  return openAt<Record<string, unknown>>(mac.keys.get(1)!, w.path, w.doc.box.slice(2));
};

describe("the waiting messages on a Duck page", () => {
  it("a Member's own card has the menu, someone else's has none", async () => {
    await openDuck("member");
    expect(qa("[data-queued]").map((c) => c.dataset["queued"])).toEqual(["q1", "q2"]);
    expect(q(".qmeta")!.textContent).toBe("2 queued");
    expect(qa('[data-queued="q1"] .more')).toHaveLength(1);
    expect(qa('[data-queued="q2"] .more')).toHaveLength(0);
  });

  it("the Owner may change any card", async () => {
    await openDuck("owner");
    expect(qa(".qcard .more")).toHaveLength(2);
  });

  it("Withdraw writes a withdraw command with a key, and a retry after a failed write reuses it", async () => {
    const real = world.fetch;
    let failNext = true;
    world.fetch = (async (u: string, init?: RequestInit) => {
      const r = await real(u, init);
      if (failNext && init?.method === "PUT" && String(u).includes("/doc")) {
        failNext = false;
        return new Response(null, { status: 500 });
      }
      return r;
    }) as typeof fetch;
    const setup = await openDuck("member");
    const withdraw = () => {
      click(q('[data-queued="q1"] .more'));
      click(qa('[data-queued="q1"] [role="menuitem"]').find((b) => b.textContent === "Withdraw")!);
    };
    withdraw();
    await until(() => setup.mac.pond.writes.length === 1, "the first write");
    await until(() => q('[data-queued="q1"] .qline')?.textContent === "Didn't go. Try again.", "the failure line");
    withdraw();
    await until(() => setup.mac.pond.writes.length === 2, "the retry");
    const [a, b] = [sent(setup.mac, 0), sent(setup.mac, 1)];
    expect(a).toMatchObject({ kind: "withdraw", threadId: "d1", queuedId: "q1" });
    expect(typeof a["key"]).toBe("string");
    expect(b["key"]).toBe(a["key"]);
    expect(setup.mac.pond.writes[1]!.path).toBe(setup.mac.pond.writes[0]!.path);
    await until(() => q('[data-queued="q1"] .qline')?.textContent === "Withdrawn", "the done line");
  });

  it("Edit writes the new words, and Send now writes steer-queued", async () => {
    const setup = await openDuck("member");
    click(q('[data-queued="q1"] .more'));
    click(qa('[data-queued="q1"] [role="menuitem"]').find((b) => b.textContent === "Edit")!);
    const box = q<HTMLTextAreaElement>('[data-queued="q1"] textarea')!;
    act(() => {
      box.value = "Does it fix both displays?";
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    click(q('[data-queued="q1"] button[type="submit"]'));
    await until(() => setup.mac.pond.writes.length === 1, "the edit");
    expect(sent(setup.mac, 0)).toMatchObject({
      kind: "edit-queued",
      queuedId: "q1",
      text: "Does it fix both displays?",
    });
    await until(() => q('[data-queued="q1"] .txt')?.textContent === "Does it fix both displays?", "the saved words");
    click(q('[data-queued="q1"] .more'));
    click(qa('[data-queued="q1"] [role="menuitem"]').find((b) => b.textContent === "Send now")!);
    await until(() => setup.mac.pond.writes.length === 2, "send now");
    expect(sent(setup.mac, 1)).toMatchObject({ kind: "steer-queued", queuedId: "q1" });
  });
});
