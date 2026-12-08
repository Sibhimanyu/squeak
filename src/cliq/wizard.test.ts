import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { readEnvValues } from "../squeak/channels-setup.js";
import { forgetSecrets } from "../utils/log-redact.js";
import { signCliqBox, type CliqInboxRecord } from "./inbox.js";
import type { MirrorBindingView, MirrorOutcome, MirrorView } from "./mirror-setup.js";
import { CLIQ_INCOMING_VERSION, cliqHandlerBlocks, cliqMirrorHandlerBlocks, type RelaySettings } from "./setup.js";
import { CliqWizard, hostFromCloudUrl, pieceOf, type WizardView } from "./wizard.js";

const SECRET = "s".repeat(64);
const RELAY: RelaySettings = {
  projectId: "p",
  relayId: "relay1",
  secret: SECRET,
  databaseUrl: "https://example.firebaseio.com",
  catalyst: null,
};
const FIXTURES = path.join(process.cwd(), "macos/Tests/SqueakMacCoreTests/Fixtures/cliq-wizard");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  forgetSecrets();
  vi.restoreAllMocks();
});

function record(extra: Partial<CliqInboxRecord> & { kind: CliqInboxRecord["kind"] }): CliqInboxRecord {
  return { id: "r", arg: "", msgid: null, body: "", userId: "", sentAt: 1, ...extra };
}

function harness(
  opts: { env?: string; relay?: boolean; bindings?: MirrorBindingView[]; ponds?: MirrorView["ponds"] } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cliq-wizard-"));
  dirs.push(dir);
  const envPath = path.join(dir, ".env");
  fs.writeFileSync(envPath, opts.env ?? "SQUEAK_CLIQ_RELAY_ID=relay1\nSQUEAK_CLIQ_RELAY_SECRET=" + SECRET + "\n");
  const clock = { t: Date.parse("2026-12-08T10:00:00Z") };
  const restart = vi.fn();
  const bound: string[] = [];
  const hello = vi.fn(async () => false);
  const posts: Array<{ url: string; body: string }> = [];
  const mirror: MirrorView = {
    steps: [],
    connection: { name: "squeakmirror", scopes: [] },
    bindings: opts.bindings ?? [],
    ponds: opts.ponds ?? [],
    mirrorRunning: true,
  };
  const wizard = new CliqWizard({
    envPath,
    supportDir: dir,
    handlers: {
      relaySettings: () => (opts.relay === false ? null : RELAY),
      ensure: async () => undefined,
      regenerate: async () => ({ ok: true, needsRelayDeploy: false, restart: true }),
      view: () => ({ blocks: [], relayReady: true, inbox: "firebase" }),
    },
    mirrorSetup: {
      view: async () => mirror,
      bind: async (pondId: string): Promise<MirrorOutcome> => {
        bound.push(pondId);
        return { ok: true, message: "made", channelName: "squeak-x", chatId: "CT_1" };
      },
      unbind: async (pondId: string): Promise<MirrorOutcome> => {
        bound.push(`un:${pondId}`);
        return { ok: true, message: "stopped" };
      },
      check: async () => ({ at: "", ok: true, message: "" }),
      hello,
      legacyEvidence: () => ({ checkOk: false }),
    },
    linked: { view: async () => ({ enabled: true, links: [], history: [] }) },
    cloudUrl: () => "https://x.development.catalystserverless.in/server/squeak_relay",
    restart,
    now: () => clock.t,
    fetch: (async (url: string | URL, init?: RequestInit) => {
      posts.push({ url: String(url), body: String(init?.body ?? "") });
      return new Response(JSON.stringify({ message_details: { u1: { message_id: "1700_55" } } }), { status: 200 });
    }) as typeof fetch,
  });
  return { wizard, dir, envPath, clock, restart, bound, hello, posts, mirror };
}

const HI = record({
  kind: "message",
  src: "message",
  body: "hi",
  userId: "u-42",
  name: "Ada",
  lastName: "L",
  email: "ada@example.com",
  orgId: "60001",
});

