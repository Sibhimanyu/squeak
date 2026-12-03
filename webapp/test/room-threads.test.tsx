// @vitest-environment jsdom
// Threads and reactions on the web (19.9): the Room draws what the documents carry; a document without thread fields draws as before.
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openAt } from "../../src/flotilla/crypto.js";
import { threadLine } from "../src/pond/room-copy.js";
import { readRoomPost } from "../src/pond/room-format.js";
import { type Booted, bootApp, makePond, newWorld, poll, until } from "./harness.js";
import { TOKEN } from "./helpers.js";

let app: Booted | null = null;
let world: ReturnType<typeof newWorld>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  world = newWorld();
  localStorage.clear();
});
afterEach(() => {
  app?.unmount();
  app = null;
  vi.useRealTimers();
});

type Setup = ReturnType<typeof makePond>;
type Mac = Setup["mac"];
const q = <T extends Element = HTMLElement>(sel: string): T | null => app!.root.querySelector<T>(sel);
const qa = (sel: string): HTMLElement[] => [...app!.root.querySelectorAll<HTMLElement>(sel)];
const post = (mac: Mac, seq: number, id: string, text: string, extra: Record<string, unknown> = {}) =>
  mac.put("room", id, {
    v: 1,
    seq,
    id,
    author: { kind: "person", id: "dev", name: "Dev" },
    kind: "message",
    level: "room",
    text,
    at: Date.now() - 600_000 + seq * 1000,
    ...extra,
  });
const duck = (mac: Mac, id: string, name: string) =>
  mac.put("threads", id, {
    id,
    title: id,
    duckName: name,
    starter: mac.ownerId,
    starterName: "Sibhi",
    nest: "mac",
    agent: "claude",
    model: "default",
    state: "idle",
    private: false,
    mode: "shared",
    updatedAt: Date.now() - 400_000,
  });
const task = (mac: Mac, extra: Record<string, unknown> = {}) =>
  mac.put("rtasks", "t1", {
    v: 1,
    id: "t1",
    messageId: "a1",
    title: "Fix the footer",
    text: "",
    state: "working",
    createdAt: 1,
    updatedAt: 2,
    ...extra,
  });

async function open(fill: (setup: Setup) => void): Promise<Setup> {
  const setup = makePond(world.state, { pondId: "p-green", name: "greenroom", role: "member" });
  world.state.overviews[TOKEN] = { ponds: [setup.summary], invitations: [] };
  fill(setup);
  app = bootApp(world, { hash: "#/ponds/p-green/room" });
  await until(() => world.state.ponds["p-green"]!.requests.length > 0, "the device request");
  setup.mac.approveRequests();
  await poll();
  await until(() => !q('[data-state="connecting"]'), "access");
  return setup;
}

