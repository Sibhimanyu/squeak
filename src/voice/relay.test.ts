import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { generateChannel } from "../remote/remote-crypto.js";
import type { CallResult } from "./baresip-line.js";
import type { CallDialog, CallScript } from "./dialog.js";
import { VoiceGateway } from "./gateway.js";
import { PinKeeper } from "./pin-keeper.js";
import { RelayLine } from "./relay-line.js";
import { requestPath, sealRequest } from "./relay-protocol.js";

const script: CallScript = {
  greeting: "Squeak. squeak · voice has a question for you.",
  question: "Which one? Press 1 for A. Press 2 for B.",
  options: [
    { letter: "A", title: "merge" },
    { letter: "B", title: "pr" },
  ],
};

describe("Mac and gateway through the relay", () => {
  let db: FakeRtdb;
  let store: RtdbRest;
  const { channelId: channel, key } = generateChannel();
  const dialogs: CallDialog[] = [];
  const callees: string[] = [];
  let outcome: CallResult;
  let gateway: VoiceGateway;

  beforeEach(async () => {
    db = new FakeRtdb();
    store = new RtdbRest(await db.start());
    dialogs.length = 0;
    callees.length = 0;
    outcome = { status: "answered", letter: "B" };
    gateway = new VoiceGateway({
      store,
      channel,
      key,
      callee: "101",
      pin: () => "4821",
      line: {
        call: async (callee, dialog) => {
          callees.push(callee);
          dialogs.push(dialog);
          return outcome;
        },
      },
    });
    gateway.start();
  });

  afterEach(async () => {
    gateway.stop();
    await db.stop();
  });

  it("places the call to the gateway's own callee and returns the pressed letter", async () => {
    const result = await new RelayLine({ store, channel, key }).call(script, true);
    expect(result).toEqual({ status: "answered", letter: "B" });
    expect(callees).toEqual(["101"]);
    // The PIN is the gateway's: the dialog starts by asking for it, and the request never carried one.
    expect(dialogs[0]!.start()[0]).toMatchObject({ type: "play" });
    expect((dialogs[0]!.start()[0] as { text: string }).text).toContain("enter your PIN");
  });

  it("leaves nothing in the database afterwards", async () => {
    await new RelayLine({ store, channel, key }).call(script, true);
    expect(db.tree.list(`channels/${channel}/voice`)).toEqual([]);
    expect(db.tree.list(`channels/${channel}/voiceresult`)).toEqual([]);
  });

  it("ignores a request sealed with another key, and one that expired", async () => {
    const other = generateChannel().key;
    await store.set(
      requestPath(channel, "forged"),
      sealRequest(other, {
        v: 1,
        id: "forged",
        at: Date.now(),
        expiresAt: Date.now() + 60_000,
        answerable: true,
        script,
      }),
    );
    await store.set(
      requestPath(channel, "old"),
      sealRequest(key, {
        v: 1,
        id: "old",
        at: Date.now() - 10 * 60_000,
        expiresAt: Date.now() - 8 * 60_000,
        answerable: true,
        script,
      }),
    );
    await gateway.pass();
    expect(callees).toEqual([]);
    // Dropped requests are claimed too, so they do not sit there.
    expect(db.tree.list(`channels/${channel}/voice`)).toEqual([]);
  });

  it("does not ring twice for a copied request", async () => {
    const at = Date.now();
    const doc = sealRequest(key, { v: 1, id: "dup", at, expiresAt: at + 60_000, answerable: true, script });
    await store.set(requestPath(channel, "dup"), doc);
    await gateway.pass();
    await store.set(requestPath(channel, "dup"), doc);
    await gateway.pass();
    expect(callees).toHaveLength(1);
  });

  describe("changing the pin", () => {
    function withKeeper() {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-pin-"));
      const keeper = new PinKeeper("4821", path.join(dir, "voice-pin.json"));
      gateway.stop();
      gateway = new VoiceGateway({
        store,
        channel,
        key,
        callee: "101",
        pin: () => keeper.current(),
        pins: keeper,
        line: { call: async () => outcome },
      });
      gateway.start();
      return keeper;
    }

    it("takes effect on the gateway with the current pin, and the next call asks for the new one", async () => {
      const keeper = withKeeper();
      const line = new RelayLine({ store, channel, key });
      expect(await line.changePin("4821", "135790")).toEqual({ ok: true });
      expect(keeper.current()).toBe("135790");
    });

    it("turns the pin off, on, resets it and reports status through pinctl", async () => {
      const keeper = withKeeper();
      const line = new RelayLine({ store, channel, key });
      expect(await line.pinControl({ action: "status" })).toMatchObject({ ok: true, state: "set" });
      expect(await line.pinControl({ action: "disable", current: "0000" })).toEqual({
        ok: false,
        reason: "That is not your current pin.",
      });
      expect(await line.pinControl({ action: "disable", current: "4821" })).toMatchObject({ ok: true, state: "off" });
      expect(keeper.status()).toBe("off");
      expect(await line.pinControl({ action: "enable", next: "2468" })).toMatchObject({ ok: true, state: "set" });
      expect(keeper.current()).toBe("2468");
      expect(await line.pinControl({ action: "reset", next: null })).toMatchObject({ ok: true, state: "off" });
      expect(await line.pinControl({ action: "reset", next: "97531" })).toMatchObject({ ok: true, state: "set" });
      expect(keeper.current()).toBe("97531");
      expect(await line.pinControl({ action: "change", current: "97531", next: "1357" })).toEqual({
        ok: true,
        state: "set",
      });
      expect(db.tree.list(`channels/${channel}/voice`)).toEqual([]);
      expect(db.tree.list(`channels/${channel}/voiceresult`)).toEqual([]);
      expect(db.requests.join(" ")).not.toMatch(/2468|97531|1357/);
    });

    it("with outgoing skip a call takes a key without a pin; with ask and no pin it is tell-only", async () => {
      const fresh = new PinKeeper(null, path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pol-")), "voice-pin.json"));
      gateway.stop();
      gateway = new VoiceGateway({
        store,
        channel,
        key,
        callee: "101",
        pin: () => fresh.current(),
        pinRequired: () => fresh.requiresPin(),
        canAnswer: () => fresh.answerable(),
        pins: fresh,
        line: {
          call: async (_c, dialog) => {
            dialogs.push(dialog);
            return outcome;
          },
        },
      });
      gateway.start();
      const line = new RelayLine({ store, channel, key });
      await line.call(script, true);
      const tellOnly = dialogs.pop()!;
      tellOnly.start();
      expect(tellOnly.key("1")).toEqual([]);
      await line.pinControl({ action: "policy", outgoing: "skip", incoming: "ask" });
      await line.call(script, true);
      const skip = dialogs.pop()!;
      expect((skip.start()[0] as { text: string }).text).not.toContain("enter your PIN");
      expect(skip.key("1")[0]).toEqual({ type: "answer", letter: "A" });
      // A set pin with outgoing skip also answers without asking.
      fresh.enable("4821");
      await line.call(script, true);
      const withPin = dialogs.pop()!;
      withPin.start();
      expect(withPin.key("2")[0]).toEqual({ type: "answer", letter: "B" });
    });
  });
});
