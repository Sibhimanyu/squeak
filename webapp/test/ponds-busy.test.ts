// A busy relay (503 busy, 429) is never "signed out": the Ponds list keeps every Pond it was told about, a Pond that cannot be
// read shows its connecting line, and a first read that fails is tried again on its own. Only a clean 401 signs out.
import { describe, expect, it, vi } from "vitest";
import { createMemoryVault } from "../src/device/vault.js";
import { createDevice } from "../src/pond/device.js";
import { createRelay } from "../src/relay/client.js";
import { createPondsStore, connectingLine } from "../src/state/ponds-store.js";
import { ASHA, CONFIG, memoryStore, TOKEN } from "./helpers.js";
import { makePond, newWorld, until } from "./harness.js";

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

  it("a clean 401 still signs out", async () => {
    const { store, signedOut, world } = setup(() => false);
    world.state.accounts = {};
    store.start();
    await until(() => store.state().status === "signed-out", "sign-out");
    expect(signedOut).toHaveBeenCalledOnce();
    store.stop();
  });
});
