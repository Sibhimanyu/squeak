import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { readEnvValues } from "../squeak/channels-setup.js";
import { forgetSecrets } from "../utils/log-redact.js";
import { pieceVersionOf, signCliqBox, type CliqInboxRecord } from "./inbox.js";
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
  const ping = vi.fn(
    async (): Promise<{ ok: boolean; connection?: boolean; error?: string }> => ({
      ok: true,
      connection: true,
    }),
  );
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
      ping,
      hello,
      legacyEvidence: () => ({ checkOk: false }),
    },
    cloudUrl: () => "https://x.development.catalystserverless.in/server/squeak_relay",
    restart,
    now: () => clock.t,
    fetch: (async (url: string | URL, init?: RequestInit) => {
      posts.push({ url: String(url), body: String(init?.body ?? "") });
      return new Response(JSON.stringify({ message_details: { u1: { message_id: "1700_55" } } }), { status: 200 });
    }) as typeof fetch,
  });
  return { wizard, dir, envPath, clock, restart, bound, hello, ping, posts, mirror };
}

const TOKEN_ENV =
  "SQUEAK_CLIQ_RELAY_ID=relay1\nSQUEAK_CLIQ_RELAY_SECRET=" +
  SECRET +
  "\nSQUEAK_CLIQ_WEBHOOK_URL=https://cliq.zoho.in/api/v2/bots/squeak/message?zapikey=KEY12345\n";
const OWNED_ENV =
  "SQUEAK_CLIQ_RELAY_ID=relay1\nSQUEAK_CLIQ_RELAY_SECRET=" +
  SECRET +
  "\nSQUEAK_CLIQ_OWNER_ID=o1\nSQUEAK_CLIQ_OWNER_EMAIL=owner@example.com\nSQUEAK_CLIQ_WEBHOOK_URL=https://cliq.zoho.in/api/v2/bots/squeak/message?zapikey=KEY12345\nOTHER=keep\n";
const INCOMING = () => record({ kind: "result", src: "incoming", v: CLIQ_INCOMING_VERSION });
const BUTTON = () =>
  record({ kind: "button", src: "squeakbutton", userId: "u-42", orgId: "o", v: CLIQ_INCOMING_VERSION });
const REPLY = () => record({ kind: "reply", src: "squeakreply", userId: "u-42", orgId: "o", v: CLIQ_INCOMING_VERSION });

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

describe("a stale Button or Reply function needs a re-paste", () => {
  const heardAll = (h: ReturnType<typeof harness>) => {
    h.wizard.observe(record({ kind: "message", userId: "u", src: "message" }));
    h.wizard.observe(INCOMING());
  };

  it("derives a piece's version from `v`, else from orgid", () => {
    expect(pieceVersionOf({ v: 5 })).toBe(5);
    expect(pieceVersionOf({ v: 2, orgId: "o" })).toBe(2);
    expect(pieceVersionOf({ orgId: "o" })).toBe(4);
    expect(pieceVersionOf({})).toBe(0);
  });

  for (const [id, kind] of [
    ["button", "button"],
    ["reply", "reply"],
  ] as const) {
    it(`a ${id} record without orgid is not heard; one with orgid is`, async () => {
      const h = harness({ env: TOKEN_ENV });
      h.hello.mockResolvedValue(false);
      h.ping.mockResolvedValue({ ok: false, error: "x" });
      heardAll(h);
      h.wizard.observe(record({ kind, userId: "u" }));
      let view = await h.wizard.view();
      expect(view.pieces.find((p) => p.id === id)!.heard).toBe(false);
      expect(view.pieces.find((p) => p.id === id)!.heardAt).toBeNull();
      h.wizard.observe(record({ kind, userId: "u", orgId: "o", v: CLIQ_INCOMING_VERSION }));
      view = await h.wizard.view();
      expect(view.pieces.find((p) => p.id === id)!.heard).toBe(true);
    });

    it(`a ${id} record with v4 (one behind) stays stale even with orgid, v5 is heard`, async () => {
      const h = harness({ env: TOKEN_ENV });
      h.hello.mockResolvedValue(false);
      h.ping.mockResolvedValue({ ok: false, error: "x" });
      h.wizard.observe(record({ kind, userId: "u", orgId: "o", v: CLIQ_INCOMING_VERSION - 1 }));
      const view = await h.wizard.view();
      expect(view.pieces.find((p) => p.id === id)!.heard).toBe(false);
    });
  }

  it("an older state file (heard, no version) shows both functions as needing a paste, incoming unchanged", async () => {
    const h = harness({ env: TOKEN_ENV });
    h.hello.mockResolvedValue(false);
    h.ping.mockResolvedValue({ ok: false, error: "x" });
    const at = new Date().toISOString();
    fs.writeFileSync(
      path.join(h.dir, "cliq-wizard.json"),
      JSON.stringify({
        welcomed: true,
        heard: { message: at, incoming: at, button: at, reply: at },
        incomingV: CLIQ_INCOMING_VERSION,
      }),
    );
    const view = await h.wizard.view();
    const heard = (id: string) => view.pieces.find((p) => p.id === id)!.heard;
    expect(heard("message")).toBe(true);
    expect(heard("incoming")).toBe(true);
    expect(heard("button")).toBe(false);
    expect(heard("reply")).toBe(false);
    expect(view.steps.find((s) => s.id === "code")!.done).toBe(false);
  });
});

