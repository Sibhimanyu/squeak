// A fake Zoho Cliq for the CLI's tests: nothing here reaches the real one. It stands in for what Cliq does with a bot whose two
// Deluge handlers a person pasted, and it works from the handler TEXT Squeak printed, so a test proves what is baked into it:
//
//   fake.paste("incoming", code)       the person pasted the Incoming Webhook handler (the fake reads its secret, ingest URL, bot and version)
//   fake.paste("participation", code)  the same for the Participation handler
//   fake.fetch                         what Squeak calls (the bot's incoming webhook): verifies the signature like the handler, posts into
//                                      the channel as the bot, and answers with a signed `ack` record, as the Deluge does
//   fake.say({...})                    a person writes in the channel: the Participation handler sends a signed `msg` record
//   fake.posts                         every message the bot posted: {channel, text, name, image}
//   fake.mode                          what the next webhook calls do: "ack" (the handler runs and acks), "silent" (accepted, never acks),
//                                      "late" (accepted, acks after a moment), "lost" (the handler ran, the HTTP answer was lost),
//                                      "refuse" (Cliq refuses the post), "500", "down" (cannot connect)
import { createHmac } from "node:crypto";

type Piece = "incoming" | "participation";
interface Pasted {
  secret: string;
  ingest: string;
  v: string;
  bot: string;
}

export class FakeCliq {
  token = "zapi-0123456789abcdef";
  bot = "squeakpond";
  host = "cliq.zoho.in";
  mode: "ack" | "silent" | "late" | "lost" | "refuse" | "500" | "down" = "ack";
  posts: Array<{ channel: string; text: string; name: string; image?: string }> = [];
  /** Every webhook call that reached the fake: [{op, id}]. */
  calls: Array<{ op: string; id: string; signed: boolean }> = [];
  pasted: Partial<Record<Piece, Pasted>> = {};
  private acks: Promise<unknown>[] = [];

  constructor(private readonly now: () => number) {}

  /** Reads what the person pasted: the secret baked in, the URL it posts to, its version. Throws when the text is not a handler. */
  paste(piece: Piece, code: string): void {
    const secret = /hmacsha256\("([^"]+)"/.exec(code)?.[1];
    const ingest = /url :"([^"]+)"/.exec(code)?.[1];
    const v = /record\.put\("v","([^"]+)"\)/.exec(code)?.[1];
    const bot = /postToChannelAsBot\([^,]+,"([^"]+)"/.exec(code)?.[1] ?? this.bot;
    if (!secret || !ingest || !v) throw new Error(`that is not the ${piece} handler`);
    this.pasted[piece] = { secret, ingest, v, bot };
  }

  /** A handler pasted before the last change: the same code, a version Squeak no longer expects. */
  pasteOld(piece: Piece, code: string): void {
    this.paste(piece, code);
    this.pasted[piece]!.v = "0ld0ld0ld0ld";
  }

  private sign(secret: string, record: object) {
    const box = JSON.stringify(record);
    return { box, sig: createHmac("sha256", secret).update(box).digest("hex") };
  }

  private async toIngest(piece: Piece, record: object): Promise<Response> {
    const p = this.pasted[piece]!;
    return globalThis.fetch(p.ingest, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(this.sign(p.secret, { ...record, v: p.v, sentat: this.now() })),
    });
  }

  fetch = async (url: string, init: { method: string; body: string }): Promise<Response> => {
    const u = new URL(url);
    const m = /^\/api\/v2\/bots\/([^/]+)\/incoming$/.exec(u.pathname);
    if (u.hostname !== this.host || !m) return new Response("not found", { status: 404 });
    if (m[1] !== this.bot || u.searchParams.get("zapikey") !== this.token) return new Response("no", { status: 401 });
    if (this.mode === "down") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    if (this.mode === "500") return new Response("oops", { status: 500 });
    const body = JSON.parse(init.body) as { box: string; sig: string };
    const p = this.pasted.incoming;
    // No handler pasted: Cliq accepts the webhook and nothing happens.
    if (!p) return Response.json({ user_ids: [] });
    const signed = createHmac("sha256", p.secret).update(body.box).digest("hex") === body.sig;
    const cmd = JSON.parse(body.box) as {
      op: string;
      id: string;
      channel?: string;
      text?: string;
      name?: string;
      image?: string;
    };
    this.calls.push({ op: cmd.op, id: cmd.id, signed });
    if (!signed) return Response.json({ user_ids: [] });
    let ok = true;
    if (cmd.op === "post") {
      if (this.mode === "refuse") ok = false;
      else
        this.posts.push({
          channel: cmd.channel!,
          text: cmd.text!,
          name: cmd.name!,
          ...(cmd.image ? { image: cmd.image } : {}),
        });
    }
    const ack = () =>
      this.toIngest("incoming", {
        kind: "ack",
        cmdid: cmd.id,
        ok,
        error: ok ? "" : "Cliq refused the post",
      });
    if (this.mode === "silent") return Response.json({ user_ids: [] });
    if (this.mode === "late") {
      this.acks.push(new Promise((r) => setTimeout(r, 400)).then(ack));
      return Response.json({ user_ids: [] });
    }
    if (this.mode === "lost") {
      this.acks.push(ack());
      throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    }
    await ack();
    return Response.json({ user_ids: [] });
  };

  /** A person writes in the channel; the Participation handler sends the record. Returns Squeak's HTTP answer. */
  async say(m: {
    channel: string;
    text: string;
    userid?: string;
    email?: string;
    name?: string;
    msgid?: string;
    cut?: boolean;
  }): Promise<{ status: number; json: unknown }> {
    const r = await this.toIngest("participation", {
      kind: "msg",
      channel: m.channel,
      userid: m.userid ?? "z1",
      email: m.email ?? "sibhi@acme.com",
      name: m.name ?? "Sibhi Raj",
      text: m.text,
      msgid: m.msgid ?? `m${Math.random().toString(36).slice(2)}`,
      cut: m.cut ?? false,
    });
    return { status: r.status, json: await r.json().catch(() => undefined) };
  }

  /** Lets any answer still on its way arrive. */
  async settle(): Promise<void> {
    await Promise.allSettled(this.acks);
    this.acks = [];
  }
}
