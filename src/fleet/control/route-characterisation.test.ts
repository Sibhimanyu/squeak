import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { HookIngressServer, type IngressControl } from "../hook-ingress.js";

/**
 * Characterisation of the HookIngress HTTP surface (spec 04, slice 04.5): every route in the control ladder with its
 * status without and with the token and the absence of any CORS header, plus the exact bytes, headers and error
 * sentences of the voice and power routes. Written against the ladder and kept unchanged while those routes move to
 * `control/voice.ts` and `control/power.ts`: it must stay green, so the move changes nothing on the wire.
 */

let server: HookIngressServer;
let port = 0;
let token = "";
let dir = "";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const found = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(found));
    });
  });
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ingress-characterisation-"));
  port = await freePort();
  server = new HookIngressServer({
    port,
    tokenPath: path.join(dir, "hook-token"),
    onEvent: () => undefined,
    readState: () => ({ chats: [] }),
  });
  await server.start();
  token = fs.readFileSync(path.join(dir, "hook-token"), "utf8").trim();
});

afterAll(async () => {
  await server.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

interface Answer {
  status: number;
  text: string;
  headers: Headers;
}

async function send(
  method: string,
  url: string,
  options: { auth?: boolean | string; body?: string; control?: Partial<IngressControl> | null } = {},
): Promise<Answer> {
  if (options.control !== undefined) {
    server.setControl(
      options.control === null ? null : ({ sessionMessage: () => null, ...options.control } as IngressControl),
    );
  }
  const headers: Record<string, string> = {};
  if (options.auth === true) headers["x-squeak-token"] = token;
  else if (typeof options.auth === "string") headers["x-squeak-token"] = options.auth;
  const res = await fetch(`http://127.0.0.1:${port}${url}`, {
    method,
    headers,
    ...(options.body !== undefined ? { body: options.body } : {}),
  });
  return { status: res.status, text: await res.text(), headers: res.headers };
}

function expectNoCors(answer: Answer): void {
  answer.headers.forEach((_value, name) => {
    expect(name.startsWith("access-control-"), `unexpected ${name}`).toBe(false);
  });
}

const emptyControl = (): Partial<IngressControl> => ({});

// Every path the control ladder serves, one concrete example each (a regex route gets an id).
const PATHS = [
  "/control/remote/account/link",
  "/control/remote/account/settings",
  "/control/remote/account/avatar",
  "/control/remote/account",
  "/control/remote/account/unlink",
  "/control/remote/status",
  "/control/remote/approve/dev1",
  "/control/remote/reject/dev1",
  "/control/remote/revoke/dev1",
  "/control/remote/reset",
  "/control/cloud",
  "/control/cloud/sign-in",
  "/control/workspaces",
  "/control/chats",
  "/control/workspace-repos",
  "/control/workspace-action",
  "/control/models",
  "/control/flags",
  "/control/power/rule",
  "/control/power",
  "/control/heat/fan-rule",
  "/control/keep-awake/lid-rule",
  "/control/keep-awake",
  "/control/hooks",
  "/control/hooks/install",
  "/control/hooks/uninstall",
  "/control/hotspot",
  "/control/hands/grants",
  "/control/usage/claude-refresh",
  "/control/claude-accounts",
  "/control/notify",
  "/control/send-default",
  "/control/presets",
  "/control/voice/preview",
  "/control/voice/natural/setup",
  "/control/voice/natural/remove",
  "/control/voice/busy",
  "/control/voice/calls",
  "/control/voice/gateway",
  "/control/voice/gateway/pair",
  "/control/voice/gateway/approve",
  "/control/voice/gateway/claim",
  "/control/voice/gateway/update",
  "/control/voice/gateway/check",
  "/control/voice",
  "/control/telegram/avatar",
  "/control/cliq/handlers",
  "/control/cliq/handlers/regenerate",
  "/control/cliq/handlers/retry",
  "/control/channels",
  "/control/telegram/candidates",
  "/control/telegram/test",
  "/control/session/s1/subagent/abcdefgh/activity",
  "/control/session/s1/queue",
  "/control/session/s1/queue/m1/promote",
  "/control/session/s1/queue/m1/cancel",
  "/control/session/s1/project",
  "/control/session/s1/archive",
  "/control/session/s1/changes",
  "/control/session/s1/changes/file?path=a.ts",
  "/control/session/s1/message",
  "/control/session/s1/reply",
  "/control/session/s1/activity",
  "/control/session/s1/transcript",
  "/control/session/s1/question",
  "/control/session/s1/answer",
  "/control/session/s1/stop",
  "/control/session/s1/setup",
  "/control/session/s1/pr",
  "/control/session/s1/stop-retrying",
  // Near misses: none is a route.
  "/control/voice/",
  "/control/voice/gateway/other",
  "/control/power/other",
  "/control/nope",
  "/control/",
];
const METHODS = ["GET", "POST", "DELETE", "OPTIONS"];

// path -> status for GET, POST, DELETE, OPTIONS with the token and an empty control (what each route answers when
// nothing behind it is wired: the precedence of 405, 503 and 404 per route).
const EXPECTED_EMPTY: Record<string, number[]> = {
  "/control/remote/account/link": [503, 503, 503, 503],
  "/control/remote/account/settings": [503, 503, 503, 503],
  "/control/remote/account/avatar": [503, 503, 503, 503],
  "/control/remote/account": [503, 503, 503, 503],
  "/control/remote/account/unlink": [503, 503, 503, 503],
  "/control/remote/status": [503, 503, 503, 503],
  "/control/remote/approve/dev1": [503, 503, 503, 503],
  "/control/remote/reject/dev1": [503, 503, 503, 503],
  "/control/remote/revoke/dev1": [503, 503, 503, 503],
  "/control/remote/reset": [503, 503, 503, 503],
  "/control/cloud": [503, 503, 405, 405],
  "/control/cloud/sign-in": [503, 503, 405, 405],
  "/control/workspaces": [503, 405, 405, 405],
  "/control/chats": [405, 503, 405, 405],
  "/control/workspace-repos": [503, 405, 405, 405],
  "/control/workspace-action": [405, 503, 405, 405],
  "/control/models": [503, 503, 503, 503],
  "/control/flags": [503, 503, 503, 503],
  "/control/power/rule": [503, 503, 503, 503],
  "/control/power": [503, 503, 503, 503],
  "/control/heat/fan-rule": [503, 503, 503, 503],
  "/control/keep-awake/lid-rule": [503, 503, 503, 503],
  "/control/keep-awake": [405, 503, 405, 405],
  "/control/hooks": [503, 405, 405, 405],
  "/control/hooks/install": [405, 503, 405, 405],
  "/control/hooks/uninstall": [405, 503, 405, 405],
  "/control/hotspot": [405, 503, 405, 405],
  "/control/hands/grants": [503, 405, 405, 405],
  "/control/usage/claude-refresh": [405, 503, 405, 405],
  "/control/claude-accounts": [503, 503, 405, 405],
  "/control/notify": [503, 503, 405, 405],
  "/control/send-default": [503, 503, 405, 405],
  "/control/presets": [503, 503, 405, 405],
  "/control/voice/preview": [405, 404, 405, 405],
  "/control/voice/natural/setup": [503, 503, 405, 405],
  "/control/voice/natural/remove": [405, 503, 405, 405],
  "/control/voice/busy": [503, 405, 405, 405],
  "/control/voice/calls": [503, 405, 405, 405],
  "/control/voice/gateway": [503, 405, 405, 405],
  "/control/voice/gateway/pair": [405, 503, 405, 405],
  "/control/voice/gateway/approve": [405, 503, 405, 405],
  "/control/voice/gateway/claim": [405, 503, 405, 405],
  "/control/voice/gateway/update": [405, 503, 405, 405],
  "/control/voice/gateway/check": [405, 503, 405, 405],
  "/control/voice": [503, 503, 405, 405],
  "/control/telegram/avatar": [405, 503, 405, 405],
  "/control/cliq/handlers": [503, 405, 405, 405],
  "/control/cliq/handlers/regenerate": [405, 503, 405, 405],
  "/control/cliq/handlers/retry": [405, 503, 405, 405],
  "/control/channels": [503, 405, 405, 405],
  "/control/telegram/candidates": [503, 405, 405, 405],
  "/control/telegram/test": [405, 503, 405, 405],
  "/control/session/s1/subagent/abcdefgh/activity": [503, 405, 405, 405],
  "/control/session/s1/queue": [503, 405, 405, 405],
  "/control/session/s1/queue/m1/promote": [405, 503, 405, 405],
  "/control/session/s1/queue/m1/cancel": [405, 503, 405, 405],
  "/control/session/s1/project": [405, 503, 405, 405],
  "/control/session/s1/archive": [405, 503, 405, 405],
  "/control/session/s1/changes": [503, 405, 405, 405],
  "/control/session/s1/changes/file?path=a.ts": [503, 405, 405, 405],
  "/control/session/s1/message": [200, 405, 405, 405],
  "/control/session/s1/reply": [405, 400, 405, 405],
  "/control/session/s1/activity": [503, 405, 405, 405],
  "/control/session/s1/transcript": [503, 405, 405, 405],
  "/control/session/s1/question": [503, 405, 405, 405],
  "/control/session/s1/answer": [405, 503, 405, 405],
  "/control/session/s1/stop": [405, 503, 405, 405],
  "/control/session/s1/setup": [405, 503, 405, 405],
  "/control/session/s1/pr": [405, 503, 405, 405],
  "/control/session/s1/stop-retrying": [405, 503, 405, 405],
  "/control/voice/": [404, 404, 404, 404],
  "/control/voice/gateway/other": [404, 404, 404, 404],
  "/control/power/other": [404, 404, 404, 404],
  "/control/nope": [404, 404, 404, 404],
  "/control/": [404, 404, 404, 404],
};

describe("HookIngress control ladder, every route", () => {
  it("refuses every route and method without the token, with 403 forbidden and no CORS header", async () => {
    const bad: string[] = [];
    for (const p of PATHS) {
      for (const method of METHODS) {
        for (const auth of [false, "wrong-token"] as const) {
          const answer = await send(method, p, {
            auth,
            ...(method === "POST" ? { body: "{}" } : {}),
            control: emptyControl(),
          });
          if (answer.status !== 403 || answer.text !== "forbidden") bad.push(`${method} ${p} ${answer.status}`);
          expectNoCors(answer);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("answers each route with the token and nothing wired as it always has", async () => {
    const seen: Record<string, number[]> = {};
    for (const p of PATHS) {
      for (const method of METHODS) {
        const answer = await send(method, p, {
          auth: true,
          ...(method === "POST" ? { body: "{}" } : {}),
          control: emptyControl(),
        });
        (seen[p] ??= []).push(answer.status);
        expectNoCors(answer);
      }
    }
    expect(seen).toEqual(EXPECTED_EMPTY);
  });

  it("answers 503 for the whole control surface when no control is wired", async () => {
    for (const p of ["/control/voice", "/control/power", "/control/nope"]) {
      const answer = await send("GET", p, { auth: true, control: null });
      expect(answer.status).toBe(503);
      expect(answer.text).toBe("control unavailable");
    }
  });
});

const JSON_HEADERS = { "content-type": "application/json", "cache-control": "no-store" };

function expectJson(answer: Answer, status: number, value: unknown): void {
  expect(answer.status).toBe(status);
  expect(answer.headers.get("content-type")).toBe(JSON_HEADERS["content-type"]);
  expect(answer.headers.get("cache-control")).toBe(JSON_HEADERS["cache-control"]);
  expect(JSON.parse(answer.text)).toEqual(value);
  expectNoCors(answer);
}

function expectText(answer: Answer, status: number, text: string): void {
  expect(answer.status).toBe(status);
  expect(answer.text).toBe(text);
  expect(answer.headers.get("content-type")).toBe("text/plain");
  expectNoCors(answer);
}

const post = (url: string, body: string, control: Partial<IngressControl>) =>
  send("POST", url, { auth: true, body, control });
const get = (url: string, control: Partial<IngressControl>) => send("GET", url, { auth: true, control });

describe("power routes, exact answers", () => {
  it("serves the energy rule for any method, else 503", async () => {
    const rule = { path: "/etc/sudoers.d/squeak-power", rule: "x ALL=(root) NOPASSWD: /usr/bin/pmset" };
    for (const method of ["GET", "POST", "DELETE"]) {
      expectJson(
        await send(method, "/control/power/rule", { auth: true, control: { powerRule: () => rule } }),
        200,
        rule,
      );
    }
    expectText(await get("/control/power/rule", { powerRule: () => null }), 503, "power rule unavailable");
    expectText(await get("/control/power/rule", {}), 503, "power rule unavailable");
    expectText(await get("/control/power/rule?x=1", {}), 503, "power rule unavailable");
  });

  it("applies a choice through control.power with its own this", async () => {
    const seen: unknown[] = [];
    const selves: unknown[] = [];
    const control: Partial<IngressControl> = {
      power(this: unknown, choice: unknown) {
        selves.push(this);
        seen.push(choice);
        return Promise.resolve(choice === "good" ? { ok: true as const } : { ok: false as const, reason: "Pick one." });
      },
    };
    expectJson(await post("/control/power", '{"choice":"good"}', control), 200, { ok: true });
    expectJson(await post("/control/power", '{"choice":"bad"}', control), 400, { error: "Pick one." });
    expectJson(await post("/control/power", "{}", control), 400, { error: "Pick one." });
    expectJson(await post("/control/power", "", control), 400, { error: "Pick one." });
    expectJson(await post("/control/power", "[1]", control), 400, { error: "Pick one." });
    expectJson(await post("/control/power", "null", control), 400, { error: "Pick one." });
    expect(seen).toEqual(["good", "bad", undefined, undefined, undefined, undefined]);
    expect(selves).toHaveLength(6);
    for (const bound of selves) expect(bound).toHaveProperty("power");
    expectText(await post("/control/power", "{nope", control), 400, "bad json");
    expectText(await post("/control/power", `{"choice":"${"a".repeat(300_000)}"}`, control), 413, "payload too large");
  });

  it("answers 405 for another method when wired, 503 when not, 500 when it throws", async () => {
    const wired: Partial<IngressControl> = { power: () => Promise.resolve({ ok: true as const }) };
    expectText(await get("/control/power", wired), 405, "method not allowed");
    expectText(await send("DELETE", "/control/power", { auth: true, control: wired }), 405, "method not allowed");
    expectText(await get("/control/power", {}), 503, "power unavailable");
    expectText(await post("/control/power", "{}", {}), 503, "power unavailable");
    expectText(
      await post("/control/power", "{}", { power: () => Promise.reject(new Error("boom")) }),
      500,
      "power change failed",
    );
  });

  it("serves the fan and lid rules and refuses without them", async () => {
    const fan = { path: "/etc/sudoers.d/squeak-fan", rule: "r", helperPath: "/usr/local/bin/squeak-fan" };
    const lid = { path: "/etc/sudoers.d/squeak-lid", rule: "l" };
    expectJson(await get("/control/heat/fan-rule", { fanRule: () => fan }), 200, fan);
    expectText(await get("/control/heat/fan-rule", { fanRule: () => null }), 503, "fan rule unavailable");
    expectText(await get("/control/heat/fan-rule", {}), 503, "fan rule unavailable");
    expectJson(await get("/control/keep-awake/lid-rule", { lidRule: () => lid }), 200, lid);
    expectText(await get("/control/keep-awake/lid-rule", { lidRule: () => null }), 503, "lid rule unavailable");
    expectText(await get("/control/keep-awake/lid-rule", {}), 503, "lid rule unavailable");
  });

  it("starts and ends an awake session", async () => {
    const seen: unknown[] = [];
    const control: Partial<IngressControl> = {
      awake: ((body: unknown) => {
        seen.push(body);
        const asked = (body as { minutes?: unknown } | null)?.minutes;
        if (asked === "bad") return { ok: false as const, reason: "No." };
        if (asked === "boom") throw new Error("x");
        if (asked === "later") return Promise.reject(new Error("x"));
        return { ok: true as const, state: asked === 0 ? null : { until: 5 } };
      }) as NonNullable<IngressControl["awake"]>,
    };
    expectJson(await post("/control/keep-awake", '{"minutes":5}', control), 200, {
      keepAwake: true,
      awake: { until: 5 },
    });
    expectJson(await post("/control/keep-awake", '{"minutes":0}', control), 200, { keepAwake: false, awake: null });
    expectJson(await post("/control/keep-awake", "", control), 200, { keepAwake: true, awake: { until: 5 } });
    expectJson(await post("/control/keep-awake", '{"minutes":"bad"}', control), 400, { error: "No." });
    expectText(await post("/control/keep-awake", '{"minutes":"later"}', control), 500, "keep awake failed");
    expectText(await post("/control/keep-awake", "{nope", control), 400, "bad json");
    expectText(await post("/control/keep-awake", `{"a":"${"a".repeat(300_000)}"}`, control), 413, "payload too large");
    expect(seen[2]).toEqual({});
    expectText(await get("/control/keep-awake", control), 405, "method not allowed");
    expectText(await get("/control/keep-awake", {}), 405, "method not allowed");
    expectText(await post("/control/keep-awake", "{}", {}), 503, "keep awake unavailable");
  });
});

describe("voice routes, exact answers", () => {
  it("reads and sets who a call rings", async () => {
    const applied: unknown[] = [];
    const control: Partial<IngressControl> = {
      voice: {
        read: () => ({ mode: "call" }),
        apply: (request) => {
          applied.push(request);
          const callee = (request as { callee?: unknown } | null)?.callee;
          if (callee === "bad") return { ok: false as const, reason: "No such extension." };
          if (callee === "later") return Promise.reject(new Error("x"));
          return Promise.resolve({ ok: true as const, state: { mode: "call", callee } });
        },
      },
    };
    expectJson(await get("/control/voice", control), 200, { mode: "call" });
    expectJson(await get("/control/voice?x=1", control), 200, { mode: "call" });
    expectJson(await post("/control/voice", '{"callee":"101"}', control), 200, { mode: "call", callee: "101" });
    expectJson(await post("/control/voice", "", control), 200, { mode: "call" });
    expect(applied[1]).toEqual({});
    expectJson(await post("/control/voice", '{"callee":"bad"}', control), 400, { error: "No such extension." });
    expectText(await post("/control/voice", '{"callee":"later"}', control), 500, "voice settings failed");
    expectText(await post("/control/voice", "{nope", control), 400, "bad json");
    expectText(await post("/control/voice", `{"a":"${"a".repeat(300_000)}"}`, control), 413, "payload too large");
    expectText(await send("DELETE", "/control/voice", { auth: true, control }), 405, "method not allowed");
    expectText(await send("OPTIONS", "/control/voice", { auth: true, control }), 405, "method not allowed");
    expectText(await get("/control/voice", {}), 503, "voice settings unavailable");
    expectText(await post("/control/voice", "{}", {}), 503, "voice settings unavailable");
    expectText(await send("DELETE", "/control/voice", { auth: true, control: {} }), 405, "method not allowed");
  });

  it("makes a voice sample: validation, the audio headers, and each failure sentence", async () => {
    const seen: unknown[][] = [];
    const control: Partial<IngressControl> = {
      voice: {
        read: () => null,
        apply: () => ({ ok: false as const, reason: "" }),
        preview: (...args: [string, string?, number?]) => {
          seen.push(args);
          if (args[0] === "af_none") return Promise.resolve(null);
          if (args[0] === "af_boom") return Promise.reject(new Error("x"));
          return Promise.resolve(Buffer.from("RIFFwav"));
        },
      },
    };
    const sample = await post("/control/voice/preview", '{"voice":"af_heart","engine":"kokoro","speed":1.1}', control);
    expect(sample.status).toBe(200);
    expect(sample.headers.get("content-type")).toBe("audio/wav");
    expect(sample.headers.get("cache-control")).toBe("no-store");
    expect(sample.text).toBe("RIFFwav");
    expectNoCors(sample);
    expect(seen[0]).toEqual(["af_heart", "kokoro", 1.1]);
    await post("/control/voice/preview", '{"voice":"af_heart"}', control);
    expect(seen[1]).toEqual(["af_heart", undefined, undefined]);
    expectText(
      await post("/control/voice/preview", '{"voice":"af_none"}', control),
      503,
      "voice preview could not be made",
    );
    expectText(await post("/control/voice/preview", '{"voice":"af_boom"}', control), 500, "voice preview failed");
    for (const bad of [
      "{}",
      '{"voice":1}',
      '{"voice":"a b"}',
      `{"voice":"${"a".repeat(41)}"}`,
      '{"voice":"af_heart","text":"x"}',
      '{"voice":"af_heart","engine":"nope"}',
      '{"voice":"af_heart","speed":"fast"}',
      "[]",
      "null",
      '"x"',
    ]) {
      expectText(await post("/control/voice/preview", bad, control), 400, "invalid voice");
    }
    expectText(await post("/control/voice/preview", "", control), 400, "bad json");
    expectText(await post("/control/voice/preview", "{nope", control), 400, "bad json");
    expectText(
      await post("/control/voice/preview", `{"voice":"${"a".repeat(300_000)}"}`, control),
      413,
      "payload too large",
    );
    expectText(await get("/control/voice/preview", control), 405, "method not allowed");
    expectText(await get("/control/voice/preview", {}), 405, "method not allowed");
    expectText(await post("/control/voice/preview", '{"voice":"af_heart"}', {}), 404, "voice preview unavailable");
    expectText(
      await post("/control/voice/preview", '{"voice":"af_heart"}', {
        voice: { read: () => null, apply: () => ({ ok: false as const, reason: "" }) },
      }),
      404,
      "voice preview unavailable",
    );
  });

  it("runs the realistic voice install and removal", async () => {
    const started: unknown[] = [];
    const removed: unknown[] = [];
    const control: Partial<IngressControl> = {
      voiceNatural: {
        status: (engine) => ({ engine: engine ?? "kokoro", state: "idle" }),
        start: (engine) => {
          started.push(engine);
          return engine === undefined || engine === "kokoro"
            ? { ok: true as const }
            : { ok: false as const, reason: "Already installed." };
        },
        remove: (engine) => {
          removed.push(engine);
          return engine === "kokoro" ? { ok: false as const, reason: "In use." } : { ok: true as const };
        },
      },
    };
    const url = "/control/voice/natural/setup";
    expectJson(await get(url, control), 200, { engine: "kokoro", state: "idle" });
    expectJson(await get(`${url}?engine=qwen3`, control), 200, { engine: "qwen3", state: "idle" });
    expectJson(await get(`${url}?engine=nope`, control), 400, { error: "That is not a voice engine." });
    expectJson(await post(url, "", control), 200, { engine: "kokoro", state: "idle" });
    expectJson(await post(url, "[1]", control), 200, { engine: "kokoro", state: "idle" });
    expectJson(await post(url, '{"engine":"qwen3"}', control), 400, { error: "Already installed." });
    expectJson(await post(url, '{"engine":"nope"}', control), 400, { error: "That is not a voice engine." });
    expect(started).toEqual([undefined, undefined, "qwen3"]);
    expectText(await post(url, "{nope", control), 400, "bad json");
    expectText(await post(url, `{"a":"${"a".repeat(5000)}"}`, control), 413, "payload too large");
    expectText(await send("DELETE", url, { auth: true, control }), 405, "method not allowed");
    expectText(await get(url, {}), 503, "voice setup unavailable");
    expectText(await send("DELETE", url, { auth: true, control: {} }), 405, "method not allowed");

    const remove = "/control/voice/natural/remove";
    expectJson(await post(remove, '{"engine":"qwen3"}', control), 200, { ok: true });
    expectJson(await post(remove, '{"engine":"kokoro"}', control), 400, { error: "In use." });
    expectJson(await post(remove, "{}", control), 400, { error: "That is not a voice engine." });
    expectJson(await post(remove, '{"engine":"nope"}', control), 400, { error: "That is not a voice engine." });
    expect(removed).toEqual(["qwen3", "kokoro"]);
    expectText(await post(remove, "{nope", control), 400, "bad json");
    expectText(await get(remove, control), 405, "method not allowed");
    expectText(await post(remove, '{"engine":"qwen3"}', {}), 503, "voice setup unavailable");
    expectText(
      await post(remove, '{"engine":"qwen3"}', {
        voiceNatural: { status: () => null, start: () => ({ ok: true as const }) },
      }),
      503,
      "voice setup unavailable",
    );
  });

  it("answers the call state and history", async () => {
    const selves: unknown[] = [];
    const control: Partial<IngressControl> = {
      voiceBusy: function (this: unknown) {
        selves.push(this);
        return { busy: true, since: 7 };
      },
      voiceCalls: function (this: unknown) {
        selves.push(this);
        return Promise.resolve({ calls: [], gatewayLog: null });
      },
    };
    expectJson(await get("/control/voice/busy", control), 200, { busy: true, since: 7 });
    expectJson(await get("/control/voice/calls", control), 200, { calls: [], gatewayLog: null });
    expect(selves).toHaveLength(2);
    for (const bound of selves) expect(bound).toHaveProperty("voiceCalls");
    expectText(await post("/control/voice/busy", "{}", control), 405, "method not allowed");
    expectText(await post("/control/voice/calls", "{}", control), 405, "method not allowed");
    expectText(await get("/control/voice/busy", {}), 503, "call state unavailable");
    expectText(await get("/control/voice/calls", {}), 503, "call history unavailable");
    expectText(
      await get("/control/voice/calls", { voiceCalls: () => Promise.reject(new Error("x")) }),
      500,
      "call history failed",
    );
    expectText(
      await get("/control/voice/calls", {
        voiceCalls: () => {
          throw new Error("x");
        },
      }),
      500,
      "call history failed",
    );
  });

  it("pairs the gateway: reads, pairing, approval, claim, update and check", async () => {
    const calls: string[] = [];
    const control: Partial<IngressControl> = {
      voiceGateway: {
        read: () => ({ pairing: null }),
        pair: () => {
          calls.push("pair");
          return { ok: true as const, code: "ABC", expiresAt: 9 };
        },
        approve: (approve) => {
          calls.push(`approve:${approve}`);
          return Promise.resolve(approve ? { ok: true as const } : { ok: false as const, reason: "Declined." });
        },
        claim: (code) => {
          calls.push(`claim:${code}`);
          return Promise.resolve(
            code === "OK"
              ? { ok: true as const, name: "HA", version: "1.0" }
              : { ok: false as const, reason: "Unknown code.", status: 400 as const },
          );
        },
        update: () => Promise.resolve({ ok: false as const, reason: "No relay.", status: 503 as const }),
        check: () => Promise.resolve({ ok: true as const, latestVersion: "2.0", updateAvailable: true }),
      },
    };
    const base = "/control/voice/gateway";
    expectJson(await get(base, control), 200, { pairing: null });
    expectJson(await post(`${base}/pair`, "{}", control), 200, { ok: true, code: "ABC", expiresAt: 9 });
    expectJson(await post(`${base}/pair`, "", control), 200, { ok: true, code: "ABC", expiresAt: 9 });
    expectText(await post(`${base}/pair`, "{nope", control), 400, "bad json");
    expectJson(await post(`${base}/approve`, '{"approve":true}', control), 200, { ok: true });
    expectJson(await post(`${base}/approve`, '{"approve":false}', control), 400, { error: "Declined." });
    expectJson(await post(`${base}/approve`, '{"approve":"yes"}', control), 400, {
      error: "Say whether to approve or decline.",
    });
    expectJson(await post(`${base}/approve`, '{"approve":true,"x":1}', control), 400, {
      error: "Say whether to approve or decline.",
    });
    expectJson(await post(`${base}/approve`, "{}", control), 400, { error: "Say whether to approve or decline." });
    expectJson(await post(`${base}/claim`, '{"code":"OK"}', control), 200, { ok: true, name: "HA", version: "1.0" });
    expectJson(await post(`${base}/claim`, '{"code":"NO"}', control), 400, { error: "Unknown code." });
    expectJson(await post(`${base}/claim`, "{}", control), 400, { error: "Type the code the add-on shows." });
    expectJson(await post(`${base}/claim`, `{"code":"${"a".repeat(41)}"}`, control), 400, {
      error: "Type the code the add-on shows.",
    });
    expectJson(await post(`${base}/update`, "{}", control), 503, { error: "No relay." });
    expectJson(await post(`${base}/update`, '{"a":1}', control), 400, { error: "Nothing to send: the body is {}." });
    expectJson(await post(`${base}/check`, "{}", control), 200, {
      ok: true,
      latestVersion: "2.0",
      updateAvailable: true,
    });
    expectJson(await post(`${base}/check`, '{"a":1}', control), 400, { error: "Nothing to send: the body is {}." });
    expect(calls).toEqual(["pair", "pair", "approve:true", "approve:false", "claim:OK", "claim:NO"]);
    expectText(await post(base, "{}", control), 405, "method not allowed");
    expectText(await get(`${base}/pair`, control), 405, "method not allowed");
    expectText(await get(`${base}/check`, control), 405, "method not allowed");
    expectText(await get(base, {}), 503, "gateway pairing unavailable");
    expectText(await post(`${base}/pair`, "{}", {}), 503, "gateway pairing unavailable");
  });

  it("answers the gateway's refusals, missing capabilities and failures", async () => {
    const base = "/control/voice/gateway";
    const bare: Partial<IngressControl> = {
      voiceGateway: {
        read: () => null,
        pair: () => ({ ok: false as const, reason: "No database.", unavailable: true }),
        approve: () => Promise.reject(new Error("x")),
      },
    };
    expectJson(await post(`${base}/pair`, "{}", bare), 503, { error: "No database." });
    expectText(await post(`${base}/approve`, '{"approve":true}', bare), 500, "gateway pairing failed");
    for (const missing of ["claim", "update", "check"]) {
      expectText(await post(`${base}/${missing}`, "{}", bare), 404, "not found");
    }
    const refused: Partial<IngressControl> = {
      voiceGateway: {
        read: () => null,
        pair: () => ({ ok: false as const, reason: "Busy." }),
        approve: () => Promise.resolve({ ok: true as const }),
        claim: () => Promise.reject(new Error("x")),
        update: () => Promise.reject(new Error("x")),
        check: () => Promise.resolve({ ok: false as const, reason: "Lookup failed.", status: 502 as const }),
      },
    };
    expectJson(await post(`${base}/pair`, "{}", refused), 400, { error: "Busy." });
    expectText(await post(`${base}/claim`, '{"code":"A"}', refused), 500, "gateway pairing failed");
    expectText(await post(`${base}/update`, "{}", refused), 500, "gateway update failed");
    expectJson(await post(`${base}/check`, "{}", refused), 502, { error: "Lookup failed." });
    expectText(await post(`${base}/check`, `{"a":"${"a".repeat(300_000)}"}`, refused), 413, "payload too large");
  });
});

describe("HookIngress outside the control ladder", () => {
  it("serves /state without a token and 404s everything else", async () => {
    const state = await send("GET", "/state");
    expect(state.status).toBe(200);
    expect(JSON.parse(state.text)).toEqual({ chats: [] });
    expect(state.headers.get("etag")).toBeTruthy();
    expect((await send("GET", "/state?x=1")).status).toBe(200);
    expect((await send("POST", "/state")).status).toBe(404);
    expect((await send("GET", "/nope", { auth: true })).status).toBe(404);
    expect((await send("GET", "/hook", { auth: true })).status).toBe(404);
  });

  it("answers the hook route 403 without the token and 400 for an unknown agent", async () => {
    expect((await send("POST", "/hook", { body: "{}" })).status).toBe(403);
    const withToken = await send("POST", "/hook", { auth: true, body: "{}" });
    expect(withToken.status).toBe(400);
    expect(withToken.text).toBe("unknown agent");
  });
});
