import { describe, expect, it } from "vitest";
import { routeRoomPost, type RouteCtx, type RoutePost } from "./conversation.js";

const post = (over: Partial<RoutePost>): RoutePost => ({
  authorKind: "person",
  kind: "message",
  level: "room",
  text: "thanks",
  sessionId: null,
  replyTo: null,
  ...over,
});

const duck = (id: string, name: string, over: Partial<RouteCtx["ducks"][number]> = {}) => ({
  id,
  name,
  state: "open" as const,
  currentSessionId: `s-${id}`,
  title: null,
  ...over,
});

const ctx = (over: Partial<RouteCtx> = {}): RouteCtx => ({
  ducks: [duck("pixel", "Pixel"), duck("pip", "Pip"), duck("pip-squeak", "Pip Squeak")],
  threadHolder: null,
  routedTo: () => false,
  isWorkLike: () => false,
  ...over,
});

const nobody = { to: null, why: "none" };

describe("routeRoomPost", () => {
  it("a person's reply to a plan card goes to the card's holder", async () => {
    const r = await routeRoomPost(post({ replyTo: "card1", text: "looks good" }), ctx({ threadHolder: "pixel" }));
    expect(r).toEqual({ to: "pixel", why: "thread" });
  });

  it("a Duck's reply in a thread wakes nobody", async () => {
    const r = await routeRoomPost(
      post({ authorKind: "agent", replyTo: "card1", text: "ok" }),
      ctx({ threadHolder: "pixel" }),
    );
    expect(r).toEqual(nobody);
  });

  it("a reply to a card with no holder falls through to the other rules", async () => {
    const r = await routeRoomPost(post({ replyTo: "card1", text: "@Pixel look" }), ctx());
    expect(r).toEqual({ to: "pixel", why: "mention" });
  });

  it("thread beats mention", async () => {
    const r = await routeRoomPost(post({ replyTo: "c", text: "@Pip look" }), ctx({ threadHolder: "pixel" }));
    expect(r).toEqual({ to: "pixel", why: "thread" });
  });

  it("@Pixel look goes to Pixel", async () => {
    expect(await routeRoomPost(post({ text: "@Pixel look" }), ctx())).toEqual({ to: "pixel", why: "mention" });
  });

  it("the longest name wins", async () => {
    expect(await routeRoomPost(post({ text: "@Pip Squeak look" }), ctx())).toEqual({
      to: "pip-squeak",
      why: "mention",
    });
  });

  it("a Duck never mentions its own chat", async () => {
    const r = await routeRoomPost(post({ authorKind: "agent", sessionId: "s-pixel", text: "@Pixel hi" }), ctx());
    expect(r).toEqual(nobody);
  });

  it("a mention already routed as that Duck's Task is not a second nudge", async () => {
    const r = await routeRoomPost(post({ text: "@Pixel fix the login" }), ctx({ routedTo: (id) => id === "pixel" }));
    expect(r).toEqual(nobody);
  });

  it("anyone's mention gives a closed Duck work and reopens it; Squeak's own lines never do", async () => {
    const closed = ctx({ ducks: [duck("pixel", "Pixel", { state: "closed" })] });
    expect(await routeRoomPost(post({ text: "@Pixel back?" }), closed)).toEqual({
      to: "pixel",
      why: "mention",
      reopen: true,
    });
    expect(await routeRoomPost(post({ authorKind: "agent", text: "@Pixel back?" }), closed)).toEqual({
      to: "pixel",
      why: "mention",
      reopen: true,
    });
    expect(await routeRoomPost(post({ authorKind: "squeak", text: "@Pixel back?" }), closed)).toEqual(nobody);
  });

  it("an unknown @name is not a mention", async () => {
    expect(await routeRoomPost(post({ text: "@Nobody hi" }), ctx())).toEqual(nobody);
  });

  it("work-like text goes to the decider through the injected check", async () => {
    const asked: string[] = [];
    const c = ctx({
      isWorkLike: async (t) => {
        asked.push(t);
        return true;
      },
    });
    expect(await routeRoomPost(post({ text: "fix the timer drift" }), c)).toEqual({ to: "decider", why: "work" });
    expect(asked).toEqual(["fix the timer drift"]);
  });

  it("a task phrase goes to the decider without asking the model", async () => {
    const c = ctx({
      isWorkLike: () => {
        throw new Error("model must not run");
      },
    });
    expect(await routeRoomPost(post({ text: "make this a task" }), c)).toEqual({ to: "decider", why: "work" });
  });

  it("thanks goes nowhere, even when the model would say yes", async () => {
    expect(await routeRoomPost(post({ text: "thanks" }), ctx({ isWorkLike: () => true }))).toEqual(nobody);
  });

  it("a model that says no goes nowhere", async () => {
    expect(await routeRoomPost(post({ text: "what a lovely day today" }), ctx())).toEqual(nobody);
  });

  it("only a person's Room message can be work", async () => {
    const yes = ctx({ isWorkLike: () => true });
    const text = "fix the timer drift";
    expect(await routeRoomPost(post({ authorKind: "agent", text }), yes)).toEqual(nobody);
    expect(await routeRoomPost(post({ level: "agents", text }), yes)).toEqual(nobody);
    expect(await routeRoomPost(post({ kind: "plan", text }), yes)).toEqual(nobody);
  });
});