describe("hearing the pieces", () => {
  it("ticks a piece by its src, and an old piece by its kind", () => {
    const h = harness();
    h.wizard.observe(record({ kind: "button", arg: "approve", userId: "u", orgId: "o", v: CLIQ_INCOMING_VERSION }));
    h.wizard.observe(record({ kind: "reply", src: "squeakreply", userId: "u", orgId: "o", v: CLIQ_INCOMING_VERSION }));
    h.wizard.observe(record({ kind: "joined", userId: "u" }));
    h.wizard.observe(record({ kind: "result", src: "incoming", v: CLIQ_INCOMING_VERSION }));
    h.wizard.observe(record({ kind: "result" }));
    const state = JSON.parse(fs.readFileSync(path.join(h.dir, "cliq-wizard.json"), "utf8")) as {
      heard: Record<string, string>;
    };
    expect(Object.keys(state.heard).sort()).toEqual(["button", "incoming", "participation", "reply"]);
  });

  it("shows the pieces in the screen's order with their real line counts, and the code step is done when the four that can be heard now are (the Participation handler waits for a channel)", async () => {
    const h = harness({ env: TOKEN_ENV });
    h.hello.mockResolvedValue(false);
    h.ping.mockResolvedValue({ ok: false, error: "x" });
    let view = await h.wizard.view();
    expect(view.pieces.map((p) => p.id)).toEqual(["message", "incoming", "participation", "button", "reply"]);
    expect(view.pieces.every((p) => !p.heard && p.heardAt === null)).toBe(true);
    expect(view.pieces.every((p) => p.code.length > 50 && p.where.length > 5 && p.crumbs.length >= 3)).toBe(true);
    // The count the screen shows is the code's own.
    for (const p of view.pieces) expect(p.lines).toBe(p.code.split("\n").length);
    expect(view.pieces.find((p) => p.id === "participation")!.optional).toBe(true);
    expect(view.pieces.find((p) => p.id === "button")!.fields).toEqual([
      { label: "Function name", value: "squeakbutton" },
      { label: "Type", value: "Button" },
    ]);
    expect(view.piece).toBe(0);
    expect(view.steps.find((s) => s.id === "code")!.done).toBe(false);
    h.wizard.observe(record({ kind: "message", userId: "u", src: "message" }));
    view = await h.wizard.view();
    expect(view.piece).toBe(1);
    h.wizard.observe(INCOMING());
    view = await h.wizard.view();
    // The Participation handler never gates: the next piece to do is the button.
    expect(view.piece).toBe(3);
    h.wizard.observe(
      record({ kind: "button", src: "squeakbutton", userId: "u", orgId: "o", v: CLIQ_INCOMING_VERSION }),
    );
    view = await h.wizard.view();
    expect(view.piece).toBe(4);
    expect(view.steps.find((s) => s.id === "code")!.done).toBe(false);
    h.wizard.observe(record({ kind: "reply", userId: "u", orgId: "o", v: CLIQ_INCOMING_VERSION }));
    view = await h.wizard.view();
    expect(view.pieces.find((p) => p.id === "participation")!.heard).toBe(false);
    expect(view.steps.find((s) => s.id === "code")!.done).toBe(true);
    // It becomes heard from the first joined or room record, whenever that comes.
    h.wizard.observe(record({ kind: "room", userId: "u" }));
    view = await h.wizard.view();
    expect(view.pieces.find((p) => p.id === "participation")!.heard).toBe(true);
  });

  it("each of the four still holds the code step while it is missing", async () => {
    for (const missing of ["message", "incoming", "button", "reply"] as const) {
      const h = harness({ env: TOKEN_ENV });
      const all: Record<string, CliqInboxRecord> = {
        message: record({ kind: "message", userId: "u", src: "message" }),
        incoming: INCOMING(),
        button: record({ kind: "button", userId: "u", orgId: "o", v: CLIQ_INCOMING_VERSION }),
        reply: record({ kind: "reply", userId: "u", orgId: "o", v: CLIQ_INCOMING_VERSION }),
      };
      for (const [id, r] of Object.entries(all)) if (id !== missing) h.wizard.observe(r);
      await h.wizard.connection({ later: true });
      const view = await h.wizard.view();
      expect(view.step).toBe("code");
      expect(view.pieces[view.piece]!.id).toBe(missing);
    }
  });

  it("asks the Incoming Webhook handler to say hello while the connection and code steps are open, and sends the test card once the Message handler is heard", async () => {
    const h = harness({ env: TOKEN_ENV });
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
  it("starts at Welcome, and each action moves the first undone step on, in the fixed order", async () => {
    const h = harness({ env: "" });
    let view = await h.wizard.view();
    expect(view.step).toBe("welcome");
    expect(view.steps.map((s) => s.id)).toEqual([
      "welcome",
      "cliq",
      "bot",
      "botSettings",
      "token",
      "connection",
      "code",
      "you",
      "done",
    ]);
    expect(view.steps.some((s) => s.optional)).toBe(false);
    expect(view.cliqHost).toBe("cliq.zoho.in"); // guessed from the Mac's cloud
    view = await h.wizard.start();
    expect(view.step).toBe("cliq");
    view = await h.wizard.host({ cliqHost: "cliq.zoho.eu" });
    expect(view.cliqHost).toBe("cliq.zoho.eu");
    expect(view.step).toBe("bot");
    view = await h.wizard.bot({ uniqueName: "Squeak2" });
    expect(view.bot.uniqueName).toBe("squeak2");
    expect(view.step).toBe("botSettings");
    expect(view.bot.settings).toHaveLength(2);
    view = await h.wizard.botSettings({ done: true });
    expect(view.step).toBe("token");
    expect(view.steps.find((s) => s.id === "botSettings")!.done).toBe(true);
  });

  it("refuses a data centre or bot name it does not know", async () => {
    const h = harness({ env: "" });
    expect((await h.wizard.host({ cliqHost: "cliq.evil.io" })).error).toMatch(/data centres/);
    expect((await h.wizard.bot({ uniqueName: "bad name!" })).error).toMatch(/lowercase letters and digits/);
    expect((await h.wizard.view()).step).toBe("welcome");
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
    expect(view.step).toBe("connection");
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

  it("an install made before the wizard is done at once and loses nothing", async () => {
    const h = harness({ env: OWNED_ENV });
    const view = await h.wizard.view();
    expect(view.step).toBe("done");
    expect(view.steps.every((s) => s.done)).toBe(true);
    expect(view.owner).toMatchObject({ email: "owner@example.com", cliqUserId: "o1" });
  });

  it("pieces carry no code until the relay is ready", async () => {
    const h = harness({ relay: false });
    const view = await h.wizard.view();
    expect(view.pieces.every((p) => p.code === "" && p.lines === 0)).toBe(true);
  });

  it("the Ponds step is gone: skipping answers old clients with the same view and changes nothing", async () => {
    const h = harness({ env: OWNED_ENV, ponds: [{ pondId: "p2", pondName: "heresay" }] });
    const before = await h.wizard.view();
    const after = await h.wizard.pondsSkip();
    expect(after.error).toBeNull();
    expect(after.step).toBe(before.step);
    expect(after.steps.map((s) => s.id)).not.toContain("ponds");
    expect(fs.existsSync(path.join(h.dir, "cliq-wizard.json"))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(h.dir, "cliq-wizard.json"), "utf8"))).not.toHaveProperty(
      "pondsSkipped",
    );
  });
});

describe("the connection step", () => {
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  it("cannot ask yet while the Incoming webhook handler is not pasted: it says it will check after the code, and Continue works", async () => {
    const h = harness({ env: TOKEN_ENV });
    let view = await h.wizard.view();
    await settle();
    expect(view.step).toBe("connection");
    expect(view.connection).toEqual({ verified: false, checkedAt: null, error: null, waitingForCode: true });
    expect(h.ping).not.toHaveBeenCalled();
    view = await h.wizard.connection({ later: true });
    expect(view.step).toBe("code");
    expect(view.steps.find((s) => s.id === "connection")!.done).toBe(true);
    expect(view.connection.verified).toBe(false);
  });

  it("verifies for real with the ping once the handler is heard, and not more than every 10 seconds", async () => {
    const h = harness({ env: TOKEN_ENV });
    h.wizard.observe(INCOMING());
    await h.wizard.view();
    await vi.waitFor(() => expect(h.ping).toHaveBeenCalledTimes(1));
    await settle();
    const view = await h.wizard.view();
    expect(view.connection).toMatchObject({ verified: true, error: null, waitingForCode: false });
    expect(view.connection.checkedAt).toBe(new Date(h.clock.t).toISOString());
    expect(view.step).toBe("code");
    // Verified: no more pings.
    h.clock.t += 120_000;
    await h.wizard.view();
    await settle();
    expect(h.ping).toHaveBeenCalledTimes(1);
  });

  it("reports why the connection did not work, throttles a retry, and verifies on a later success even after Continue", async () => {
    const h = harness({ env: TOKEN_ENV });
    h.wizard.observe(INCOMING());
    h.ping.mockResolvedValue({ ok: true, connection: false });
    await h.wizard.view();
    await vi.waitFor(() => expect(h.ping).toHaveBeenCalledTimes(1));
    await settle();
    let view = await h.wizard.view();
    expect(view.step).toBe("connection");
    expect(view.connection.verified).toBe(false);
    expect(view.connection.error).toMatch(/squeakmirror connection did not work.*six scopes/);
    expect(view.status.find((s) => s.id === "connection")!.ok).toBe(false);
    h.clock.t += 5_000;
    await h.wizard.view();
    await settle();
    expect(h.ping).toHaveBeenCalledTimes(1); // too soon
    await h.wizard.connection({ later: true });
    h.ping.mockResolvedValue({ ok: true, connection: true });
    h.clock.t += 11_000;
    await h.wizard.view();
    await vi.waitFor(() => expect(h.ping).toHaveBeenCalledTimes(2));
    await settle();
    view = await h.wizard.view();
    expect(view.connection).toMatchObject({ verified: true, error: null });
    expect(view.status.find((s) => s.id === "connection")!.ok).toBe(true);
  });

  it("an old handler that answers without a word on the connection, or no answer at all, say what to do and never throw", async () => {
    const h = harness({ env: TOKEN_ENV });
    h.wizard.observe(INCOMING());
    h.ping.mockResolvedValue({ ok: true });
    await h.wizard.view();
    await vi.waitFor(() => expect(h.ping).toHaveBeenCalledTimes(1));
    await settle();
    expect((await h.wizard.view()).connection.error).toMatch(/Paste the Incoming webhook handler again/);
    h.ping.mockRejectedValue(new Error("secret SQUEAK in the text"));
    h.clock.t += 11_000;
    await h.wizard.view();
    await vi.waitFor(() => expect(h.ping).toHaveBeenCalledTimes(2));
    await settle();
    const view = await h.wizard.view();
    expect(view.connection.error).toMatch(/could not reach the Incoming webhook handler/);
    expect(JSON.stringify(view)).not.toContain("secret SQUEAK");
  });

  it("the check action pings at once when the handler is known", async () => {
    const h = harness({ env: TOKEN_ENV });
    h.wizard.observe(INCOMING());
    h.hello.mockResolvedValue(true);
    const view = await h.wizard.check();
    expect(h.ping).toHaveBeenCalled();
    expect(view.connection.verified).toBe(true);
  });
});

describe("the whole way through", () => {
  it("walks the nine steps, each one done by the daemon's own count, ending on Done", async () => {
    const h = harness({ env: "", ponds: [{ pondId: "p2", pondName: "heresay" }] });
    const at = async () => (await h.wizard.view()).step;
    expect(await at()).toBe("welcome");
    await h.wizard.start();
    await h.wizard.host({ cliqHost: "cliq.zoho.in" });
    await h.wizard.bot({ uniqueName: "squeak" });
    await h.wizard.botSettings({ done: true });
    expect(await at()).toBe("token");
    await h.wizard.token({ token: "abcdefgh12345678" });
    expect(await at()).toBe("connection");
    await h.wizard.connection({ later: true });
    expect(await at()).toBe("code");
    for (const r of [HI, INCOMING(), BUTTON(), REPLY()]) h.wizard.observe(r);
    expect(await at()).toBe("you");
    await h.wizard.owner({ confirm: true });
    const view = await h.wizard.view();
    expect(view.step).toBe("done");
    expect(view.steps.every((s) => s.done)).toBe(true);
    expect(view.status.every((s) => s.id === "connection" || s.ok)).toBe(true);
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

describe("Ponds and disconnecting", () => {
  it("lists linked Ponds (older clients), then the unlinked ones; linking still works through the old routes", async () => {
    const h = harness({
      env: OWNED_ENV,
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
    // The Done screen names only what setup owns: bot, you, handlers, connection.
    expect(view.status.map((s) => s.id)).toEqual(["bot", "you", "handlers", "connection"]);
    await h.wizard.pondLink({ pondId: "c" });
    await h.wizard.pondUnlink({ pondId: "a" });
    expect(h.bound).toEqual(["c", "un:a"]);
  });

  it("Disconnect removes only the webhook and owner and the links, keeps relay keys and other settings, and restarts", async () => {
    const h = harness({
      env: OWNED_ENV,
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
    // The pasted handlers stay valid on a re-setup because the relay id and secret stay.
    expect(env.SQUEAK_CLIQ_RELAY_ID).toBe("relay1");
    expect(env.SQUEAK_CLIQ_RELAY_SECRET).toBe(SECRET);
    expect(env.OTHER).toBe("keep");
    expect(h.bound).toContain("un:a");
    expect(h.restart).toHaveBeenCalled();
    expect(view.step).toBe("welcome");
    expect(fs.existsSync(path.join(h.dir, "cliq-wizard.json"))).toBe(false);
  });
});

describe("what the Mac is given", () => {
  it("writes the daemon's real views as the Mac's fixtures, one per step (the code step once per piece state), plus a busy and an error case", async () => {
    const write = (name: string, view: WizardView) => {
      fs.mkdirSync(FIXTURES, { recursive: true });
      fs.writeFileSync(path.join(FIXTURES, `${name}.json`), `${JSON.stringify(view, null, 2)}\n`);
    };
    for (const old of fs.existsSync(FIXTURES) ? fs.readdirSync(FIXTURES) : []) fs.rmSync(path.join(FIXTURES, old));
    const asJson = (view: WizardView) => JSON.parse(JSON.stringify(view)) as WizardView;
    const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    const fresh = harness({ env: "" });
    const welcome = await fresh.wizard.view();
    expect(welcome.step).toBe("welcome");
    write("welcome", welcome);
    const cliq = await fresh.wizard.start();
    expect(cliq.step).toBe("cliq");
    write("cliq", cliq);
    // error: a bad data centre
    const err = await fresh.wizard.host({ cliqHost: "nope" });
    expect(err.error).not.toBeNull();
    write("error", err);
    const bot = await fresh.wizard.host({ cliqHost: "cliq.zoho.in" });
    expect(bot.step).toBe("bot");
    write("bot", bot);
    const botSettings = await fresh.wizard.bot({ uniqueName: "squeak" });
    expect(botSettings.step).toBe("botSettings");
    write("bot-settings", botSettings);
    const token = await fresh.wizard.botSettings({ done: true });
    expect(token.step).toBe("token");
    write("token", token);
    // busy: a token was saved and the service is restarting
    const busy = await fresh.wizard.token({ token: "1001.abcdef0123456789.fedcba" });
    expect(busy.busy).not.toBeNull();
    write("busy", busy);
    // The service has restarted: a new wizard on a token already saved.
    const tok = harness({ env: TOKEN_ENV });
    const connection = await tok.wizard.view();
    expect(connection.step).toBe("connection");
    expect(connection.connection.waitingForCode).toBe(true);
    write("connection", connection);
    // connection, checked for real once the Incoming webhook handler is heard
    tok.wizard.observe(INCOMING());
    await tok.wizard.view();
    await settle();
    const verified = await tok.wizard.view();
    expect(verified.connection.verified).toBe(true);
    write("connection-verified", verified);
    // code: later was chosen; the Message handler is heard, the incoming one was too
    await tok.wizard.connection({ later: true });
    tok.wizard.observe(HI);
    const code = await tok.wizard.view();
    expect(code.step).toBe("code");
    expect(code.piece).toBe(3);
    write("code", code);
    for (const r of [BUTTON(), REPLY()]) tok.wizard.observe(r);
    const you = await tok.wizard.view();
    expect(you.step).toBe("you");
    expect(you.heardOwner).not.toBeNull();
    write("you", you);
    const owned = harness({
      env: OWNED_ENV,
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
    });
    const done = await owned.wizard.view();
    expect(done.step).toBe("done");
    write("done", done);
    expect(asJson(done).pieces).toHaveLength(5);
    expect(signCliqBox(SECRET, "x")).toHaveLength(64);
  });
});