describe("which piece wrote a record", () => {
  it("uses the piece's own src, else the record's kind (handlers pasted before src existed)", () => {
    expect(pieceOf({ kind: "message" })).toBe("message");
    expect(pieceOf({ kind: "button" })).toBe("button");
    expect(pieceOf({ kind: "reply" })).toBe("reply");
    expect(pieceOf({ kind: "room" })).toBe("participation");
    expect(pieceOf({ kind: "joined" })).toBe("participation");
    expect(pieceOf({ kind: "result", src: "incoming" })).toBe("incoming");
    expect(pieceOf({ kind: "result" })).toBeNull();
    expect(pieceOf({ kind: "unknown", src: "squeakbutton" })).toBe("button");
  });

  it("guesses the data centre from the Mac's cloud address", () => {
    expect(hostFromCloudUrl("https://a.catalystserverless.in/server/x")).toBe("cliq.zoho.in");
    expect(hostFromCloudUrl("https://a.catalystserverless.com/server/x")).toBe("cliq.zoho.com");
    expect(hostFromCloudUrl("https://a.catalystserverless.com.au/x")).toBe("cliq.zoho.com.au");
    expect(hostFromCloudUrl(null)).toBeNull();
  });
});

describe("the generated Deluge", () => {
  const code = cliqHandlerBlocks(RELAY);
  const mirror = cliqMirrorHandlerBlocks(RELAY, {
    bot: "squeak",
    connection: "squeakmirror",
    cliqHost: "cliq.zoho.in",
  });

  it("makes each piece name itself in what it sends", () => {
    expect(code.message).toContain('record.put("src","message")');
    expect(code.squeakbutton).toContain('record.put("src","squeakbutton")');
    expect(code.squeakreply).toContain('record.put("src","squeakreply")');
    expect(mirror.participation.match(/record\.put\("src","participation"\)/g)).toHaveLength(2);
    expect(mirror.incoming).toContain('record.put("src","incoming")');
    expect(mirror.incoming).toContain(`record.put("v",${CLIQ_INCOMING_VERSION})`);
  });

  it("carries who spoke, guarded, in the Message handler", () => {
    expect(code.message).toContain('if(user.get("email") != null)');
    expect(code.message).toContain('record.put("email",user.get("email"))');
    expect(code.message).toContain('record.put("lastname",user.get("last_name"))');
  });

  it("has no stray block after the card and line posts, and balanced braces", () => {
    for (const text of [mirror.incoming, mirror.participation, code.message]) {
      expect(text.split("{").length).toBe(text.split("}").length);
    }
    expect(mirror.incoming).not.toMatch(/}\n\tmsg\.put/);
  });
});