describe("threads (19.9)", () => {
  it("says '2 replies' under a post with two, keeps them out of the Room, and opens the panel listing them", async () => {
    await open((s) => {
      duck(s.mac, "d1", "Upma");
      post(s.mac, 1, "a1", "fix the footer");
      post(s.mac, 2, "r1", "on it", {
        author: { kind: "agent", id: "d1", name: "Upma" },
        threadOf: "a1",
        replyTo: "a1",
      });
      post(s.mac, 3, "r2", "done, please look", { threadOf: "a1" });
      post(s.mac, 4, "b1", "unrelated");
    });
    const line = q<HTMLButtonElement>('[data-post="a1"] [data-thread-open]')!;
    expect(line.textContent).toBe(threadLine(2, ["Upma", "Dev"]));
    expect(line.textContent).toContain("2 replies");
    expect(q('[data-feed="room"] [data-post="r1"]')).toBeNull();
    expect(q('[data-post="b1"] [data-thread-open]')).toBeNull();
    act(() => line.click());
    const panel = q('[data-panel="thread"]')!;
    expect(panel.querySelector("h2")!.textContent).toBe("Thread");
    expect(panel.querySelector('[data-root="a1"]')!.textContent).toContain("fix the footer");
    expect([...panel.querySelectorAll("[data-reply]")].map((e) => e.getAttribute("data-reply"))).toEqual(["r1", "r2"]);
    act(() => panel.querySelector<HTMLButtonElement>("[data-thread-close]")!.click());
    expect(q('[data-panel="thread"]')).toBeNull();
  });

  it("a Task card carries its reply count and last replier, and the panel replies in the thread with replyTo", async () => {
    const s = await open((x) => {
      duck(x.mac, "d1", "Upma");
      post(x.mac, 1, "a1", "fix the footer");
      task(x.mac, { replyCount: 3, lastReply: { at: 5, by: "d1" } });
    });
    const line = q('[data-post="a1"] [data-thread-open]')!;
    expect(line.textContent).toBe("3 replies · Upma");
    act(() => line.click());
    const box = q<HTMLTextAreaElement>('[data-panel="thread"] textarea')!;
    expect(box.getAttribute("aria-label")).toBe("Reply in thread");
    act(() => {
      box.value = "thanks";
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => q<HTMLButtonElement>('[data-panel="thread"] .composer button.primary')!.click());
    await until(() => s.mac.pond.writes.length === 1, "the reply");
    const write = s.mac.pond.writes[0]!;
    const body = openAt<{ text: string; replyTo: string }>(s.mac.keys.get(1)!, write.path, write.doc.box.slice(2));
    expect(body).toMatchObject({ text: "thanks", replyTo: "a1" });
    // It waits in the panel, not in the main Room.
    expect(q('[data-feed="room"] .pending')).toBeNull();
    expect(q('[data-panel="thread"] .pending')!.textContent).toContain("thanks");
  });

  it("a plain post's thread has a reply box too: the reply is written with replyTo (19.5b)", async () => {
    const s = await open((x) => {
      post(x.mac, 1, "a1", "hello");
      post(x.mac, 2, "r1", "hi back", { threadOf: "a1" });
    });
    act(() => q<HTMLButtonElement>('[data-post="a1"] [data-thread-open]')!.click());
    expect(q('[data-panel="thread"] [data-reply="r1"]')).not.toBeNull();
    const box = q<HTMLTextAreaElement>('[data-panel="thread"] textarea')!;
    act(() => {
      box.value = "me too";
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => q<HTMLButtonElement>('[data-panel="thread"] .composer button.primary')!.click());
    await until(() => s.mac.pond.writes.length === 1, "the reply");
    expect(written(s, 0)).toMatchObject({ text: "me too", replyTo: "a1" });
  });
});

const written = (s: Setup, i: number): Record<string, unknown> => {
  const w = s.mac.pond.writes[i]!;
  return openAt<Record<string, unknown>>(s.mac.keys.get(1)!, w.path, w.doc.box.slice(2));
};

describe("a Member reacts, edits and deletes (19.5b)", () => {
  it("a chip is a button: clicking yours takes it back, clicking another's adds yours; each is one keyed react act", async () => {
    const s = await open((x) => {
      post(x.mac, 1, "a1", "ship it", { reactions: { "👀": ["d1"], "✅": [x.asha!.id] } });
    });
    act(() => q<HTMLButtonElement>('[data-post="a1"] [data-emoji="👀"] button')!.click());
    await until(() => s.mac.pond.writes.length === 1, "the add");
    expect(written(s, 0)).toMatchObject({ react: { postId: "a1", emoji: "👀", on: true } });
    expect(written(s, 0)["key"]).toMatch(/^[A-Za-z0-9_-]{8,}$/);
    act(() => q<HTMLButtonElement>('[data-post="a1"] [data-emoji="✅"] button')!.click());
    await until(() => s.mac.pond.writes.length === 2, "the take back");
    expect(written(s, 1)).toMatchObject({ react: { postId: "a1", emoji: "✅", on: false } });
  });

  it("the add-reaction button offers six emoji and writes the pick", async () => {
    const s = await open((x) => post(x.mac, 1, "a1", "plain"));
    act(() => q<HTMLButtonElement>('[data-post="a1"] .add-reaction')!.click());
    expect(qa(".react-picker [data-pick]").map((e) => e.getAttribute("data-pick"))).toEqual([
      "👍",
      "❤️",
      "😂",
      "🎉",
      "👀",
      "✅",
    ]);
    act(() => q<HTMLButtonElement>('.react-picker [data-pick="🎉"]')!.click());
    await until(() => s.mac.pond.writes.length === 1, "the reaction");
    expect(written(s, 0)).toMatchObject({ react: { postId: "a1", emoji: "🎉", on: true } });
  });

  it("only your own post has Edit and Delete in its menu, and each writes one act", async () => {
    const s = await open((x) => {
      post(x.mac, 1, "a1", "someone else's");
      post(x.mac, 2, "a2", "my words", { author: { kind: "person", id: x.asha!.id, name: "Asha" } });
    });
    expect(q('[data-post="a1"] .post-menu')).toBeNull();
    act(() => q<HTMLButtonElement>('[data-post="a2"] .post-menu')!.click());
    act(() => q<HTMLButtonElement>('[data-post="a2"] [data-edit]')!.click());
    const box = q<HTMLTextAreaElement>('[data-post="a2"] .post-edit textarea')!;
    act(() => {
      box.value = "better words";
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => q<HTMLButtonElement>('[data-post="a2"] .post-edit button[type="submit"]')!.click());
    await until(() => s.mac.pond.writes.length === 1, "the edit");
    expect(written(s, 0)).toMatchObject({ editPost: { postId: "a2", text: "better words" } });
    act(() => q<HTMLButtonElement>('[data-post="a2"] .post-menu')!.click());
    act(() => q<HTMLButtonElement>('[data-post="a2"] [data-delete]')!.click());
    await until(() => s.mac.pond.writes.length === 2, "the delete");
    expect(written(s, 1)).toMatchObject({ deletePost: { postId: "a2" } });
  });
});

describe("reactions (19.9)", () => {
  it("draws emoji with the names of who reacted, and outlines your own", async () => {
    const s = await open((x) => {
      duck(x.mac, "d1", "Upma");
      post(x.mac, 1, "a1", "ship it", {
        reactions: { "👀": ["d1"], "✅": ["d1", x.asha!.id] },
      });
    });
    const chips = qa('[data-post="a1"] .rx');
    expect(chips.map((c) => c.getAttribute("data-emoji"))).toEqual(["👀", "✅"]);
    expect(chips[0]!.textContent).toContain("Upma");
    expect(chips[0]!.getAttribute("data-mine")).toBeNull();
    expect(chips[1]!.textContent).toContain("Upma, Asha");
    expect(chips[1]!.classList.contains("mine")).toBe(true);
    expect(s.asha).not.toBeNull();
  });

  it("has no chips without reactions", async () => {
    await open((x) => post(x.mac, 1, "a1", "plain"));
    expect(q(".reacts")).toBeNull();
    expect(q(".post-extras")).toBeNull();
  });
});

describe("edited and deleted (19.9)", () => {
  it("a tombstone says 'Message deleted' and an edited post '(edited)'", async () => {
    await open((x) => {
      post(x.mac, 1, "a1", "", { deletedAt: 5, reactions: { "👀": ["d1"] } });
      post(x.mac, 2, "a2", "better words", { editedAt: 9 });
    });
    expect(q('[data-post="a1"]')!.textContent).toContain("Message deleted");
    expect(q('[data-post="a1"] .reacts')).toBeNull();
    expect(q('[data-post="a2"]')!.textContent).toContain("better words (edited)");
  });

  it("documents without thread fields read as before", () => {
    const base = {
      v: 1,
      seq: 1,
      id: "a1",
      author: { kind: "person", id: "dev", name: "Dev" },
      kind: "message",
      level: "room",
      text: "hi",
      at: 1,
    };
    expect(readRoomPost(base, 1)).toMatchObject({ threadOf: null, reactions: {}, editedAt: null, deletedAt: null });
  });
});
