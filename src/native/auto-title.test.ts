import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { AutoTitler } from "./auto-title.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";

function makeStore(): NativeStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "auto-title-"));
  return new NativeStore(path.join(dir, "native.db"));
}

function chat(store: NativeStore, text: string | null, title?: string): string {
  const s = store.createSession({ cwd: os.tmpdir(), agent: "claude", model: "m", permissionMode: "default" });
  if (text) store.appendMessage(s.id, "user", "user/text", { text });
  if (title) store.setTitle(s.id, title);
  return s.id;
}

const quick = { gapMs: 0, modelEnabled: () => true };

describe("AutoTitler", () => {
  it("stores the model's title and tells watchers", async () => {
    const store = makeStore();
    const id = chat(store, "We need to merge everything we have and clean up the repo");
    const onTitle = vi.fn();
    const call = vi.fn(async () => '"Merge branches and clean repo."');
    const t = new AutoTitler({ store, onTitle, call, ...quick });
    t.request(id);
    await t.idle();
    expect(store.getSession(id)).toMatchObject({ title: "Merge branches and clean repo", titleAuto: true });
    expect(onTitle).toHaveBeenCalledWith(id, "Merge branches and clean repo");
  });

  it("never overwrites a person's rename, even one made while the call ran", async () => {
    const store = makeStore();
    const named = chat(store, "hello there", "Mine");
    const racing = chat(store, "something else");
    const onTitle = vi.fn();
    const call = vi.fn(async () => {
      store.setTitle(racing, "Typed meanwhile");
      return "Auto Title";
    });
    const t = new AutoTitler({ store, onTitle, call, ...quick });
    t.request(named);
    t.request(racing);
    await t.idle();
    expect(store.getSession(named)!.title).toBe("Mine");
    expect(store.getSession(racing)).toMatchObject({ title: "Typed meanwhile", titleAuto: false });
    expect(onTitle).not.toHaveBeenCalled();
  });

  it("falls back to the heuristic on failure, a bad answer, a timeout, or the switch off", async () => {
    const store = makeStore();
    const text = "Please fix the flaky upload test";
    const ids = [chat(store, text), chat(store, text), chat(store, text), chat(store, text)];
    const run = async (id: string, call: () => Promise<string>, extra = {}): Promise<void> => {
      const t = new AutoTitler({ store, onTitle: () => undefined, call, ...quick, ...extra });
      t.request(id);
      await t.idle();
    };
    await run(ids[0]!, async () => Promise.reject(new Error("not signed in")));
    await run(ids[1]!, async () => "one two three four five six seven eight nine ten");
    await run(ids[2]!, () => new Promise<string>(() => undefined), { timeoutMs: 20 });
    const off = vi.fn(async () => "Never Used");
    await run(ids[3]!, off, { modelEnabled: () => false });
    for (const id of ids) expect(store.getSession(id)!.title).toBe("Fix the Flaky Upload Test");
    expect(off).not.toHaveBeenCalled();
  });
});

function work(store: NativeStore, id: string, tools: number): void {
  for (let i = 0; i < tools; i++) {
    store.appendMessage(id, "agent", "assistant", {
      message: { content: [{ type: "tool_use", id: `t${i}`, name: "Edit", input: {} }] },
    });
  }
  store.appendMessage(id, "agent", "assistant", {
    message: { content: [{ type: "text", text: "Fixed the Zoom review issues." }] },
  });
}

describe("AutoTitler retitling", () => {
  const model = (text: string) => vi.fn(async (input: { prompt: string }) => (input.prompt ? text : text));

  it("retitles once after the first finished turn with real tool work, in 3-6 plain words", async () => {
    const store = makeStore();
    const id = chat(store, "can you look at the zoom stuff", undefined);
    store.setAutoTitle(id, "Look at the Zoom Stuff");
    const call = model("Zoom Marketplace review fixes");
    const onTitle = vi.fn();
    const t = new AutoTitler({ store, onTitle, call, ...quick });
    work(store, id, 1);
    t.turnFinished(id);
    await t.idle();
    expect(call).not.toHaveBeenCalled();
    work(store, id, 3);
    t.turnFinished(id);
    await t.idle();
    expect(store.getSession(id)).toMatchObject({ title: "Zoom Marketplace review fixes", titleAuto: true });
    expect(onTitle).toHaveBeenCalledWith(id, "Zoom Marketplace review fixes");
    expect(call.mock.calls[0]![0].prompt).toContain("Fixed the Zoom review issues");
    t.turnFinished(id);
    await t.idle();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("looks again at Task done, once, and keeps the title when the scope has not shifted", async () => {
    const store = makeStore();
    const id = chat(store, "can you look at the zoom stuff");
    store.setAutoTitle(id, "Zoom Review Fixes");
    const same = model("Zoom Review Fixes");
    const t = new AutoTitler({ store, onTitle: () => undefined, call: same, ...quick });
    t.taskDone(id);
    await t.idle();
    expect(store.getSession(id)!.title).toBe("Zoom Review Fixes");
    const shifted = new AutoTitler({
      store,
      onTitle: () => undefined,
      call: model("Zoom Listing And Pricing"),
      ...quick,
    });
    shifted.taskDone(id);
    await shifted.idle();
    expect(store.getSession(id)!.title).toBe("Zoom Review Fixes");
  });

  it("never overwrites a title the person set, even one set during the call", async () => {
    const store = makeStore();
    const mine = chat(store, "do the thing", "My name for it");
    const racing = chat(store, "do the other thing");
    store.setAutoTitle(racing, "Do the Other Thing");
    work(store, mine, 4);
    work(store, racing, 4);
    const call = vi.fn(async () => {
      store.setTitle(racing, "Typed meanwhile");
      return "Model Title";
    });
    const t = new AutoTitler({ store, onTitle: () => undefined, call, ...quick });
    t.turnFinished(mine);
    t.turnFinished(racing);
    t.taskDone(mine);
    await t.idle();
    expect(store.getSession(mine)!.title).toBe("My name for it");
    expect(store.getSession(racing)).toMatchObject({ title: "Typed meanwhile", titleAuto: false });
  });

  it("backfills weak titles once, capped, never a person's and never a good one", async () => {
    const store = makeStore();
    const weak: string[] = [];
    for (let i = 0; i < 14; i++) weak.push(chat(store, `Task ${i} please go through everything carefully`, "New chat"));
    // older chats never recorded who named them: put "New chat" back without title_auto
    rawDbForTests(store).prepare("UPDATE sessions SET title_auto=NULL").run();
    const mine = chat(store, "x y", "New chat");
    store.setTitle(mine, "New chat");
    const good = chat(store, "Please fix the login redirect", "Login redirect bug");
    rawDbForTests(store).prepare("UPDATE sessions SET title_auto=NULL WHERE id=?").run(good);
    const call = model("Tidy Task Summary");
    const t = new AutoTitler({ store, onTitle: () => undefined, call, ...quick });
    const first = t.backfillWeak();
    await t.idle();
    expect(first).toHaveLength(12);
    expect(first).not.toContain(mine);
    expect(first).not.toContain(good);
    expect(call).toHaveBeenCalledTimes(12);
    const second = t.backfillWeak();
    await t.idle();
    expect(second).toHaveLength(2);
    expect(t.backfillWeak()).toEqual([]);
    expect(store.getSession(good)!.title).toBe("Login redirect bug");
    expect(weak.length).toBe(14);
  });
});
