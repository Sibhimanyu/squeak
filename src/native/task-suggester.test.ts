import { describe, expect, it } from "vitest";

import { parseSuggestion } from "./room-task-text.js";
import { SUGGEST_QUIET_MS, TaskSuggester, type StandingSuggestion, type SuggesterMessage } from "./task-suggester.js";

const POND = "p1";

/** The Task side as a fake: a Room, a manual clock and timers, a scripted model, and the Suggestions it holds. */
function rig(
  answer: (prompt: string, call: number) => string | Promise<string> = () =>
    '{"task":false,"title":"","text":"","carries":[]}',
) {
  let clock = 1_000_000;
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = [];
  const msgs: SuggesterMessage[] = [];
  const cards: StandingSuggestion[] = [];
  const prompts: string[] = [];
  let n = 0;
  let ids = 0;
  const s = new TaskSuggester({
    enabled: () => true,
    now: () => clock,
    schedule: (fn, ms) => {
      const t = { at: clock + ms, fn, live: true };
      timers.push(t);
      return () => {
        t.live = false;
      };
    },
    ask: async ({ prompt }) => {
      prompts.push(prompt);
      return answer(prompt, prompts.length);
    },
    conversation: () => [...msgs],
    standing: () => [...cards],
    propose: (_pond, anchorId, suggestion) => {
      const id = `s${++n}`;
      cards.push({ id, anchorId, suggestion, status: "open" });
      return id;
    },
    revise: (id, suggestion) => {
      cards.find((c) => c.id === id)!.suggestion = suggestion;
    },
    quietMs: SUGGEST_QUIET_MS,
  });
  const say = (text: string, author = "Sam", authorKind: "person" | "agent" = "person", byOwner = false) => {
    clock += 1_000;
    const m = { id: `m${++ids}`, author, authorKind, ...(byOwner ? { byOwner: true as const } : {}), text, at: clock };
    msgs.push(m);
    if (authorKind === "person") s.onPost({ id: m.id, projectId: POND, text });
    return m;
  };
  /** Time passes; every pause that ends fires. */
  const wait = async (ms: number) => {
    clock += ms;
    for (const t of timers.filter((x) => x.live && x.at <= clock)) {
      t.live = false;
      t.fn();
    }
    await s.idle();
  };
  const drop = (id: string) => {
    const c = cards.find((x) => x.id === id)!;
    c.status = "dropped";
    c.droppedAt = clock;
  };
  const open = () => cards.filter((c) => c.status === "open");
  return { s, say, wait, cards, open, drop, prompts, msgs };
}

const yes = (title: string, text: string, carries: number[]) => JSON.stringify({ task: true, title, text, carries });