describe("hearing the pieces", () => {
  it("ticks a piece by its src, and an old piece by its kind", () => {
    const h = harness();
    h.wizard.observe(record({ kind: "button", arg: "approve", userId: "u" }));
    h.wizard.observe(record({ kind: "reply", src: "squeakreply", userId: "u" }));
    h.wizard.observe(record({ kind: "joined", userId: "u" }));
    h.wizard.observe(record({ kind: "result", src: "incoming", v: CLIQ_INCOMING_VERSION }));
    h.wizard.observe(record({ kind: "result" }));
    const state = JSON.parse(fs.readFileSync(path.join(h.dir, "cliq-wizard.json"), "utf8")) as {
      heard: Record<string, string>;
    };
    expect(Object.keys(state.heard).sort()).toEqual(["button", "incoming", "participation", "reply"]);
  });

  it("shows heard and not heard per piece, in Cliq's order, and unlocks the code step when the four that can be heard now are (the Participation handler waits for a channel)", async () => {
    const h = harness({
      env:
        "SQUEAK_CLIQ_RELAY_ID=relay1\nSQUEAK_CLIQ_RELAY_SECRET=" +
        SECRET +
        "\nSQUEAK_CLIQ_WEBHOOK_URL=https://cliq.zoho.in/api/v2/bots/squeak/message?zapikey=KEY12345\n",
    });
    h.hello.mockResolvedValue(false);
    let view = await h.wizard.view();
    expect(view.pieces.map((p) => p.id)).toEqual(["message", "participation", "incoming", "button", "reply"]);
    expect(view.pieces.every((p) => !p.heard && p.heardAt === null)).toBe(true);
    expect(view.pieces.every((p) => p.code.length > 50 && p.where.length > 5)).toBe(true);
    expect(view.step).toBe("code");
    expect(view.steps.find((s) => s.id === "code")!.done).toBe(false);
    h.wizard.observe(record({ kind: "result", src: "incoming", v: CLIQ_INCOMING_VERSION }));
    h.wizard.observe(record({ kind: "button", src: "squeakbutton", userId: "u" }));
    view = await h.wizard.view();
    expect(view.pieces.filter((p) => p.heard).map((p) => p.id)).toEqual(["incoming", "button"]);
    h.wizard.observe(record({ kind: "message", userId: "u", src: "message" }));
    h.wizard.observe(record({ kind: "reply", userId: "u" }));
    view = await h.wizard.view();
    // Message, incoming, button and reply are heard; the Participation handler is not, and does not hold the step.
    expect(view.pieces.find((p) => p.id === "participation")!.heard).toBe(false);
    expect(view.steps.find((s) => s.id === "code")!.done).toBe(true);
    expect(view.step).toBe("hi");
    // It becomes heard from the first joined or room record, whenever that comes.
    h.wizard.observe(record({ kind: "room", userId: "u" }));
    view = await h.wizard.view();
    expect(view.pieces.find((p) => p.id === "participation")!.heard).toBe(true);
  });

  it("each of the four still holds the step while it is missing", async () => {
    for (const missing of ["message", "incoming", "button", "reply"] as const) {
      const h = harness({
        env:
          "SQUEAK_CLIQ_RELAY_ID=relay1\nSQUEAK_CLIQ_RELAY_SECRET=" +
          SECRET +
          "\nSQUEAK_CLIQ_WEBHOOK_URL=https://cliq.zoho.in/api/v2/bots/squeak/message?zapikey=KEY12345\n",
      });
      const all: Record<string, CliqInboxRecord> = {
        message: record({ kind: "message", userId: "u", src: "message" }),
        incoming: record({ kind: "result", src: "incoming", v: CLIQ_INCOMING_VERSION }),
        button: record({ kind: "button", userId: "u" }),
        reply: record({ kind: "reply", userId: "u" }),
      };
      for (const [id, r] of Object.entries(all)) if (id !== missing) h.wizard.observe(r);
      expect((await h.wizard.view()).step).toBe("code");
    }
  });

  it("asks the Incoming Webhook handler to say hello while the code step is open, and sends the test card once the Message handler is heard", async () => {
    const h = harness({
      env:
        "SQUEAK_CLIQ_RELAY_ID=relay1\nSQUEAK_CLIQ_RELAY_SECRET=" +
        SECRET +
        "\nSQUEAK_CLIQ_WEBHOOK_URL=https://cliq.zoho.in/api/v2/bots/squeak/message?zapikey=KEY12345\n",
    });
    h.hello.mockResolvedValue(true);
    await h.wizard.view();
    await vi.waitFor(() => expect(h.hello).toHaveBeenCalledTimes(1));
    await h.wizard.view();
    expect(h.hello).toHaveBeenCalledTimes(1); // throttled
    h.wizard.observe(HI);
    await h.wizard.view();
    await vi.waitFor(() => expect(h.posts).toHaveLength(1));
    const card = JSON.parse(h.posts[0]!.body) as { buttons: Array<{ label: string; key: string }> };
    expect(card.buttons.map((b) => b.key)).toEqual(["setup-test", "reply"]);
    await h.wizard.view();
    expect(h.posts).toHaveLength(1); // not again within the window
    // The test taps are setup's own: they are consumed, never run as cards.
    expect(h.wizard.observe(record({ kind: "button", arg: "setup-test", userId: "u-42" }))).toBe(true);
  });
});

