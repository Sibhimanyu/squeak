import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { flag, type Args } from "../args.js";
import { configDir } from "../config.js";
import type { Ctx } from "../context.js";
import { CliError } from "../errors.js";
import { openSession, type Session } from "../session.js";
import type { Out } from "../types.js";

/** The mirror as the backend describes it (cli/docs/api.md, "Cliq"); the CLI only words it. */
interface CliqView {
  connected: boolean;
  /** Whether the caller is the Pond's Owner (only on a plain status read). */
  owner?: boolean;
  step: "bot" | "handlers" | "channel" | "hi" | "live";
  state: "not_connected" | "setting_up" | "live" | "paused";
  reason?: "key_refused" | "stale_incoming" | "stale_participation";
  bot?: string;
  host?: string;
  channel?: string;
  keySet?: boolean;
  test?: { out: "pending" | "pass" | "fail"; in: "pending" | "pass"; error?: string; who?: string };
  counts?: { waiting: number; sent: number; unsure: number; failed: number; dropped: number };
  lastDropped?: { reason: string; who?: string };
  ping?: "ok" | "stale" | "no_answer" | "refused" | "unreachable";
  handlers?: { incoming: string; participation: string };
}

type Piece = "incoming" | "participation";
const PIECE_NAME: Record<Piece, string> = {
  incoming: "Incoming Webhook Handler",
  participation: "Participation Handler",
};
const WAIT_DEFAULT_SECONDS = 45;
/** How long `--check` waits for the hi (SQUEAK_CLIQ_WAIT_SECONDS shortens it; the backend holds at most 50). */
const waitSeconds = (c: Ctx): number => Math.min(50, Number(c.env["SQUEAK_CLIQ_WAIT_SECONDS"]) || WAIT_DEFAULT_SECONDS);
const RUN_THE_NEXT_LINE = "Run only the Next line; each step names the one after it.";

const REASON: Record<NonNullable<CliqView["reason"]>, string> = {
  key_refused: "Cliq no longer accepts the bot's webhook token.",
  stale_incoming: "The Incoming Webhook handler in Cliq is out of date.",
  stale_participation: "The Participation handler in Cliq is out of date.",
};

/** `squeak cliq connect | status | disconnect`: the two-way Zoho Cliq mirror of this Pond's Room (the Owner connects it). */
export async function cliq(a: Args, c: Ctx): Promise<Out> {
  const [sub] = a.pos;
  if (sub !== "connect" && sub !== "status" && sub !== "disconnect") {
    throw new CliError(
      "Say what to do with Cliq: connect, status or disconnect.",
      "Run `squeak cliq status` to see where this Pond stands.",
      "bad_request",
    );
  }
  const s = await openSession(c, a);
  const base = `/cli/ponds/${s.pond().id}/cliq`;
  if (sub === "status") return status(s, await s.call<CliqView>("GET", base));
  if (sub === "disconnect") return disconnect(s, await s.call<CliqView>("DELETE", base));
  return connect(a, c, s, base);
}

async function connect(a: Args, c: Ctx, s: Session, base: string): Promise<Out> {
  const key = flag(a, "key");
  const channel = flag(a, "channel");
  const bot = flag(a, "bot");
  const handler = flag(a, "handler");
  if (key !== undefined) return keyStep(s, await s.call<CliqView>("POST", `${base}/key`, { key }));
  if (a.flags["test"] === true) return keyStep(s, await s.call<CliqView>("POST", `${base}/key`, {}));
  if (channel !== undefined) {
    return channelStep(c, s.pond().name, await s.call<CliqView>("POST", `${base}/channel`, { channel }));
  }
  if (a.flags["check"] === true) {
    const v = await s.call<CliqView>("GET", `${base}?wait=${waitSeconds(c)}`);
    return v.step === "hi" || v.step === "live" ? checkStep(s, v) : resume(c, s, base, v);
  }
  if (bot !== undefined) {
    const host = flag(a, "host");
    const v = await s.call<CliqView>("POST", `${base}/bot`, { bot, ...(host ? { host } : {}) });
    return handlerStep(c, s, v, "incoming");
  }
  if (handler !== undefined) {
    if (handler !== "incoming" && handler !== "participation") {
      throw new CliError(
        `There is no handler called ${handler}.`,
        "The two are `incoming` and `participation`.",
        "bad_request",
      );
    }
    return handlerStep(c, s, await s.call<CliqView>("GET", `${base}/handlers`), handler);
  }
  // No flag: say where the setup stands and what comes next.
  return resume(c, s, base, await s.call<CliqView>("GET", base));
}

