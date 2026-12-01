// The HookIngress voice control routes (`/control/voice*`: who a call rings, samples, the realistic-voice install, call
// state and history, gateway pairing), moved out of its ladder unchanged. It owns parsing and error sentences only; the
// voice behaviour lives behind `IngressControl`. It must never log a pairing code or read the control beyond a route's need.
import { json, text } from "../../shared/router.js";
import { isSpeechSpeed } from "../../voice/time-stretch.js";
import { isEngineId, type EngineId } from "../../voice/voice-engines.js";
import type { ControlCall, ControlReply, ControlRoutes } from "./http-adapter.js";

const NOT_AN_ENGINE = "That is not a voice engine.";
const GATEWAY_PATHS = ["pair", "approve", "claim", "update", "check"].map((verb) => `/control/voice/gateway/${verb}`);

export function registerVoiceRoutes(routes: ControlRoutes): void {
  routes.route(["POST"], "/control/voice/preview", async (c) => {
    if (c.method !== "POST") return text("method not allowed", 405);
    const preview = c.control.voice?.preview;
    if (!preview) return text("voice preview unavailable", 404);
    const read = await c.body("strict");
    if (!read.ok) return read.reply;
    const parsed = read.value;
    const keys = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? Object.keys(parsed) : [];
    const asked = parsed as { voice?: unknown; engine?: unknown; speed?: unknown };
    // `{ voice }`, `{ voice, engine }` or with a `speed`: the engine's own list decides whether the voice is one it has.
    if (
      !keys.includes("voice") ||
      keys.some((key) => key !== "voice" && key !== "engine" && key !== "speed") ||
      typeof asked.voice !== "string" ||
      !/^[A-Za-z0-9_]{1,40}$/.test(asked.voice) ||
      (asked.engine !== undefined && !isEngineId(asked.engine)) ||
      (asked.speed !== undefined && !isSpeechSpeed(asked.speed))
    ) {
      return text("invalid voice", 400);
    }
    try {
      const wav = await preview(asked.voice, asked.engine as EngineId | undefined, asked.speed as number | undefined);
      if (c.closed()) return undefined;
      if (!wav) return text("voice preview could not be made", 503);
      return {
        status: 200,
        kind: "raw",
        headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store" },
        body: wav,
      };
    } catch {
      return c.closed() ? undefined : text("voice preview failed", 500);
    }
  });

  routes.route(["GET", "POST"], "/control/voice/natural/setup", async (c) => {
    if (c.method !== "GET" && c.method !== "POST") return text("method not allowed", 405);
    const natural = c.control.voiceNatural;
    if (!natural) return text("voice setup unavailable", 503);
    if (c.method === "GET") {
      const asked = c.query.get("engine");
      if (asked !== null && !isEngineId(asked)) return json({ error: NOT_AN_ENGINE }, 400);
      return json(natural.status(asked ?? undefined));
    }
    const read = await c.body("small");
    if (!read.ok) return read.reply;
    try {
      const engine = (read.value as { engine?: unknown } | null)?.engine;
      if (engine !== undefined && !isEngineId(engine)) return json({ error: NOT_AN_ENGINE }, 400);
      const started = natural.start(engine);
      if (!started.ok) return json({ error: started.reason }, 400);
      return json(natural.status(engine));
    } catch {
      // The ladder ran this inside the body reader's parse guard: a throw here answered like bad JSON.
      return text("bad json", 400);
    }
  });

  routes.route(["POST"], "/control/voice/natural/remove", async (c) => {
    if (c.method !== "POST") return text("method not allowed", 405);
    const remove = c.control.voiceNatural?.remove;
    if (!remove) return text("voice setup unavailable", 503);
    const read = await c.body("small");
    if (!read.ok) return read.reply;
    try {
      const engine = (read.value as { engine?: unknown } | null)?.engine;
      if (!isEngineId(engine)) return json({ error: NOT_AN_ENGINE }, 400);
      const removed = remove(engine);
      if (!removed.ok) return json({ error: removed.reason }, 400);
      return json({ ok: true });
    } catch {
      return text("bad json", 400);
    }
  });

  routes.route(["GET"], "/control/voice/busy", (c) => {
    if (c.method !== "GET") return text("method not allowed", 405);
    const busy = c.control.voiceBusy;
    if (!busy) return text("call state unavailable", 503);
    return json(busy.call(c.control));
  });

  routes.route(["GET"], "/control/voice/calls", async (c) => {
    if (c.method !== "GET") return text("method not allowed", 405);
    const calls = c.control.voiceCalls;
    if (!calls) return text("call history unavailable", 503);
    try {
      return json(await Promise.resolve().then(() => calls.call(c.control)));
    } catch {
      return text("call history failed", 500);
    }
  });

  routes.route(["GET"], "/control/voice/gateway", gateway);
  for (const pattern of GATEWAY_PATHS) routes.route(["POST"], pattern, gateway);

  routes.route(["GET", "POST"], "/control/voice", async (c) => {
    const voice = c.control.voice;
    if (c.method !== "GET" && c.method !== "POST") return text("method not allowed", 405);
    if (!voice) return text("voice settings unavailable", 503);
    if (c.method === "GET") return json(voice.read());
    const read = await c.body("lenient");
    if (!read.ok) return read.reply;
    try {
      const outcome = await Promise.resolve().then(() => voice.apply(read.value));
      return outcome.ok ? json(outcome.state) : json({ error: outcome.reason }, 400);
    } catch {
      return text("voice settings failed", 500);
    }
  });
}

