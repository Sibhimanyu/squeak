// The web's own logic through its interfaces: what the Room shows, what the Board marks, the @picker and the Ponds order.
import { describe, expect, it } from "vitest";
import {
  boardOrder,
  countText,
  insertMention,
  markOf,
  mentionAt,
  mentionOptions,
  mergeEvents,
  pondOrder,
  roomItems,
  taskGroups,
} from "../src/model";
import { startPolling } from "../src/poller";
import type { BoardDuck, Member, PondEvent, Question, Task } from "../src/types";

const priya = { userId: "u-p", name: "Priya Nair" };
const sibhi = { userId: "u-s", name: "Sibhi Raj" };
const pip = { id: "dk1", name: "Pip", harness: "codex", owner: priya };
const ember = { id: "dk2", name: "Ember", harness: "claude-code", owner: sibhi };
const ev = (seq: number, e: Partial<PondEvent>): PondEvent => ({
  seq,
  at: 1000 * seq,
  kind: "say",
  person: false,
  ...e,
});

describe("the Room", () => {
  it("names who said a line with their person and harness, and says 'your' for the viewer's own Duck", () => {
    const items = roomItems([ev(1, { duck: pip, text: "hi" }), ev(2, { duck: ember, text: "yo" })], sibhi);
    expect(items.map((i) => (i.type === "line" ? i.who : ""))).toEqual(["Pip (Priya's Codex)", "Ember (your Claude)"]);
  });

  it("shows a person's browser post as them, Milestones and questions as cards, and leaves Board facts out", () => {
    const events = [
      ev(1, { kind: "say", person: true, member: priya, text: "carry on" }),
      ev(2, {
        kind: "task.done",
        duck: pip,
        task: 3,
        summary: "Rounding fixed",
        pr: "https://x/pr/1",
        milestone: true,
      }),
      ev(3, { kind: "ask", duck: ember, to: priya, question: 1, text: "EUR or USD?" }),
      ev(4, { kind: "claim", duck: pip, paths: ["src/**"] }),
      ev(5, { kind: "goal", duck: pip, text: "g" }),
    ];
    const items = roomItems(events, priya, [
      { n: 1, to: priya, from: ember, text: "EUR or USD?", answered: false } as Question,
    ]);
    expect(items.map((i) => i.type)).toEqual(["line", "milestone", "question"]);
    expect(items[0]).toMatchObject({ who: "Priya Nair", mine: true, person: true });
    expect(items[1]).toMatchObject({ title: "Task #3 done", pr: "https://x/pr/1" });
    expect(items[2]).toMatchObject({ forMe: true, answered: false, to: "Priya Nair" });
  });

  it("appends only events it has not seen, in order", () => {
    const have = [ev(1, {}), ev(2, {})];
    expect(mergeEvents(have, [ev(2, {})])).toBe(have);
    expect(mergeEvents(have, [ev(4, {}), ev(3, {})]).map((e) => e.seq)).toEqual([1, 2, 3, 4]);
  });
});

describe("the Board", () => {
  const duck = (name: string, status: BoardDuck["status"]) => ({ ...pip, name, status }) as BoardDuck;
  it("animates only working, shows a triangle when a person is needed and nothing otherwise", () => {
    expect([markOf("working"), markOf("waiting"), markOf("needs_you"), markOf("away")]).toEqual([
      "tide",
      "none",
      "triangle",
      "none",
    ]);
  });
  it("lists needs you first, then working, waiting, away, keeping the relay's order inside each", () => {
    const order = boardOrder([
      duck("a", "away"),
      duck("b", "working"),
      duck("c", "waiting"),
      duck("d", "working"),
      duck("e", "needs_you"),
    ]);
    expect(order.map((d) => d.name)).toEqual(["e", "b", "d", "c", "a"]);
  });
  it("counts Ducks as '3 Ducks · 2 working · 1 waiting', leaves zero parts out and says No Ducks for none", () => {
    expect(countText({ ducks: 3, working: 2, waiting: 1, needs_you: 0, away: 0 })).toBe(
      "3 Ducks · 2 working · 1 waiting",
    );
    expect(countText({ ducks: 1, working: 0, waiting: 0, needs_you: 1, away: 0 })).toBe("1 Duck · 1 needs you");
    expect(countText({ ducks: 0, working: 0, waiting: 0, needs_you: 0, away: 0 })).toBe("No Ducks");
  });
  it("groups Tasks open, taken, blocked, done and drops empty groups", () => {
    const t = (n: number, state: Task["state"]) => ({ n, title: "x", state }) as Task;
    expect(taskGroups([t(1, "done"), t(2, "open"), t(3, "blocked")]).map((g) => g.state)).toEqual([
      "open",
      "blocked",
      "done",
    ]);
  });
});

describe("@mentions", () => {
  const members: Member[] = [
    { ...priya, email: "p@x.com", role: "member" },
    { ...sibhi, email: "s@x.com", role: "owner" },
  ];
  const ducks = [{ ...pip, state: "idle" } as BoardDuck, { ...ember, state: "idle" } as BoardDuck];
  it("offers Ducks and people by what was typed after the @, and writes a person without spaces", () => {
    expect(mentionOptions("p", ducks, members, sibhi).map((o) => o.insert)).toEqual(["Pip", "PriyaNair"]);
    const text = "hey @pi";
    const at = mentionAt(text, text.length)!;
    expect(at).toEqual({ start: 4, query: "pi" });
    const o = mentionOptions(at.query, ducks, members, sibhi)[0]!;
    expect(insertMention(text, text.length, o)).toEqual({ text: "hey @Pip ", caret: 9 });
    expect(mentionAt("no mention here", 15)).toBeNull();
  });
});

describe("the Ponds list", () => {
  it("puts the newest activity first and keeps ties steady by name", () => {
    const p = (name: string, activityAt: number) => ({
      id: name,
      name,
      remote: "r",
      role: "owner" as const,
      activityAt,
      working: 0,
      forMe: 0,
    });
    expect(pondOrder([p("b", 5), p("a", 5), p("c", 9)]).map((x) => x.name)).toEqual(["c", "a", "b"]);
  });
});

describe("live-ish polling", () => {
  it("polls while the tab is visible, stops while hidden and catches up when it returns", async () => {
    let hidden = false;
    let listener: () => void = () => undefined;
    const doc = {
      get hidden() {
        return hidden;
      },
      addEventListener: (_: "visibilitychange", l: () => void) => void (listener = l),
      removeEventListener: () => undefined,
    };
    const queue: Array<() => void> = [];
    const timers = { set: (f: () => void) => (queue.push(f), queue.length), clear: () => void queue.splice(0) };
    let ticks = 0;
    const stop = startPolling(async () => void ticks++, 4000, doc, timers);
    await Promise.resolve();
    await Promise.resolve();
    expect(ticks).toBe(1);
    queue.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    expect(ticks).toBe(2);
    hidden = true;
    listener();
    expect(queue).toHaveLength(0);
    hidden = false;
    listener();
    await Promise.resolve();
    await Promise.resolve();
    expect(ticks).toBe(3);
    stop();
  });
});

describe("the hello line", () => {
  it("says your for the Duck's owner and the owner's first name for everyone else", () => {
    const hello = [ev(1, { kind: "hello", duck: ember })];
    const text = (me: { userId: string }) => roomItems(hello, me).map((i) => (i.type === "note" ? i.text : ""));
    expect(text(sibhi)).toEqual(["Ember (your Claude) said hello"]);
    expect(text(priya)).toEqual(["Ember (Sibhi's Claude) said hello"]);
  });
});