/** The step the setup is at, worded again. */
async function resume(c: Ctx, s: Session, base: string, v: CliqView): Promise<Out> {
  if (v.owner === false && v.state !== "live") {
    throw new CliError(
      "Only the Pond's Owner can connect Cliq.",
      "Ask the Owner to run `squeak cliq connect`.",
      "not_owner",
    );
  }
  if (v.step === "bot") return botStep(s);
  if (v.step === "handlers") {
    return v.keySet
      ? { data: { ...v }, lines: handlersWaiting(v), next: "squeak cliq connect --test" }
      : handlerStep(c, s, await s.call<CliqView>("GET", `${base}/handlers`), "incoming");
  }
  if (v.step === "channel") return keyOk(s, v);
  if (v.step === "hi") return channelStep(c, s.pond().name, v);
  return status(s, v);
}

// ---- the five steps ------------------------------------------------------------------------------------------------------

function botStep(s: Session): Out {
  return {
    data: { step: "bot" },
    lines: [
      `Cliq setup for ${s.pond().name}, step 1 of 5: your person creates the bot. Only they can click in Cliq. ${RUN_THE_NEXT_LINE}`,
      "Ask your person to do this in Zoho Cliq (their own address, usually cliq.zoho.in):",
      '  1. Integrations, Bots, Create Bot. Name it "Squeak" and give it a unique name such as squeakpond (Cliq may add letters).',
      '  2. Open the bot, Edit Bot, tick "Allow users to add this bot to any channel", "Send messages" and "Listen to messages", Save.',
      "Ask your person for the bot's unique name (Edit Bot shows it).",
      "Their Cliq address is cliq.zoho.com, .eu, .com.au or another? Add `--host cliq.zoho.<their ending>` to the Next line.",
    ],
    next: "squeak cliq connect --bot <unique-name>",
  };
}

async function handlerStep(c: Ctx, s: Session, v: CliqView, piece: Piece): Promise<Out> {
  const code = v.handlers?.[piece] ?? "";
  const file = join(configDir(c), `cliq-${piece}-${s.pond().id.slice(0, 8)}.deluge`);
  await mkdir(configDir(c), { recursive: true });
  await writeFile(file, code + "\n", { mode: 0o600 });
  const copied = c.copy ? await c.copy(code) : false;
  const first = piece === "incoming";
  const bot = v.bot ?? "your bot";
  return {
    data: { step: "handlers", piece, file, copied, code },
    lines: [
      `Cliq setup, step 2 of 5, handler ${first ? "1" : "2"} of 2: the ${PIECE_NAME[piece]} for bot ${bot}. ${RUN_THE_NEXT_LINE}`,
      `The code below holds this Pond's signing key: paste it into Cliq only.${copied ? " It is on your person's clipboard now." : ` It is also saved at ${file}.`}`,
      `Ask your person to do this in Cliq: Integrations, Bots, ${bot}, Edit Handlers, ${PIECE_NAME[piece]}. Select everything there, paste, Save.`,
      `----- BEGIN ${PIECE_NAME[piece]} -----`,
      code,
      `----- END ${PIECE_NAME[piece]} -----`,
      ...(first
        ? []
        : [
            "When both handlers are saved, step 3: ask your person for the bot's webhook token (Cliq: Integrations, Webhook Tokens,",
            "Generate New Token). Squeak keeps it sealed and never prints it back; it also accepts the whole webhook URL.",
          ]),
    ],
    next: first ? "squeak cliq connect --handler participation" : "squeak cliq connect --key <token>",
  };
}

