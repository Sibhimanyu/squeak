// @vitest-environment jsdom
import { act } from "preact/test-utils";
import { render } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { insertMention, matchTargets, mentionParts, mentionQuery, type MentionTarget } from "../src/pond/mentions.js";
import { newMessages, noOneCalled, taskWords, waitingForMac } from "../src/pond/room-copy.js";
import { firstUnreadId, readSeen, writeSeen } from "../src/pond/unread.js";
import { MentionPicker } from "../src/views/parts.js";
import { type Booted, bootApp, makePond, newWorld, poll, until } from "./harness.js";
import { TOKEN } from "./helpers.js";

let app: Booted | null = null;
let world: ReturnType<typeof newWorld>;
let presence: { userId: string; online: boolean }[] | null = null;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  world = newWorld();
  presence = null;
  localStorage.clear();
});
afterEach(() => {
  app?.unmount();
  app = null;
  vi.useRealTimers();
});

type Mac = ReturnType<typeof makePond>["mac"];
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

async function open(fill: (mac: Mac) => void, role: "owner" | "member" = "member") {
  const setup = makePond(world.state, { pondId: "p-green", name: "greenroom", role });
  world.state.overviews[TOKEN] = { ponds: [setup.summary], invitations: [] };
  fill(setup.mac);
  app = bootApp(world, { hash: "#/ponds/p-green/room", ...(presence ? { presence: () => presence! } : {}) });
  await until(() => world.state.ponds["p-green"]!.requests.length > 0, "the device request");
  setup.mac.approveRequests();
  await poll();
  await until(() => !q('[data-state="connecting"]'), "access");
  return setup;
}
const type = (text: string) => {
  const box = q<HTMLTextAreaElement>("textarea")!;
  act(() => {
    box.value = text;
    box.setSelectionRange(text.length, text.length);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("Task wording (18.8)", () => {
  it("says every state in sentence case and never the raw 'Task: working'", () => {
    const states = ["waiting", "working", "blocked", "done", "dropped"] as const;
    const words = states.map((state) => taskWords({ state }));
    expect(words).toEqual(["Waiting to start", "On it", "Blocked", "Done", "Dropped"]);
    for (const w of words) {
      expect(w).not.toMatch(/^task:/i);
      expect(w[0]).toBe(w[0]!.toUpperCase());
    }
    expect(taskWords({ state: "working", holder: "Pixel" })).toBe("Pixel is on it");
    expect(taskWords({ state: "waiting", approver: "Sibhi" })).toBe("Waiting for Sibhi to approve");
    expect(taskWords({ state: "working", stoppedBy: "Sibhi" })).toBe("Stopped by Sibhi");
  });
  it("states the Mac's other Room sentences the same way", () => {
    expect(waitingForMac("Sibhi")).toBe("Waiting for Sibhi’s Mac");
    expect(waitingForMac(null)).toBe("Waiting for the Owner’s Mac");
    expect(noOneCalled("zed")).toBe("No one called “zed”");
    expect(newMessages(3)).toBe("3 new messages");
    expect(newMessages(0)).toBe("Jump to latest");
  });
  it("draws a Task on the Room with those words, not the raw state", async () => {
    await open((mac) => {
      post(mac, 1, "a1", "write the changelog");
      mac.put("rtasks", "t1", {
        v: 1,
        id: "t1",
        messageId: "a1",
        title: "Write the changelog",
        text: "",
        state: "blocked",
        createdAt: 1,
        updatedAt: 2,
      });
    });
    expect(q(".asked")?.textContent).toBe(" · Blocked");
    expect(app!.root.textContent).not.toMatch(/Task: /);
  });
});

describe("mentions (18.8)", () => {
  const targets: MentionTarget[] = [
    { name: "Pixel", kind: "duck" },
    { name: "Asha Rao", kind: "person" },
  ];
  it("finds the @word at the caret, filters by any word of a name, and inserts it inline", () => {
    expect(mentionQuery("hi @pi", 6)).toEqual({ start: 3, typed: "pi" });
    expect(mentionQuery("mail a@b", 8)).toBeNull();
    expect(matchTargets(targets, "ra").map((t) => t.name)).toEqual(["Asha Rao"]);
    expect(matchTargets(targets, "").length).toBe(2);
    const query = mentionQuery("hi @pi there", 6)!;
    expect(insertMention("hi @pi there", query, 6, "Pixel")).toEqual({ text: "hi @Pixel  there", caret: 10 });
  });
  it("splits a sent text on known names, the longest first", () => {
    expect(mentionParts("@Asha Rao and @Pixel, go", ["Asha", "Asha Rao", "Pixel"])).toEqual([
      { text: "@Asha Rao", mention: true },
      { text: " and ", mention: false },
      { text: "@Pixel", mention: true },
      { text: ", go", mention: false },
    ]);
  });
  it("shows 'No one called X' when nothing matches", () => {
    const host = document.createElement("div");
    render(<MentionPicker typed="zed" matches={[]} active={0} onPick={() => {}} />, host);
    expect(host.textContent).toBe("No one called “zed”");
  });
  it("typing @ in the Room composer offers the Ducks and people, choosing inserts it, an unknown name says none", async () => {
    await open((mac) => {
      post(mac, 1, "a1", "hello");
      duck(mac, "d1", "Pixel");
    });
    type("ask @pi");
    expect(qa('[data-mention="list"] button .who').map((e) => e.textContent)).toEqual(["Pixel"]);
    act(() => q<HTMLButtonElement>('[data-mention="list"] button')!.click());
    expect(q<HTMLTextAreaElement>("textarea")!.value).toBe("ask @Pixel ");
    expect(q("[data-mention]")).toBeNull();
    type("ask @zzz");
    expect(q('[data-mention="none"]')?.textContent).toBe("No one called “zzz”");
  });
});

describe("sending (18.8)", () => {
  it("says whose Mac a message waits for while it is away", async () => {
    presence = [{ userId: "u-sibhi", online: false }];
    const setup = await open((mac) => post(mac, 1, "a1", "hi"));
    type("on my way");
    act(() => q<HTMLButtonElement>(".composer button.primary")!.click());
    await until(() => setup.mac.pond.writes.length === 1);
    await until(() => q('[data-wait="mac"]'));
    expect(q('[data-wait="mac"]')?.textContent).toBe("Waiting for Sibhi’s Mac");
  });
});

describe("unread and jump to latest (18.9)", () => {
  it("keeps a per-Pond marker that only moves forward, and finds the first row someone else wrote after it", () => {
    writeSeen(localStorage, "p", 5);
    writeSeen(localStorage, "p", 3);
    expect(readSeen(localStorage, "p")).toBe(5);
    expect(readSeen(null, "p")).toBe(0);
    const rows = [
      { id: "a", seq: 4, mine: false },
      { id: "b", seq: 6, mine: true },
      { id: "c", seq: 7, mine: false },
    ];
    expect(firstUnreadId(rows, 5)).toBe("c");
    expect(firstUnreadId(rows, 0)).toBeNull();
    expect(firstUnreadId(rows, 7)).toBeNull();
  });
  it("draws New before the first post newer than the marker, and moves the marker once at the bottom", async () => {
    let seenAt = 0;
    await open((mac) => {
      post(mac, 1, "a1", "old");
      seenAt = mac.seq(); // the cloud's own number for a1: everything after it is new
      writeSeen(localStorage, "p-green", seenAt);
      post(mac, 2, "a2", "fresh");
      post(mac, 3, "a3", "fresher");
    });
    const kids = [...q("ol")!.children].map((e) => e.getAttribute("data-post") ?? e.getAttribute("data-unread"));
    expect(kids).toEqual(["a1", "", "a2", "a3"]);
    expect(q(".unread-divider .pill")?.textContent).toBe("New");
    await until(() => readSeen(localStorage, "p-green") >= seenAt + 2, "the marker to advance");
  });
  it("does not move the marker while scrolled up, shows Jump to latest, counts new posts, and goes down on click", async () => {
    const setup = await open((mac) => post(mac, 1, "a1", "one"));
    await until(() => readSeen(localStorage, "p-green") >= 1);
    const feed = q<HTMLElement>(".feed")!;
    let top = 0;
    Object.defineProperty(feed, "scrollHeight", { configurable: true, value: 2000 });
    Object.defineProperty(feed, "clientHeight", { configurable: true, value: 500 });
    Object.defineProperty(feed, "scrollTop", { configurable: true, get: () => top, set: (v: number) => (top = v) });
    act(() => {
      feed.dispatchEvent(new Event("scroll"));
    });
    expect(q("[data-jump]")).not.toBeNull();
    expect(q("[data-jump]")?.textContent).toBe("");
    const before = readSeen(localStorage, "p-green");
    act(() => {
      post(setup.mac, 2, "a2", "two");
    });
    await poll();
    await until(() => q('[data-post="a2"]'));
    expect(q("[data-jump]")?.textContent).toBe("1 new message");
    expect(readSeen(localStorage, "p-green")).toBe(before);
    act(() => q<HTMLButtonElement>("[data-jump]")!.click());
    expect(q("[data-jump]")).toBeNull();
    expect(top).toBe(2000);
    await until(() => readSeen(localStorage, "p-green") > before);
  });
});

describe("attachments (18.9)", () => {
  it("draws a chip per picture or file a post carries", async () => {
    await open((mac) =>
      post(mac, 1, "a1", "see these", {
        blobs: [
          { id: "b".repeat(20), kind: "image", name: "shot.png", mime: "image/png", size: 52_000 },
          { id: "c".repeat(20), kind: "file", name: "notes.pdf", mime: "application/pdf", size: 2_500_000 },
        ],
      }),
    );
    expect(qa('[data-block="attachments"] .chip').map((e) => e.textContent)).toEqual([
      "▣shot.png52 KB",
      "▤notes.pdf2.5 MB",
    ]);
  });
});