describe("TaskSuggester", () => {
  it("parses the strict shape only", () => {
    expect(parseSuggestion('{"task":true,"title":"T","text":"x","carries":[1,2,2,0,"a"]}')).toEqual({
      task: true,
      title: "T",
      text: "x",
      carries: [1, 2],
    });
    expect(parseSuggestion('{"task":"yes"}')).toBeNull();
    expect(parseSuggestion("nope")).toBeNull();
  });

  it("three messages forming one request make exactly one Suggestion", async () => {
    const r = rig(() => yes("Dark mode toggle", "Add a dark mode toggle to settings", [1, 2, 3]));
    r.say("the settings page feels bright at night", "Sam");
    r.say("yeah a dark theme would help a lot", "Priya");
    r.say("so we need a dark mode toggle in settings then", "Sam");
    expect(r.prompts).toHaveLength(0);
    await r.wait(SUGGEST_QUIET_MS);
    expect(r.prompts).toHaveLength(1);
    expect(r.open()).toHaveLength(1);
    expect(r.open()[0]).toMatchObject({
      anchorId: "m3",
      suggestion: {
        version: 1,
        title: "Dark mode toggle",
        carries: {
          count: 3,
          from: [
            { name: "Sam", kind: "person" },
            { name: "Priya", kind: "person" },
          ],
        },
      },
    });
  });

  it("says who the owner is, once, oldest first, whatever the name", async () => {
    const r = rig(() => yes("Dark mode toggle", "Add a dark mode toggle to settings", [1, 2, 3]));
    r.say("the settings page feels bright at night", "Sibhi", "person", true);
    r.say("yeah a dark theme would help a lot", "Priya");
    r.say("so we need a dark mode toggle in settings then", "Sibhi", "person", true);
    await r.wait(SUGGEST_QUIET_MS);
    expect(r.open()[0]!.suggestion.carries.from).toEqual([
      { name: "Sibhi", kind: "owner" },
      { name: "Priya", kind: "person" },
    ]);
  });

  it("waits for a quiet window while people post; a clear order goes at once", async () => {
    const r = rig(() => yes("Notes", "Write a text file called notes", [1]));
    r.say("we should probably think about the notes situation");
    await r.wait(SUGGEST_QUIET_MS - 5_000);
    r.say("and the notes should live somewhere sensible");
    await r.wait(SUGGEST_QUIET_MS - 5_000);
    expect(r.prompts).toHaveLength(0);
    await r.wait(10_000);
    expect(r.prompts).toHaveLength(1);

    const o = rig(() => yes("Notes file", "Write a text file called notes", [1]));
    o.say("write a text file called notes with today's date");
    await o.s.idle();
    expect(o.prompts).toHaveLength(1);
    expect(o.open()).toHaveLength(1);
  });

  it("continued discussion updates the same Suggestion: version up, carries grow, no second card", async () => {
    let step = 0;
    const r = rig(() =>
      step === 0
        ? yes("Dark mode", "Add dark mode", [1])
        : yes("Dark mode and theme", "Add dark mode and a theme picker", [1, 2, 3]),
    );
    r.say("add dark mode to the settings page please", "Sam");
    await r.wait(SUGGEST_QUIET_MS);
    expect(r.open()[0]!.suggestion).toMatchObject({
      version: 1,
      carries: { count: 1, from: [{ name: "Sam", kind: "person" }] },
    });
    step = 1;
    r.say("and let people pick an accent colour too", "Priya");
    r.say("good idea, put both under a theme section", "Lee");
    await r.wait(SUGGEST_QUIET_MS);
    expect(r.cards).toHaveLength(1);
    expect(r.open()[0]!.suggestion).toMatchObject({
      version: 2,
      title: "Dark mode and theme",
      carries: {
        count: 3,
        from: [
          { name: "Sam", kind: "person" },
          { name: "Priya", kind: "person" },
          { name: "Lee", kind: "person" },
        ],
      },
    });
  });

  it("an unchanged answer does not bump the version, and an unchanged conversation is not asked again", async () => {
    const r = rig(() => yes("Dark mode", "Add dark mode", [1]));
    r.say("add dark mode to the settings page please");
    await r.wait(SUGGEST_QUIET_MS);
    r.say("sounds good to me thanks everyone");
    await r.wait(SUGGEST_QUIET_MS);
    expect(r.prompts).toHaveLength(2);
    expect(r.open()[0]!.suggestion.version).toBe(1);
  });

  it("greetings, small talk and questions to people make nothing and cost no call", async () => {
    const r = rig(() => yes("x", "x", [1]));
    r.say("hello everyone");
    r.say("thanks!");
    r.say("who owns the billing page?");
    await r.wait(SUGGEST_QUIET_MS);
    expect(r.prompts).toHaveLength(0);
    expect(r.cards).toHaveLength(0);
  });

  it("a model no, a failure and a garbage answer make nothing", async () => {
    for (const reply of ['{"task":false,"title":"","text":"","carries":[]}', "garbage"]) {
      const r = rig(() => reply);
      r.say("the settings page needs some attention soon");
      await r.wait(SUGGEST_QUIET_MS);
      expect(r.cards).toHaveLength(0);
    }
  });

  it("a drop keeps it quiet on that topic until the conversation moves on", async () => {
    let topic = "dark";
    const r = rig(() =>
      topic === "dark"
        ? yes("Dark mode", "Add a dark mode toggle to settings", [1])
        : topic === "again"
          ? yes("Dark mode", "Add the dark mode toggle in settings", [1])
          : yes("Export CSV", "Export the report as a CSV file", [1]),
    );
    r.say("add a dark mode toggle to settings please");
    await r.wait(SUGGEST_QUIET_MS);
    r.drop("s1");
    // Nothing new said: nothing asked.
    await r.wait(SUGGEST_QUIET_MS);
    expect(r.prompts).toHaveLength(1);
    // Chatter on the same topic: asked, but the same topic stays quiet.
    topic = "again";
    r.say("hmm the dark mode toggle in settings still bothers me");
    await r.wait(SUGGEST_QUIET_MS);
    expect(r.prompts).toHaveLength(2);
    expect(r.open()).toHaveLength(0);
    // A different request: a new Suggestion.
    topic = "csv";
    r.say("separately we need to export the report as a csv file");
    await r.wait(SUGGEST_QUIET_MS);
    expect(r.open()).toHaveLength(1);
    expect(r.open()[0]!.suggestion.title).toBe("Export CSV");
  });

  it("taking the Suggestion up leaves nothing open and a later conversation starts a fresh one", async () => {
    const r = rig((_p, call) => yes(`Job ${call}`, `Do job number ${call} in the app`, [1]));
    r.say("please do the first job in the app");
    await r.wait(SUGGEST_QUIET_MS);
    expect(r.open()).toHaveLength(1);
    // Go: the Task side makes it a Task (not listed any more) and the conversation restarts after it.
    r.cards.length = 0;
    r.msgs.length = 0;
    r.say("now please do the second job in the app");
    await r.wait(SUGGEST_QUIET_MS);
    expect(r.open()).toHaveLength(1);
    expect(r.open()[0]!.anchorId).toBe("m2");
  });

  it("asks the model at most once per pause, however many people posted", async () => {
    const r = rig(() => yes("Thing", "Do the thing in the app", [1]));
    for (let i = 0; i < 6; i++) r.say(`message number ${i} about the thing in the app`);
    await r.wait(SUGGEST_QUIET_MS);
    expect(r.prompts).toHaveLength(1);
  });

  it("an answer for a conversation a Task has since cut is discarded", async () => {
    let release: (v: string) => void = () => undefined;
    const r = rig(() => new Promise<string>((res) => (release = res)));
    r.say("do the old thing in the app please now");
    await Promise.resolve();
    // A Task was made while the call ran: the conversation now starts after it.
    r.msgs.length = 0;
    r.say("something else entirely that is new");
    release(yes("Old", "Do the old thing in the app", [1]));
    await r.s.idle();
    expect(r.cards).toHaveLength(0);
  });
});
