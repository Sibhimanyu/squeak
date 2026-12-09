import { describe, expect, it, vi } from "vitest";
import { BUSY_NOTICE, createAuth, FAILED_NOTICE, UNREACHABLE_MESSAGE, type AuthState } from "../src/auth/auth.js";
import { handoffUrl, readToken } from "../src/auth/session.js";
import { createRelay, ACCOUNT_HEADER } from "../src/relay/client.js";
import { createFakeRelay } from "./fake-relay.js";
import { ASHA, CONFIG, memoryStore, storedToken, TOKEN } from "./helpers.js";
import { createMemoryVault } from "../src/device/vault.js";
import { createDevice } from "../src/pond/device.js";
import { createPondsStore, connectingLine } from "../src/state/ponds-store.js";
import { makePond, newWorld, until } from "./harness.js";

const setup = (stored: Record<string, string>, relay: Parameters<typeof createFakeRelay>[0] = {}) => {
  const fake = createFakeRelay({ accounts: { [TOKEN]: ASHA }, ...relay });
  const storage = memoryStore(stored);
  const visited: string[] = [];
  const auth = createAuth({
    config: CONFIG,
    relay: createRelay(CONFIG.relayBase, fake.fetch),
    storage,
    navigate: (url) => visited.push(url),
  });
  const seen: AuthState["status"][] = [];
  auth.subscribe((s) => seen.push(s.status));
  return { auth, fake, storage, visited, seen };
};

describe("sign-in flow", () => {
  it("signs in with a kept token, sent as x-squeak-account with no cookie", async () => {
    const { auth, fake, seen } = setup(storedToken());
    await auth.start();
    expect(auth.state()).toEqual({ status: "signed-in", account: ASHA, token: TOKEN });
    expect(seen).toEqual(["checking", "signed-in"]);
    expect(fake.state.requests.map((r) => [r.url, r.account, r.credentials])).toEqual([
      [`${CONFIG.relayBase}/me`, TOKEN, "omit"],
    ]);
  });

  it("forgets a token the relay refuses (401) and is signed out, not failed", async () => {
    const { auth, storage } = setup(storedToken(), { accounts: {} });
    await auth.start();
    expect(auth.state()).toEqual({ status: "signed-out" });
    expect(readToken(storage)).toBeNull();
  });

  it.each(["down", "broken"] as const)(
    "a relay that is %s is one sentence and Try again, keeping the token",
    async (mode) => {
      const { auth, fake, storage } = setup(storedToken(), { mode });
      await auth.start();
      expect(auth.state()).toEqual({ status: "failed", message: UNREACHABLE_MESSAGE });
      expect(readToken(storage)).toBe(TOKEN);
      // Try again is start() again, and a relay that is back signs in.
      fake.state.mode = "up";
      await auth.start();
      expect(auth.state().status).toBe("signed-in");
    },
  );

  it("an older answer never overwrites a newer one", async () => {
    const { auth, fake } = setup(storedToken());
    const first = auth.start();
    fake.state.accounts = {};
    const second = auth.start();
    await Promise.all([first, second]);
    expect(auth.state().status).toBe("signed-out");
  });

  it("Continue with a provider remembers where you were and goes to hosted login", () => {
    const { auth, storage, visited } = setup({});
    auth.signIn("google", "/join/K7P4QD");
    expect(storage.data.get("squeak-return-to")).toBe("/join/K7P4QD");
    expect(visited).toEqual([handoffUrl(CONFIG, "google")]);
    const url = new URL(visited[0] ?? "");
    expect(url.origin + url.pathname).toBe(`${CONFIG.relayBase}/account/handoff`);
    expect(url.searchParams.get("return")).toBe("https://app.example.test/");
  });

  it("refuses a return target that is not an in-app path", () => {
    const { auth, storage } = setup({});
    auth.signIn("zoho", "https://evil.example/");
    expect(storage.data.has("squeak-return-to")).toBe(false);
  });
});

describe("a handoff note and a busy relay", () => {
  it.each([
    ["busy", BUSY_NOTICE],
    ["failed", FAILED_NOTICE],
  ] as const)("%s: signed out with one sentence, no redirect, shown once", async (word, sentence) => {
    const { auth, visited, fake } = setup({ "squeak-signin-note": word });
    await auth.start();
    expect(auth.state()).toEqual({ status: "signed-out", notice: sentence });
    expect(visited).toEqual([]);
    expect(fake.state.requests).toHaveLength(0);
    await auth.start();
    expect(auth.state()).toEqual({ status: "signed-out" });
  });

  it("a relay that answers 503 busy keeps the session: failed, token kept, never signed out", async () => {
    const { auth, fake, storage } = setup(storedToken(), { mode: "busy" });
    await auth.start();
    expect(auth.state()).toEqual({ status: "failed", message: UNREACHABLE_MESSAGE });
    expect(readToken(storage)).toBe(TOKEN);
    fake.state.mode = "up";
    await auth.start();
    expect(auth.state().status).toBe("signed-in");
  });
});