describe("saying hi", () => {
  it("shows who said hi, from the signed record, and asks before trusting it", async () => {
    const h = harness();
    expect(h.wizard.observe(HI)).toBe(true);
    const view = await h.wizard.view();
    expect(view.heardOwner).toMatchObject({
      name: "Ada L",
      email: "ada@example.com",
      org: "example.com",
      cliqUserId: "u-42",
    });
    expect(view.owner).toBeNull();
    expect(readEnvValues(h.envPath).SQUEAK_CLIQ_OWNER_ID).toBeUndefined();
  });

  it("Yes saves the id and email from the heard record and restarts; the id is never taken from the request", async () => {
    const h = harness();
    h.wizard.observe(HI);
    const view = await h.wizard.owner({ confirm: true, cliqUserId: "attacker", email: "x@y.z" });
    const env = readEnvValues(h.envPath);
    expect(env.SQUEAK_CLIQ_OWNER_ID).toBe("u-42");
    expect(env.SQUEAK_CLIQ_OWNER_EMAIL).toBe("ada@example.com");
    expect(h.restart).toHaveBeenCalledTimes(1);
    expect(view.busy).toBe("Restarting the Squeak service…");
    expect(view.owner).toMatchObject({ name: "Ada L", email: "ada@example.com", cliqUserId: "u-42" });
    expect(view.heardOwner).toBeNull();
  });

  it("Not me forgets the heard person and saves nothing", async () => {
    const h = harness();
    h.wizard.observe(HI);
    const view = await h.wizard.owner({ confirm: false });
    expect(view.heardOwner).toBeNull();
    expect(readEnvValues(h.envPath).SQUEAK_CLIQ_OWNER_ID).toBeUndefined();
    expect(h.restart).not.toHaveBeenCalled();
  });

  it("refuses to confirm nobody, and a hi that came without an email (an old Message handler)", async () => {
    const h = harness();
    expect((await h.wizard.owner({ confirm: true })).error).toMatch(/not heard anyone/);
    const { email: _email, ...noEmail } = HI;
    void _email;
    h.wizard.observe(noEmail);
    const view = await h.wizard.owner({ confirm: true });
    expect(view.error).toMatch(/Paste the Message handler again/);
    expect(readEnvValues(h.envPath).SQUEAK_CLIQ_OWNER_ID).toBeUndefined();
  });

  it("does not take anyone's hi once an owner is set, and leaves their messages to the owner paths", async () => {
    const h = harness({
      env:
        "SQUEAK_CLIQ_RELAY_ID=relay1\nSQUEAK_CLIQ_RELAY_SECRET=" +
        SECRET +
        "\nSQUEAK_CLIQ_OWNER_ID=o1\nSQUEAK_CLIQ_OWNER_EMAIL=owner@example.com\nSQUEAK_CLIQ_WEBHOOK_URL=https://cliq.zoho.in/api/v2/bots/squeak/message?zapikey=KEY12345\n",
    });
    expect(h.wizard.observe(HI)).toBe(false);
    expect((await h.wizard.view()).heardOwner).toBeNull();
  });
});