const handlersWaiting = (v: CliqView): string[] => [
  `Cliq accepted the token for bot ${v.bot ?? ""}, but the handlers have not answered yet. ${RUN_THE_NEXT_LINE}`,
  "Ask your person whether both handlers are saved in Cliq (Edit Handlers: Incoming Webhook Handler and Participation Handler).",
];

function keyStep(s: Session, v: CliqView): Out {
  switch (v.ping) {
    case "ok":
      return keyOk(s, v);
    case "refused":
      return {
        data: { step: "handlers", ping: v.ping },
        lines: [
          `Cliq did not accept that token for bot ${v.bot ?? ""}. ${RUN_THE_NEXT_LINE}`,
          "Ask your person to check the bot's unique name and make a new token (Integrations, Webhook Tokens, Generate New Token).",
        ],
        next: "squeak cliq connect --key <token>",
      };
    case "stale":
      return {
        data: { step: "handlers", ping: v.ping },
        lines: [
          `The Incoming Webhook handler in Cliq answered but is out of date. ${RUN_THE_NEXT_LINE}`,
          "Ask your person to paste it again.",
        ],
        next: "squeak cliq connect --handler incoming",
        more: ["squeak cliq connect --test"],
      };
    case "unreachable":
      return {
        data: { step: "handlers", ping: v.ping },
        lines: [
          "Squeak could not reach Cliq just now. Nothing was lost.",
          `Cliq's address is ${v.host ?? "cliq.zoho.in"}.`,
        ],
        next: "squeak cliq connect --test",
      };
    default:
      return {
        data: { step: "handlers", ping: v.ping ?? "no_answer" },
        lines: [
          `Cliq took the token, but the Incoming Webhook handler did not answer. ${RUN_THE_NEXT_LINE}`,
          "That means it is not saved in the bot, or it was pasted from another Pond. Ask your person to paste it again and Save.",
        ],
        next: "squeak cliq connect --handler incoming",
        more: ["squeak cliq connect --test"],
      };
  }
}

function keyOk(s: Session, v: CliqView): Out {
  return {
    data: { step: "channel", ping: "ok" },
    lines: [
      `The bot answered: Squeak and the Incoming Webhook handler agree. Cliq setup, step 4 of 5: the channel. ${RUN_THE_NEXT_LINE}`,
      "Ask your person to do this in Cliq:",
      `  1. Channels, +, Create Channel (private is fine), for example "squeak-${s.pond().name}". Leave "Use only threads" off.`,
      `  2. Add the bot: open it (Integrations, Bots, ${v.bot ?? "your bot"}), Add to channel, pick the channel.`,
      "  3. Open the channel's info, Connectors: copy its Unique Name.",
      "Ask your person for the channel's unique name.",
    ],
    next: "squeak cliq connect --channel <unique-name>",
  };
}

function channelStep(c: Ctx, pondName: string, v: CliqView): Out {
  return {
    data: { step: "hi", channel: v.channel },
    lines: [
      `Linked to #${v.channel}. Squeak is posting a test line there. Cliq setup, step 5 of 5: say hi. ${RUN_THE_NEXT_LINE}`,
      `Ask your person to say "hi" in #${v.channel} in Cliq, then run the Next line (it waits up to ${waitSeconds(c)} seconds).`,
      `The Room of ${pondName} before now is not copied; from now on it is mirrored.`,
    ],
    next: "squeak cliq connect --check",
  };
}