describe("a busy relay", () => {
  // A busy relay (503 busy, 429) is never "signed out": the Ponds list keeps every Pond it was told about, a Pond that cannot be
  // read shows its connecting line, and a first read that fails is tried again on its own. Only a clean 401 signs out.

  function setup(busy: (url: string) => boolean) {
    const world = newWorld();
    const a = makePond(world.state, { pondId: "p-a", name: "alpha", role: "member", at: Date.now() - 1000 });
    const b = makePond(world.state, { pondId: "p-b", name: "beta", role: "owner", at: Date.now() - 2000 });
    world.state.overviews[TOKEN] = { invitations: [], ponds: [a.summary, b.summary] };
    const calls: string[] = [];
    const fetchFn = async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (busy(url)) return new Response(JSON.stringify({ error: "busy" }), { status: 503 });
      return world.fetch(url, init);
    };
    const relay = createRelay(CONFIG.relayBase, fetchFn);
    const signedOut = vi.fn();
    const store = createPondsStore({
      relay,
      token: TOKEN,
      liveBase: null,
      device: createDevice({ relay, token: TOKEN, userId: ASHA.userId, vault: createMemoryVault() }),
      seen: memoryStore(),
      onSignedOut: signedOut,
      retryMs: 60,
    });
    return { store, signedOut, calls, world };
  }

  describe("a busy relay", () => {
    it("keeps every listed Pond, with its connecting line, when device registration and feeds answer 503", async () => {
      const { store, signedOut } = setup((u) => u.includes("/account/devices") || u.includes("/changes"));
      store.start();
      await until(() => store.state().status === "ready", "the list");
      await until(() => Object.keys(store.state().derived).length === 2, "both Ponds derived");
      expect(store.state().overview.ponds.map((p) => p.pondId)).toEqual(["p-a", "p-b"]);
      expect(store.state().derived["p-a"]?.line).toBe(connectingLine("Sibhi"));
      expect(store.state().derived["p-b"]?.line).toBe(connectingLine("Asha"));
      expect(signedOut).not.toHaveBeenCalled();
      store.stop();
    });

    it("a first overview read that answers 503 is failed, not signed out, and is tried again on its own", async () => {
      let overviewBusy = true;
      const { store, signedOut } = setup((u) => overviewBusy && u.endsWith("/account/overview"));
      store.start();
      await until(() => store.state().status === "failed", "a failed first read");
      expect(signedOut).not.toHaveBeenCalled();
      overviewBusy = false;
      await until(() => store.state().status === "ready", "the retry");
      expect(store.state().overview.ponds).toHaveLength(2);
      store.stop();
    });
  });
});

describe("relay respond", () => {
  // Join and Decline on an invitation: the exact calls the web makes (#141). The same route the daemon uses.

  interface Call {
    url: string;
    method: string | undefined;
    account: string | undefined;
  }

  function relayAnswering(status: number, body?: unknown): { relay: ReturnType<typeof createRelay>; calls: Call[] } {
    const calls: Call[] = [];
    const relay = createRelay("https://relay.test/", async (url, init) => {
      calls.push({
        url,
        method: init?.method,
        account: (init?.headers as Record<string, string> | undefined)?.[ACCOUNT_HEADER],
      });
      return new Response(body === undefined ? null : JSON.stringify(body), { status });
    });
    return { relay, calls };
  }

  describe("relay.respond: POST /account/invitations/<id>/join|decline", () => {
    it("join posts to the join route with the account token and returns the Pond", async () => {
      const { relay, calls } = relayAnswering(200, { pondId: "pond-1" });
      expect(await relay.respond("tok", "inv 1", "join")).toEqual({ status: "ok", pondId: "pond-1" });
      expect(calls).toEqual([
        { url: "https://relay.test/account/invitations/inv%201/join", method: "POST", account: "tok" },
      ]);
    });

    it("a 401 signs out and any other status fails", async () => {
      expect(await relayAnswering(401).relay.respond("tok", "i", "join")).toEqual({ status: "unauthorized" });
      expect(await relayAnswering(500).relay.respond("tok", "i", "decline")).toEqual({ status: "failed" });
    });
  });
});