/** The Home Assistant gateway pairing routes: `GET /control/voice/gateway` and `POST` for pair, approve, claim, update, check. */
async function gateway(c: ControlCall): Promise<ControlReply | undefined> {
  const pairing = c.control.voiceGateway;
  const wanted = c.pathname === "/control/voice/gateway" ? "GET" : "POST";
  if (c.method !== wanted) return text("method not allowed", 405);
  if (!pairing) return text("gateway pairing unavailable", 503);
  if (wanted === "GET") return json(pairing.read());
  const read = await c.body("lenient");
  if (!read.ok) return read.reply;
  const parsed = read.value;
  if (c.pathname === "/control/voice/gateway/pair") {
    const made = pairing.pair();
    if (!made.ok) return json({ error: made.reason }, made.unavailable ? 503 : 400);
    return json({ ok: true, code: made.code, expiresAt: made.expiresAt });
  }
  const keys = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed) : [];
  if (c.pathname === "/control/voice/gateway/check") {
    const check = pairing.check;
    if (!check) return text("not found", 404);
    if (keys.length !== 0) return json({ error: "Nothing to send: the body is {}." }, 400);
    try {
      const outcome = await Promise.resolve().then(() => check());
      if (!outcome.ok) return json({ error: outcome.reason }, outcome.status);
      return json({
        ok: true,
        ...(outcome.latestVersion !== undefined ? { latestVersion: outcome.latestVersion } : {}),
        updateAvailable: outcome.updateAvailable,
        ...(outcome.checkedAt !== undefined ? { checkedAt: outcome.checkedAt } : {}),
      });
    } catch {
      return text("gateway check failed", 500);
    }
  }
  if (c.pathname === "/control/voice/gateway/update") {
    const update = pairing.update;
    if (!update) return text("not found", 404);
    if (keys.length !== 0) return json({ error: "Nothing to send: the body is {}." }, 400);
    try {
      const outcome = await Promise.resolve().then(() => update());
      return outcome.ok ? json({ ok: true }) : json({ error: outcome.reason }, outcome.status);
    } catch {
      return text("gateway update failed", 500);
    }
  }
  if (c.pathname === "/control/voice/gateway/claim") {
    const claim = pairing.claim;
    if (!claim) return text("not found", 404);
    const code = (parsed as { code?: unknown } | null)?.code;
    if (keys.length !== 1 || typeof code !== "string" || code.length > 40) {
      return json({ error: "Type the code the add-on shows." }, 400);
    }
    try {
      const outcome = await Promise.resolve().then(() => claim(code));
      if (!outcome.ok) return json({ error: outcome.reason }, outcome.status);
      return json({ ok: true, name: outcome.name, version: outcome.version });
    } catch {
      return text("gateway pairing failed", 500);
    }
  }
  const approve = (parsed as { approve?: unknown } | null)?.approve;
  if (keys.length !== 1 || typeof approve !== "boolean")
    return json({ error: "Say whether to approve or decline." }, 400);
  try {
    const outcome = await Promise.resolve().then(() => pairing.approve(approve));
    return outcome.ok ? json({ ok: true }) : json({ error: outcome.reason }, 400);
  } catch {
    return text("gateway pairing failed", 500);
  }
}