describe("the steps", () => {
  it("starts at Start, and each action moves the first undone step on", async () => {
    const h = harness({ env: "" });
    let view = await h.wizard.view();
    expect(view.step).toBe("start");
    expect(view.steps.map((s) => s.id)).toEqual(["start", "bot", "key", "code", "hi", "ponds", "connected"]);
    expect(view.steps.find((s) => s.id === "ponds")!.optional).toBe(true);
    expect(view.cliqHost).toBe("cliq.zoho.in"); // guessed from the Mac's cloud
    view = await h.wizard.host({ cliqHost: "cliq.zoho.eu" });
    expect(view.cliqHost).toBe("cliq.zoho.eu");
    expect(view.step).toBe("bot");
    view = await h.wizard.bot({ uniqueName: "Squeak2" });
    expect(view.bot.uniqueName).toBe("squeak2");
    expect(view.step).toBe("key");
  });

  it("refuses a data centre or bot name it does not know", async () => {
    const h = harness({ env: "" });
    expect((await h.wizard.host({ cliqHost: "cliq.evil.io" })).error).toMatch(/data centres/);
    expect((await h.wizard.bot({ uniqueName: "bad name!" })).error).toMatch(/lowercase letters and digits/);
    expect((await h.wizard.view()).step).toBe("start");
  });

  it("builds the webhook address from the host and the bot's unique name; only the token is pasted", async () => {
    const h = harness({ env: "SQUEAK_CLIQ_RELAY_ID=relay1\nSQUEAK_CLIQ_RELAY_SECRET=" + SECRET + "\n" });
    await h.wizard.host({ cliqHost: "cliq.zoho.ca" });
    await h.wizard.bot({ uniqueName: "mybot" });
    const view = await h.wizard.token({ token: "1001.abcdef0123456789.fedcba" });
    expect(readEnvValues(h.envPath).SQUEAK_CLIQ_WEBHOOK_URL).toBe(
      "https://cliq.zohocloud.ca/api/v2/bots/mybot/message?zapikey=1001.abcdef0123456789.fedcba",
    );
    expect(view.key.tokenSaved).toBe(true);
    expect(view.cliqHost).toBe("cliq.zoho.ca");
    expect(view.step).toBe("code");
    expect(h.restart).toHaveBeenCalled();
    expect(JSON.stringify(view)).not.toContain("1001.abcdef0123456789.fedcba");
  });

  it("refuses a token that is not one, and a data centre change once a token is saved", async () => {
    const h = harness({ env: "SQUEAK_CLIQ_RELAY_ID=relay1\nSQUEAK_CLIQ_RELAY_SECRET=" + SECRET + "\n" });
    expect((await h.wizard.token({ token: "no way!" })).error).toMatch(/webhook token/);
    await h.wizard.token({ token: "abcdefgh12345678" });
    expect((await h.wizard.host({ cliqHost: "cliq.zoho.eu" })).error).toMatch(/Disconnect Cliq first/);
  });

  it("renaming the bot keeps the saved token and restarts", async () => {
    const h = harness({ env: "SQUEAK_CLIQ_RELAY_ID=relay1\nSQUEAK_CLIQ_RELAY_SECRET=" + SECRET + "\n" });
    await h.wizard.token({ token: "abcdefgh12345678" });
    h.restart.mockClear();
    await h.wizard.bot({ uniqueName: "other" });
    expect(readEnvValues(h.envPath).SQUEAK_CLIQ_WEBHOOK_URL).toContain("/bots/other/message?zapikey=abcdefgh12345678");
    expect(h.restart).toHaveBeenCalledTimes(1);
  });

  it("an install made before the wizard is connected at once and loses nothing", async () => {
    const h = harness({
      env:
        "SQUEAK_CLIQ_RELAY_ID=relay1\nSQUEAK_CLIQ_RELAY_SECRET=" +
        SECRET +
        "\nSQUEAK_CLIQ_OWNER_ID=o1\nSQUEAK_CLIQ_OWNER_EMAIL=owner@example.com\nSQUEAK_CLIQ_WEBHOOK_URL=https://cliq.zoho.in/api/v2/bots/squeak/message?zapikey=KEY12345\n",
    });
    const view = await h.wizard.view();
    expect(view.step).toBe("connected");
    expect(view.steps.filter((s) => !s.optional).every((s) => s.done)).toBe(true);
    expect(view.owner).toMatchObject({ email: "owner@example.com", cliqUserId: "o1" });
  });

  it("pieces carry no code until the relay is ready", async () => {
    const h = harness({ relay: false });
    expect((await h.wizard.view()).pieces.every((p) => p.code === "")).toBe(true);
  });
});

describe("an Incoming Webhook handler pasted before results travelled on the relay", () => {
  it("is not heard until a result record carries the current version", async () => {
    const h = harness();
    h.wizard.observe(record({ kind: "result", src: "incoming" }));
    h.wizard.observe(record({ kind: "result", src: "incoming", v: CLIQ_INCOMING_VERSION - 1 }));
    expect((await h.wizard.view()).pieces.find((p) => p.id === "incoming")!.heard).toBe(false);
    fs.writeFileSync(
      path.join(h.dir, "cliq-wizard.json"),
      JSON.stringify({ started: true, botMade: true, heard: { incoming: "2026-12-01T00:00:00.000Z" } }),
    );
    expect((await h.wizard.view()).pieces.find((p) => p.id === "incoming")!.heard).toBe(false);
    h.wizard.observe(record({ kind: "result", src: "incoming", v: CLIQ_INCOMING_VERSION }));
    expect((await h.wizard.view()).pieces.find((p) => p.id === "incoming")!.heard).toBe(true);
  });
});

