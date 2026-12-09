import { describe, expect, it } from "vitest";
import { prepareAddress } from "../src/boot.js";
import { parentRoute, type Route, type RouterWindow } from "../src/router.js";
import { memoryStore, TOKEN, FAR_FUTURE } from "./helpers.js";

const fakeWindow = (hash = "", pathname = "/"): RouterWindow & { fire(): void; history: { log: string[] } } => {
  const listeners = new Set<() => void>();
  const log: string[] = [];
  const win = {
    location: { hash, pathname, search: "" },
    history: {
      log,
      pushState: (_s: unknown, _t: string, url: string) => {
        win.location.hash = url.slice(url.indexOf("#"));
        log.push(`push ${url}`);
      },
      replaceState: (_s: unknown, _t: string, url: string) => {
        win.location.hash = url.slice(url.indexOf("#"));
        log.push(`replace ${url}`);
      },
    },
    addEventListener: (_: string, l: () => void) => void listeners.add(l),
    removeEventListener: (_: string, l: () => void) => void listeners.delete(l),
    fire: () => listeners.forEach((l) => l()),
  };
  return win as never;
};

describe("router skeleton: Ponds, Pond (Room | Ducks), Duck", () => {
  it("Back goes Duck, then the Pond's Ducks, then Ponds", () => {
    const duck: Route = { name: "duck", pondId: "p1", duckId: "d9" };
    const pond = parentRoute(duck);
    expect(pond).toEqual({ name: "pond", pondId: "p1", tab: "ducks" });
    expect(parentRoute(pond!)).toEqual({ name: "ponds" });
    expect(parentRoute({ name: "ponds" })).toBeNull();
  });
});

describe("prepareAddress", () => {
  it("opens the emailed invite link (/invite?code=id) as the invite route and drops the query", () => {
    const win = fakeWindow("", "/invite");
    win.location.search = "?code=K7P4QD";
    expect(prepareAddress(win, memoryStore())).toEqual({ name: "invite", code: "K7P4QD" });
    expect(win.history.log).toEqual(["replace /#/invite/K7P4QD"]);
  });

  it("an invite link without a usable code opens the Pond list", () => {
    const none = fakeWindow("", "/invite");
    expect(prepareAddress(none, memoryStore())).toEqual({ name: "ponds" });
    const odd = fakeWindow("", "/invite");
    odd.location.search = "?code=a/b";
    expect(prepareAddress(odd, memoryStore())).toEqual({ name: "ponds" });
  });

  it("refuses a join code that is not a plain id", () => {
    expect(prepareAddress(fakeWindow("#a/b", "/join"), memoryStore())).toEqual({ name: "ponds" });
  });

  it("back from hosted login: keeps the token, clears the fragment and returns to where you were", () => {
    const store = memoryStore({ "squeak-return-to": "/ponds/p1/ducks/d9" });
    const win = fakeWindow(`#squeak-token=${TOKEN}&exp=${FAR_FUTURE}`);
    expect(prepareAddress(win, store)).toEqual({ name: "duck", pondId: "p1", duckId: "d9" });
    expect(win.location.hash).toBe("#/ponds/p1/ducks/d9");
    expect(store.getItem("squeak-account-token")).toContain(TOKEN);
    expect(store.getItem("squeak-return-to")).toBeNull();
  });

  it("back from hosted login with nowhere remembered lands on the Pond list", () => {
    const win = fakeWindow(`#squeak-token=${TOKEN}&exp=${FAR_FUTURE}`);
    expect(prepareAddress(win, memoryStore())).toEqual({ name: "ponds" });
  });
});