function checkStep(s: Session, v: CliqView): Out {
  const t = v.test;
  const ch = `#${v.channel ?? "the channel"}`;
  if (v.state === "live") {
    return {
      data: { step: "live", result: "pass", test: t },
      lines: [
        `PASS: both directions work. Squeak posted in ${ch} as the bot${t?.who ? `, and heard "hi" from ${t.who}` : ""}.`,
        `The Room of ${s.pond().name} is now mirrored to Cliq ${ch}: messages both ways with each Duck's own name and picture, @mentions, Questions for a person (answer with "q1 <answer>") and Task cards.`,
      ],
      next: "squeak cliq status",
    };
  }
  const fail = (what: string, why: string, next: string, more: string[] = []): Out => ({
    data: { step: v.step, result: "fail", test: t },
    lines: [`FAIL (${what}): ${why}`],
    next,
    ...(more.length ? { more } : {}),
    exitCode: 1,
  });
  if (v.reason === "stale_incoming" || v.reason === "stale_participation") {
    const piece = v.reason === "stale_incoming" ? "incoming" : "participation";
    return fail(
      "handler out of date",
      `${REASON[v.reason]} Ask your person to paste it again in Cliq (Edit Handlers, ${PIECE_NAME[piece]}).`,
      `squeak cliq connect --handler ${piece}`,
      ["squeak cliq connect --check"],
    );
  }
  if (v.reason === "key_refused") {
    return fail("webhook token", REASON.key_refused, "squeak cliq connect --key <token>");
  }
  if (t?.out === "fail" || (t?.out === "pending" && t.error)) {
    return fail(
      "Squeak to Cliq",
      `Cliq did not take the test post${t.error ? ` (${t.error})` : ""}. Is the bot in ${ch}? Ask your person to add it (Integrations, Bots, the bot, Add to channel) and check the channel's unique name.`,
      `squeak cliq connect --channel ${v.channel ?? "<unique-name>"}`,
    );
  }
  if (t?.out === "pending") {
    return fail(
      "Squeak to Cliq",
      `the test post is not confirmed yet. Run the Next line again in a moment.`,
      "squeak cliq connect --check",
    );
  }
  return fail(
    "Cliq to Squeak",
    `Squeak has not heard "hi" in ${ch}. Ask your person to check: the Participation handler is saved; the bot has "Listen to messages" ticked; the bot is in the channel; "Use only threads" is off. Then ask them to say hi again.`,
    "squeak cliq connect --check",
  );
}

// ---- status and disconnect -----------------------------------------------------------------------------------------------

function status(s: Session, v: CliqView): Out {
  if (v.state === "not_connected") {
    return {
      data: { ...v },
      lines: [`Cliq: not connected. The Room of ${s.pond().name} is not mirrored.`],
      next: "squeak cliq connect",
    };
  }
  if (v.state === "setting_up") {
    return {
      data: { ...v },
      lines: [`Cliq: setting up (step ${stepNumber(v.step)} of 5).`],
      next: "squeak cliq connect",
    };
  }
  const n = v.counts;
  const lines = [
    v.state === "paused"
      ? `Cliq: PAUSED. ${v.reason ? REASON[v.reason] : "The mirror stopped."} The Room's lines wait and go out, each once, when it is fixed.`
      : `Cliq: live. The Room of ${s.pond().name} is mirrored to #${v.channel}.`,
    ...(n
      ? [
          `Sent ${n.sent}, waiting ${n.waiting}, unsure ${n.unsure} (may or may not have reached Cliq; Squeak never sends them again), failed ${n.failed}, not recorded from Cliq ${n.dropped}${v.lastDropped ? ` (last: ${v.lastDropped.reason})` : ""}.`,
        ]
      : []),
  ];
  let next = "squeak cliq status";
  if (v.reason === "key_refused") next = "squeak cliq connect --key <token>";
  else if (v.reason === "stale_incoming") next = "squeak cliq connect --handler incoming";
  else if (v.reason === "stale_participation") next = "squeak cliq connect --handler participation";
  return {
    data: { ...v },
    lines:
      v.state === "paused"
        ? [...lines, "Ask your person to paste the handler or token again in Cliq; Squeak notices on its own."]
        : lines,
    next,
  };
}

const stepNumber = (step: CliqView["step"]): number => ({ bot: 1, handlers: 2, channel: 4, hi: 5, live: 5 })[step];

function disconnect(s: Session, v: CliqView): Out {
  return {
    data: { ...v },
    lines: [
      `Disconnected. ${s.pond().name} is no longer mirrored to Cliq, and Squeak forgot the bot's token and signing key.`,
      "Squeak never changes Cliq itself: your person may delete the bot, its handlers or the channel there.",
    ],
    next: "squeak cliq status",
  };
}