describe("Ponds step", () => {
  it("holds the flow after hi until a Pond is linked or the owner skips; linking later still works", async () => {
    const h = harness({ env: "", ponds: [{ pondId: "p2", pondName: "heresay" }] });
    await h.wizard.token({ token: "abcdefgh12345678" });
    for (const r of [
      HI,
      record({ kind: "result", src: "incoming", v: CLIQ_INCOMING_VERSION }),
      record({ kind: "button", userId: "u-42" }),
      record({ kind: "reply", userId: "u-42" }),
    ]) {
      h.wizard.observe(r);
    }
    await h.wizard.owner({ confirm: true });
    let view = await h.wizard.view();
    expect(view.step).toBe("ponds");
    expect(view.steps.find((s) => s.id === "connected")!.done).toBe(false);
    view = await h.wizard.pondsSkip();
    expect(view.step).toBe("connected");
    expect(view.steps.find((s) => s.id === "ponds")!.done).toBe(true);
    // Persisted: a new wizard on the same files still says connected.
    expect(JSON.parse(fs.readFileSync(path.join(h.dir, "cliq-wizard.json"), "utf8")).pondsSkipped).toBe(true);
    await h.wizard.pondLink({ pondId: "p2" });
    expect(h.bound).toContain("p2");
  });

  it("a linked Pond ends the step without a skip", async () => {
    const OWNED =
      "SQUEAK_CLIQ_RELAY_ID=relay1\nSQUEAK_CLIQ_RELAY_SECRET=" +
      SECRET +
      "\nSQUEAK_CLIQ_OWNER_ID=o1\nSQUEAK_CLIQ_OWNER_EMAIL=owner@example.com\nSQUEAK_CLIQ_WEBHOOK_URL=https://cliq.zoho.in/api/v2/bots/squeak/message?zapikey=KEY12345\n";
    const h = harness({ env: OWNED });
    await h.wizard.view(); // an install from before the wizard
    fs.writeFileSync(
      path.join(h.dir, "cliq-wizard.json"),
      JSON.stringify({
        started: true,
        botMade: true,
        incomingV: CLIQ_INCOMING_VERSION,
        heard: { message: "x", incoming: "x", button: "x", reply: "x" },
      }),
    );
    expect((await h.wizard.view()).step).toBe("ponds");
    h.mirror.bindings.push({
      pondId: "a",
      pondName: "g",
      channelName: "n",
      chatId: "CT_1",
      since: "x",
      botInChannel: false,
      threads: null,
    });
    expect((await h.wizard.view()).step).toBe("connected");
  });
});

describe("Ponds and disconnecting", () => {
  const OWNED =
    "SQUEAK_CLIQ_RELAY_ID=relay1\nSQUEAK_CLIQ_RELAY_SECRET=" +
    SECRET +
    "\nSQUEAK_CLIQ_OWNER_ID=o1\nSQUEAK_CLIQ_OWNER_EMAIL=owner@example.com\nSQUEAK_CLIQ_WEBHOOK_URL=https://cliq.zoho.in/api/v2/bots/squeak/message?zapikey=KEY12345\nOTHER=keep\n";

  it("lists linked Ponds with the one remaining step, then the unlinked ones", async () => {
    const h = harness({
      env: OWNED,
      bindings: [
        {
          pondId: "a",
          pondName: "greenroom",
          channelName: "squeakgreenroom",
          chatId: "CT_1",
          since: "x",
          botInChannel: false,
          threads: true,
        },
        {
          pondId: "b",
          pondName: "heresay",
          channelName: "squeakheresay",
          chatId: "CT_2",
          since: "x",
          botInChannel: true,
          threads: null,
        },
      ],
      ponds: [{ pondId: "c", pondName: "rasanai" }],
    });
    const view = await h.wizard.view();
    expect(view.ponds.map((p) => [p.pondName, p.linked, p.botInChannel, p.threadsOn])).toEqual([
      ["greenroom", true, false, true],
      ["heresay", true, true, null],
      ["rasanai", false, false, null],
    ]);
    const ponds = view.status.find((s) => s.id === "ponds")!;
    expect(ponds.ok).toBe(false);
    expect(ponds.fix).toContain("#squeakgreenroom");
    expect(view.steps.find((s) => s.id === "ponds")!.done).toBe(true);
    await h.wizard.pondLink({ pondId: "c" });
    await h.wizard.pondUnlink({ pondId: "a" });
    expect(h.bound).toEqual(["c", "un:a"]);
  });

  it("Disconnect removes the webhook, owner and links, keeps relay keys and other settings, and restarts", async () => {
    const h = harness({
      env: OWNED,
      bindings: [
        { pondId: "a", pondName: "g", channelName: "n", chatId: "CT_1", since: "x", botInChannel: true, threads: null },
      ],
    });
    await h.wizard.view();
    const view = await h.wizard.disconnect();
    const env = readEnvValues(h.envPath);
    expect(env.SQUEAK_CLIQ_WEBHOOK_URL).toBeUndefined();
    expect(env.SQUEAK_CLIQ_OWNER_ID).toBeUndefined();
    expect(env.SQUEAK_CLIQ_OWNER_EMAIL).toBeUndefined();
    expect(env.SQUEAK_CLIQ_RELAY_SECRET).toBe(SECRET);
    expect(env.OTHER).toBe("keep");
    expect(h.bound).toContain("un:a");
    expect(h.restart).toHaveBeenCalled();
    expect(view.step).toBe("start");
    expect(fs.existsSync(path.join(h.dir, "cliq-wizard.json"))).toBe(false);
  });
});

describe("what the Mac is given", () => {
  it("writes the daemon's real views as the Mac's fixtures, one per step, plus a busy and an error case", async () => {
    const OWNED =
      "SQUEAK_CLIQ_RELAY_ID=relay1\nSQUEAK_CLIQ_RELAY_SECRET=" +
      SECRET +
      "\nSQUEAK_CLIQ_OWNER_ID=o1\nSQUEAK_CLIQ_OWNER_EMAIL=owner@example.com\nSQUEAK_CLIQ_WEBHOOK_URL=https://cliq.zoho.in/api/v2/bots/squeak/message?zapikey=KEY12345\n";
    const write = (name: string, view: WizardView) => {
      fs.mkdirSync(FIXTURES, { recursive: true });
      fs.writeFileSync(path.join(FIXTURES, `${name}.json`), `${JSON.stringify(view, null, 2)}\n`);
    };
    const asJson = (view: WizardView) => JSON.parse(JSON.stringify(view)) as WizardView;

    // start
    const fresh = harness({
      env: "",
      ponds: [
        { pondId: "p2", pondName: "heresay" },
        { pondId: "p3", pondName: "rasanai" },
      ],
    });
    const start = await fresh.wizard.view();
    expect(start.step).toBe("start");
    write("start", start);
    // bot
    const bot = await fresh.wizard.host({ cliqHost: "cliq.zoho.in" });
    expect(bot.step).toBe("bot");
    write("bot", bot);
    // error: a bad data centre
    const err = await fresh.wizard.host({ cliqHost: "nope" });
    expect(err.error).not.toBeNull();
    write("error", err);
    // key
    const key = await fresh.wizard.bot({ uniqueName: "squeak" });
    expect(key.step).toBe("key");
    write("key", key);
    // busy: a token was saved and the service is restarting
    const busy = await fresh.wizard.token({ token: "1001.abcdef0123456789.fedcba" });
    expect(busy.busy).not.toBeNull();
    write("busy", busy);
    // code: one piece heard
    fresh.wizard.observe(record({ kind: "result", src: "incoming", v: CLIQ_INCOMING_VERSION }));
    const code = await fresh.wizard.view();
    expect(code.step).toBe("code");
    write("code", code);
    // hi: all pieces heard, someone said hi
    for (const r of [HI, record({ kind: "button", userId: "u-42" }), record({ kind: "reply", userId: "u-42" })]) {
      fresh.wizard.observe(r);
    }
    const hi = await fresh.wizard.view();
    expect(hi.step).toBe("hi");
    expect(hi.heardOwner).not.toBeNull();
    write("hi", hi);
    // ponds: the owner said yes, no Pond is linked and none skipped yet
    await fresh.wizard.owner({ confirm: true });
    const pondsStep = await fresh.wizard.view();
    expect(pondsStep.step).toBe("ponds");
    expect(pondsStep.steps.find((s) => s.id === "connected")!.done).toBe(false);
    write("ponds", pondsStep);
    // connected (an owned install with one Pond linked, one waiting for the bot)
    const owned = harness({
      env: OWNED,
      bindings: [
        {
          pondId: "p1",
          pondName: "greenroom",
          channelName: "squeakgreenroom",
          chatId: "CT_1",
          since: "2026-12-08T09:00:00.000Z",
          botInChannel: false,
          threads: true,
        },
      ],
      ponds: [
        { pondId: "p2", pondName: "heresay" },
        { pondId: "p3", pondName: "rasanai" },
      ],
    });
    const connected = await owned.wizard.view();
    expect(connected.step).toBe("connected");
    write("connected", connected);
    expect(asJson(connected).pieces).toHaveLength(5);
    expect(signCliqBox(SECRET, "x")).toHaveLength(64);
  });
});
