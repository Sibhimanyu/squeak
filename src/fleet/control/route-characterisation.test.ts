import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { HookIngressServer } from "../hook-ingress.js";

// What `setControl` takes, by its own signature, so the file does not name the type the ingress keeps (04.6).
type IngressControl = NonNullable<Parameters<HookIngressServer["setControl"]>[0]>;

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
  "/control/cliq/mirror",
  "/control/cliq/mirror/check",
  "/control/cliq/mirror/bind",
  "/control/cliq/mirror/unbind",
  "/control/cliq/pond",
  "/control/cliq/pond/link",
  "/control/cliq/pond/pause",
  "/control/cliq/pond/unlink",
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
  "/control/cliq/mirror": [503, 405, 405, 405],
  "/control/cliq/mirror/check": [405, 503, 405, 405],
  "/control/cliq/mirror/bind": [405, 503, 405, 405],
  "/control/cliq/mirror/unbind": [405, 503, 405, 405],
  "/control/cliq/pond": [503, 405, 405, 405],
  "/control/cliq/pond/link": [405, 503, 405, 405],
  "/control/cliq/pond/pause": [405, 503, 405, 405],
  "/control/cliq/pond/unlink": [405, 503, 405, 405],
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

// ---- Slice 04.6: the rest of the control ladder (accounts, cloud, chats, settings, channels, sessions) ----
// Written against the ladder before these routes moved to `control/*.ts`; it must stay green after.

const BIG = "a".repeat(300_000);
const boom = (): Promise<never> => Promise.reject(new Error("secret detail"));
const NOT_ALLOWED = "method not allowed";

describe("remote routes, exact answers", () => {
  it("links this Mac: POST only, a 2560-character body, an unreadable body is a refusal in a 200", async () => {
    const seen: unknown[] = [];
    const control: Partial<IngressControl> = {
      remote: (action, device, body) => {
        seen.push([action, device, body]);
        return Promise.resolve({ ok: true, email: "a@b.c" });
      },
    };
    expectJson(await post("/control/remote/account/link", '{"ticket":"t"}', control), 200, {
      ok: true,
      email: "a@b.c",
    });
    expectJson(await post("/control/remote/account/link", '{"token":"k"}', control), 200, { ok: true, email: "a@b.c" });
    expect(seen).toEqual([
      ["account-link", null, { ticket: "t" }],
      ["account-link", null, { token: "k" }],
    ]);
    const unreadable = { ok: false, reason: "That sign-in could not be read. Sign in again." };
    expectJson(await post("/control/remote/account/link", "{nope", control), 200, unreadable);
    expectJson(await post("/control/remote/account/link", "", control), 200, unreadable);
    expect(seen).toHaveLength(2);
    const pad = (total: number): string => `{"ticket":"${"a".repeat(total - 13)}"}`;
    expect(pad(2560)).toHaveLength(2560);
    expectJson(await post("/control/remote/account/link", pad(2560), control), 200, { ok: true, email: "a@b.c" });
    expectText(await post("/control/remote/account/link", pad(2561), control), 413, "payload too large");
    expectText(await get("/control/remote/account/link", control), 405, NOT_ALLOWED);
    expectText(await send("DELETE", "/control/remote/account/link", { auth: true, control }), 405, NOT_ALLOWED);
    expectText(await post("/control/remote/account/link", "{}", {}), 503, "remote unavailable");
    expectText(await post("/control/remote/account/link", "{}", { remote: boom }), 500, "remote failed");
  });

  it("changes the account settings: POST only, a 512-character body, an unreadable body arrives as null", async () => {
    const seen: unknown[] = [];
    const control: Partial<IngressControl> = {
      remote: (action, device, body) => {
        seen.push([action, device, body]);
        return Promise.resolve({ ok: true });
      },
    };
    expectJson(await post("/control/remote/account/settings", '{"askOwnDevices":true}', control), 200, { ok: true });
    expectJson(await post("/control/remote/account/settings", "{nope", control), 200, { ok: true });
    expectJson(await post("/control/remote/account/settings", "", control), 200, { ok: true });
    expect(seen).toEqual([
      ["account-settings", null, { askOwnDevices: true }],
      ["account-settings", null, null],
      ["account-settings", null, null],
    ]);
    const pad = (total: number): string => `{"k":"${"a".repeat(total - 8)}"}`;
    expectJson(await post("/control/remote/account/settings", pad(512), control), 200, { ok: true });
    expectText(await post("/control/remote/account/settings", pad(513), control), 413, "payload too large");
    expectText(await get("/control/remote/account/settings", control), 405, NOT_ALLOWED);
    expectText(await post("/control/remote/account/settings", "{}", {}), 503, "remote unavailable");
    expectText(await post("/control/remote/account/settings", "{}", { remote: boom }), 500, "remote failed");
  });

  it("serves the linked owner's photo as no-store image/jpeg, 404 without one, refresh on ?refresh=1", async () => {
    const seen: unknown[] = [];
    const control: Partial<IngressControl> = {
      remote: (action, device) => {
        seen.push([action, device]);
        return Promise.resolve({ avatar: Buffer.from("jpg") });
      },
    };
    const photo = await get("/control/remote/account/avatar", control);
    expect(photo.status).toBe(200);
    expect(photo.text).toBe("jpg");
    expect(photo.headers.get("content-type")).toBe("image/jpeg");
    expect(photo.headers.get("content-length")).toBe("3");
    expect(photo.headers.get("x-content-type-options")).toBe("nosniff");
    expect(photo.headers.get("cache-control")).toBe("private, no-store");
    expectNoCors(photo);
    await get("/control/remote/account/avatar?refresh=1", control);
    await get("/control/remote/account/avatar?refresh=2", control);
    expect(seen).toEqual([
      ["account-avatar", null],
      ["account-avatar", "refresh"],
      ["account-avatar", null],
    ]);
    expectText(await get("/control/remote/account/avatar", { remote: () => Promise.resolve({}) }), 404, "no photo");
    expectText(await get("/control/remote/account/avatar", { remote: () => Promise.resolve(null) }), 404, "no photo");
    expectText(await post("/control/remote/account/avatar", "{}", control), 405, NOT_ALLOWED);
    expectText(await get("/control/remote/account/avatar", {}), 503, "remote unavailable");
    expectText(await get("/control/remote/account/avatar", { remote: boom }), 500, "remote failed");
  });

  it("reads the account and unlinks it, each by its own method", async () => {
    const seen: unknown[] = [];
    const control: Partial<IngressControl> = {
      remote: (action, device, body) => {
        seen.push([action, device, body]);
        return Promise.resolve({ linked: false });
      },
    };
    expectJson(await get("/control/remote/account", control), 200, { linked: false });
    expectJson(await post("/control/remote/account/unlink", "{}", control), 200, { linked: false });
    expect(seen).toEqual([
      ["account", null, undefined],
      ["account-unlink", null, undefined],
    ]);
    expectText(await post("/control/remote/account", "{}", control), 405, NOT_ALLOWED);
    expectText(await get("/control/remote/account/unlink", control), 405, NOT_ALLOWED);
    expectText(await get("/control/remote/account", {}), 503, "remote unavailable");
    expectText(await get("/control/remote/account", { remote: boom }), 500, "remote failed");
    expectText(await post("/control/remote/account/unlink", "{}", { remote: boom }), 500, "remote failed");
  });

  it("routes the device actions, an id of 1 to 64 safe characters, GET for status and POST for the rest", async () => {
    const seen: unknown[] = [];
    const control: Partial<IngressControl> = {
      remote: (action, device, body) => {
        seen.push([action, device, body]);
        return Promise.resolve({ action });
      },
    };
    expectJson(await get("/control/remote/status", control), 200, { action: "status" });
    expectJson(await get("/control/remote/status/dev_1-A", control), 200, { action: "status" });
    for (const verb of ["approve", "reject", "revoke", "reset"]) {
      expectJson(await post(`/control/remote/${verb}`, "{}", control), 200, { action: verb });
      expectJson(await post(`/control/remote/${verb}/dev1`, "{}", control), 200, { action: verb });
    }
    expect(seen).toEqual([
      ["status", null, undefined],
      ["status", "dev_1-A", undefined],
      ...["approve", "reject", "revoke", "reset"].flatMap((verb) => [
        [verb, null, undefined],
        [verb, "dev1", undefined],
      ]),
    ]);
    expectJson(await post(`/control/remote/approve/${"a".repeat(64)}`, "{}", control), 200, { action: "approve" });
    expectText(await post(`/control/remote/approve/${"a".repeat(65)}`, "{}", control), 404, "not found");
    expectText(await post("/control/remote/approve/a.b", "{}", control), 404, "not found");
    expectText(await post("/control/remote/approve/a/b", "{}", control), 404, "not found");
    expectText(await post("/control/remote/approve/", "{}", control), 404, "not found");
    expectText(await post("/control/remote/nope", "{}", control), 404, "not found");
    expectText(await post("/control/remote/status", "{}", control), 405, NOT_ALLOWED);
    expectText(await get("/control/remote/approve/dev1", control), 405, NOT_ALLOWED);
    expectText(await get("/control/remote/status", {}), 503, "remote unavailable");
    expectText(await get("/control/remote/status", { remote: boom }), 500, "remote failed");
  });
});

describe("cloud routes, exact answers", () => {
  it("hands the method, the path after /control/cloud and the parsed body to the cloud, and answers its status", async () => {
    const seen: unknown[] = [];
    const control: Partial<IngressControl> = {
      cloud: {
        handle: (method, route, body) => {
          seen.push([method, route, body]);
          return Promise.resolve({ status: route === "/a/b" ? 202 : 200, body: { route } });
        },
      },
    };
    expectJson(await get("/control/cloud", control), 200, { route: "" });
    expectJson(await get("/control/cloud/sign-in?x=1", control), 200, { route: "/sign-in" });
    expectJson(await post("/control/cloud/a/b", '{"k":1}', control), 202, { route: "/a/b" });
    expectJson(await post("/control/cloud", "", control), 200, { route: "" });
    expectJson(await post("/control/cloud/x", "[1]", control), 200, { route: "/x" });
    expect(seen).toEqual([
      ["GET", "", null],
      ["GET", "/sign-in", null],
      ["POST", "/a/b", { k: 1 }],
      ["POST", "", {}],
      ["POST", "/x", [1]],
    ]);
    expectText(await post("/control/cloud", "{nope", control), 400, "bad json");
    expectText(await post("/control/cloud", `{"k":"${BIG}"}`, control), 413, "payload too large");
    expectText(await send("DELETE", "/control/cloud", { auth: true, control }), 405, NOT_ALLOWED);
    expectText(await send("OPTIONS", "/control/cloud/x", { auth: true, control }), 405, NOT_ALLOWED);
    // Not a cloud route: three segments, an upper-case or digit segment, a trailing slash.
    for (const url of ["/control/cloud/a/b/c", "/control/cloud/Sign", "/control/cloud/a1", "/control/cloud/"]) {
      expectText(await get(url, control), 404, "not found");
    }
    expect(seen).toHaveLength(5);
    expectText(await get("/control/cloud", {}), 503, "cloud unavailable");
    expectText(await post("/control/cloud/x", "{nope", {}), 503, "cloud unavailable");
    expectJson(await get("/control/cloud", { cloud: { handle: boom } }), 500, { error: "The cloud request failed." });
    expectJson(await post("/control/cloud", "{}", { cloud: { handle: boom } }), 500, {
      error: "The cloud request failed.",
    });
  });
});

describe("workspace and chat routes, exact answers", () => {
  it("lists workspaces and starts a chat with an object body", async () => {
    const started: unknown[] = [];
    const control: Partial<IngressControl> = {
      workspaces: () => [{ id: "w1" }],
      startChat: (body) => {
        started.push(body);
        return Promise.resolve({ ok: true });
      },
    };
    expectJson(await get("/control/workspaces", control), 200, [{ id: "w1" }]);
    expectText(await post("/control/workspaces", "{}", control), 405, NOT_ALLOWED);
    expectJson(await post("/control/chats", '{"workspaceId":"w1","agent":"claude","text":"hi"}', control), 200, {
      ok: true,
    });
    expectJson(await post("/control/chats", "", control), 200, { ok: true });
    expect(started).toEqual([{ workspaceId: "w1", agent: "claude", text: "hi" }, {}]);
    for (const bad of ["[1]", "null", "7", '"s"', "{nope"]) {
      expectText(await post("/control/chats", bad, control), 400, "bad json");
    }
    expectText(await post("/control/chats", `{"k":"${BIG}"}`, control), 413, "payload too large");
    expectText(await get("/control/chats", control), 405, NOT_ALLOWED);
    expectText(await get("/control/workspaces", {}), 503, "workspaces unavailable");
    expectText(await post("/control/chats", "{}", {}), 503, "new chats unavailable");
    expectText(
      await get("/control/workspaces", {
        workspaces: () => {
          throw new Error("secret detail");
        },
      }),
      500,
      "unavailable",
    );
    expectText(await post("/control/chats", "{}", { startChat: boom }), 500, "new chat failed");
  });

  it("lists repositories and runs a workspace action with an object body", async () => {
    const ran: unknown[] = [];
    const control: Partial<IngressControl> = {
      workspaceRepos: () => ({ repos: [] }),
      workspaceAction: (body) => {
        ran.push(body);
        return Promise.resolve({ ok: true });
      },
    };
    expectJson(await get("/control/workspace-repos", control), 200, { repos: [] });
    expectText(await post("/control/workspace-repos", "{}", control), 405, NOT_ALLOWED);
    expectJson(await post("/control/workspace-action", '{"action":"archive","workspaceId":"w"}', control), 200, {
      ok: true,
    });
    expectJson(await post("/control/workspace-action", "", control), 200, { ok: true });
    expect(ran).toEqual([{ action: "archive", workspaceId: "w" }, {}]);
    for (const bad of ["[1]", "null", "{nope"]) {
      expectText(await post("/control/workspace-action", bad, control), 400, "bad json");
    }
    expectText(await post("/control/workspace-action", `{"k":"${BIG}"}`, control), 413, "payload too large");
    expectText(await get("/control/workspace-action", control), 405, NOT_ALLOWED);
    expectText(await get("/control/workspace-repos", {}), 503, "workspace actions unavailable");
    expectText(await post("/control/workspace-action", "{}", {}), 503, "workspace actions unavailable");
    expectText(
      await get("/control/workspace-repos", {
        workspaceRepos: () => {
          throw new Error("secret detail");
        },
      }),
      500,
      "unavailable",
    );
    expectText(
      await post("/control/workspace-action", "{}", { workspaceAction: boom }),
      500,
      "workspace action failed",
    );
  });

  it("lists the models and the flags, read only, any other method refused", async () => {
    const control: Partial<IngressControl> = { chatModels: () => [{ id: "m" }], flags: () => [{ name: "f" }] };
    expectJson(await get("/control/models", control), 200, { models: [{ id: "m" }] });
    expectJson(await get("/control/models?x=1", control), 200, { models: [{ id: "m" }] });
    expectText(await post("/control/models", "{}", control), 405, NOT_ALLOWED);
    expectText(await get("/control/models", {}), 503, "models unavailable");
    expectText(await post("/control/models", "{}", {}), 503, "models unavailable");
    expectText(
      await get("/control/models", {
        chatModels: () => {
          throw new Error("secret detail");
        },
      }),
      500,
      "unavailable",
    );
    expectJson(await get("/control/flags", control), 200, { flags: [{ name: "f" }] });
    expectText(await post("/control/flags", "{}", control), 405, NOT_ALLOWED);
    expectText(await get("/control/flags", {}), 503, "flags unavailable");
    expectText(await post("/control/flags", "{}", {}), 503, "flags unavailable");
  });
});

describe("hooks, hotspot, hands and usage routes, exact answers", () => {
  const status = { state: "installed" };
  const hooks = (extra: Partial<NonNullable<IngressControl["hooks"]>> = {}): NonNullable<IngressControl["hooks"]> => ({
    status: () => status,
    install: () => Promise.resolve({ ok: true, status }),
    uninstall: () => Promise.resolve({ ok: false, reason: "Nothing to remove.", status }),
    ...extra,
  });

  it("answers the hooks routes in the order 405, 503, 404 (add-ons off), then the work", async () => {
    expectJson(await get("/control/hooks", { hooks: hooks() }), 200, status);
    expectJson(await post("/control/hooks/install", "{}", { hooks: hooks() }), 200, { ok: true, status });
    expectJson(await post("/control/hooks/uninstall", "", { hooks: hooks() }), 409, {
      ok: false,
      reason: "Nothing to remove.",
      status,
    });
    expectText(await post("/control/hooks", "{}", { hooks: hooks() }), 405, NOT_ALLOWED);
    expectText(await get("/control/hooks/install", { hooks: hooks() }), 405, NOT_ALLOWED);
    expectText(await get("/control/hooks", {}), 503, "hooks setup unavailable");
    expectText(await post("/control/hooks/install", "{}", {}), 503, "hooks setup unavailable");
    const off = "hooks are part of the Claude Code (external) and Codex (external) add-ons, which are off";
    expectText(await get("/control/hooks", { hooks: hooks({ enabled: () => false }) }), 404, off);
    expectText(await post("/control/hooks/install", "{nope", { hooks: hooks({ enabled: () => false }) }), 404, off);
    expectJson(await get("/control/hooks", { hooks: hooks({ enabled: () => true }) }), 200, status);
    for (const bad of ["{nope", "[1]", "null", "7"]) {
      expectText(await post("/control/hooks/install", bad, { hooks: hooks() }), 400, "bad json");
    }
    expectText(await post("/control/hooks/install", `{"k":"${BIG}"}`, { hooks: hooks() }), 413, "payload too large");
    expectText(
      await get("/control/hooks", {
        hooks: hooks({
          status: () => {
            throw new Error("secret detail");
          },
        }),
      }),
      500,
      "hooks status failed",
    );
    expectText(
      await post("/control/hooks/install", "{}", { hooks: hooks({ install: boom }) }),
      500,
      "hooks setup failed",
    );
    expectText(
      await post("/control/hooks/uninstall", "{}", { hooks: hooks({ uninstall: boom }) }),
      500,
      "hooks setup failed",
    );
  });

  it("sets up the hotspot: a password never leaves, the answer is its state", async () => {
    const seen: unknown[] = [];
    const control: Partial<IngressControl> = {
      hotspot: (request) => {
        seen.push(request);
        return Promise.resolve(
          (request as { name?: string }).name === "bad"
            ? { ok: false as const, reason: "Pick a name." }
            : { ok: true as const, state: { on: true } },
        );
      },
    };
    expectJson(await post("/control/hotspot", '{"name":"n","password":"p"}', control), 200, { hotspot: { on: true } });
    expectJson(await post("/control/hotspot", "", control), 200, { hotspot: { on: true } });
    expectJson(await post("/control/hotspot", '{"name":"bad"}', control), 400, { error: "Pick a name." });
    expectJson(await post("/control/hotspot", "[1]", control), 200, { hotspot: { on: true } });
    expect(seen).toEqual([{ name: "n", password: "p" }, {}, { name: "bad" }, [1]]);
    expectText(await post("/control/hotspot", "{nope", control), 400, "bad json");
    expectText(await post("/control/hotspot", `{"k":"${BIG}"}`, control), 413, "payload too large");
    expectText(await get("/control/hotspot", control), 405, NOT_ALLOWED);
    expectText(await post("/control/hotspot", "{}", {}), 503, "hotspot unavailable");
    expectText(await post("/control/hotspot", "{}", { hotspot: boom }), 500, "hotspot failed");
  });

  it("serves Hands' grants and refreshes Claude's usage, each by one method", async () => {
    expectJson(await get("/control/hands/grants", { handsGrants: () => Promise.resolve({ outdated: true }) }), 200, {
      outdated: true,
    });
    expectText(await post("/control/hands/grants", "{}", { handsGrants: boom }), 405, NOT_ALLOWED);
    expectText(await get("/control/hands/grants", {}), 503, "hands grants unavailable");
    expectText(await get("/control/hands/grants", { handsGrants: boom }), 500, "grants failed");
    expectJson(
      await post("/control/usage/claude-refresh", "{}", { refreshClaudeUsage: () => Promise.resolve({ n: 1 }) }),
      200,
      { n: 1 },
    );
    expectText(await get("/control/usage/claude-refresh", { refreshClaudeUsage: boom }), 405, NOT_ALLOWED);
    expectText(await post("/control/usage/claude-refresh", "{}", {}), 503, "usage refresh unavailable");
    expectText(await post("/control/usage/claude-refresh", "{}", { refreshClaudeUsage: boom }), 500, "refresh failed");
  });
});

describe("settings routes, exact answers", () => {
  it("reads and switches the Claude account", async () => {
    const seen: unknown[] = [];
    const control: Partial<IngressControl> = {
      claudeAccounts: {
        read: () => ({ current: "a" }),
        apply: (request) => {
          seen.push(request);
          return Promise.resolve(
            (request as { use?: string }).use === "x"
              ? { ok: false as const, reason: "No such account." }
              : { ok: true as const, current: "b", state: { s: 1 } },
          );
        },
      },
    };
    expectJson(await get("/control/claude-accounts", control), 200, { current: "a" });
    expectJson(await post("/control/claude-accounts", '{"use":"b"}', control), 200, { current: "b", state: { s: 1 } });
    expectJson(await post("/control/claude-accounts", "", control), 200, { current: "b", state: { s: 1 } });
    expectJson(await post("/control/claude-accounts", '{"use":"x"}', control), 400, { error: "No such account." });
    expect(seen).toEqual([{ use: "b" }, {}, { use: "x" }]);
    expectText(await post("/control/claude-accounts", "{nope", control), 400, "bad json");
    expectText(await post("/control/claude-accounts", `{"k":"${BIG}"}`, control), 413, "payload too large");
    expectText(await send("DELETE", "/control/claude-accounts", { auth: true, control }), 405, NOT_ALLOWED);
    expectText(await get("/control/claude-accounts", {}), 503, "claude accounts unavailable");
    expectText(await post("/control/claude-accounts", "{}", {}), 503, "claude accounts unavailable");
    expectText(
      await post("/control/claude-accounts", "{}", { claudeAccounts: { read: () => null, apply: boom } }),
      500,
      "switch failed",
    );
  });

  it.each([
    ["/control/notify", "notify", "notification settings unavailable"],
    ["/control/send-default", "sendDefault", "send setting unavailable"],
    ["/control/presets", "presets", "presets unavailable"],
  ] as const)("reads and applies %s with a strict outcome", async (url, key, unavailable) => {
    const seen: unknown[] = [];
    const control = {
      [key]: {
        read: () => ({ read: key }),
        apply: (request: unknown) => {
          seen.push(request);
          return (request as { bad?: boolean }).bad
            ? { ok: false as const, reason: "Refused." }
            : { ok: true as const, state: { applied: key } };
        },
      },
    } as Partial<IngressControl>;
    expectJson(await get(url, control), 200, { read: key });
    expectJson(await post(url, '{"a":1}', control), 200, { applied: key });
    expectJson(await post(url, "", control), 200, { applied: key });
    expectJson(await post(url, '{"bad":true}', control), 400, { error: "Refused." });
    expect(seen).toEqual([{ a: 1 }, {}, { bad: true }]);
    expectText(await post(url, "{nope", control), 400, "bad json");
    expectText(await post(url, `{"k":"${BIG}"}`, control), 413, "payload too large");
    expectText(await send("DELETE", url, { auth: true, control }), 405, NOT_ALLOWED);
    expectText(await get(url, {}), 503, unavailable);
    expectText(await post(url, "{}", {}), 503, unavailable);
  });
});

describe("channel routes, exact answers", () => {
  it("sets the Telegram photo, 429 when tried too soon", async () => {
    const seen: unknown[] = [];
    const control: Partial<IngressControl> = {
      telegramAvatar: (request) => {
        seen.push(request);
        const which = (request as { which?: string }).which;
        if (which === "soon") return Promise.resolve({ ok: false as const, reason: "Wait.", retry: true });
        if (which === "no") return Promise.resolve({ ok: false as const, reason: "No bot." });
        return Promise.resolve({ ok: true as const, message: "Done." });
      },
    };
    expectJson(await post("/control/telegram/avatar", '{"which":"logo"}', control), 200, { message: "Done." });
    expectJson(await post("/control/telegram/avatar", "", control), 200, { message: "Done." });
    expectJson(await post("/control/telegram/avatar", '{"which":"soon"}', control), 429, { error: "Wait." });
    expectJson(await post("/control/telegram/avatar", '{"which":"no"}', control), 400, { error: "No bot." });
    expect(seen).toEqual([{ which: "logo" }, {}, { which: "soon" }, { which: "no" }]);
    expectText(await post("/control/telegram/avatar", "{nope", control), 400, "bad json");
    expectText(await post("/control/telegram/avatar", `{"k":"${BIG}"}`, control), 413, "payload too large");
    expectText(await get("/control/telegram/avatar", control), 405, NOT_ALLOWED);
    expectText(await post("/control/telegram/avatar", "{}", {}), 503, "avatar unavailable");
    expectText(await post("/control/telegram/avatar", "{}", { telegramAvatar: boom }), 500, "avatar failed");
  });

  it("serves the Cliq handlers, regenerate and retry, called on the control, never leaking an error", async () => {
    const selves: unknown[] = [];
    const control: Partial<IngressControl> = {
      cliqHandlers(this: unknown) {
        selves.push(this);
        return { code: "x" };
      },
      cliqRegenerate: () => Promise.resolve({ code: "y" }),
      cliqRetry: () => ({ retried: true }),
    };
    expectJson(await get("/control/cliq/handlers", control), 200, { code: "x" });
    expectJson(await post("/control/cliq/handlers/regenerate", "", control), 200, { code: "y" });
    expectJson(await post("/control/cliq/handlers/retry", "{}", control), 200, { retried: true });
    expect(selves).toHaveLength(1);
    expect(selves[0]).toHaveProperty("cliqRegenerate");
    expectText(await post("/control/cliq/handlers", "{}", control), 405, NOT_ALLOWED);
    expectText(await get("/control/cliq/handlers/retry", control), 405, NOT_ALLOWED);
    expectText(await get("/control/cliq/handlers", {}), 503, "cliq setup unavailable");
    expectText(await post("/control/cliq/handlers/regenerate", "{}", {}), 503, "cliq setup unavailable");
    expectText(await get("/control/cliq/handlers", { cliqHandlers: boom }), 500, "cliq handlers failed");
    expectText(
      await get("/control/cliq/handlers", {
        cliqHandlers: () => {
          throw new Error("secret detail");
        },
      }),
      500,
      "cliq handlers failed",
    );
    expectText(await get("/control/cliq/handlers/", control), 404, "not found");
  });

  it("serves the Room in Cliq setup: view, check, bind and unbind with the Pond id, never an error's text", async () => {
    const bound: unknown[] = [];
    const control: Partial<IngressControl> = {
      cliqMirror: () => ({ steps: [] }),
      cliqMirrorCheck: () => ({ ok: true }),
      cliqMirrorBind: (request: unknown) => {
        bound.push(request);
        return { ok: true };
      },
      cliqMirrorUnbind: () => ({ ok: true }),
      cliqLinks: () => ({ enabled: true, links: [], history: [] }),
      cliqUnlink: (request: unknown) => ({ ok: true, request }),
    };
    expectJson(await get("/control/cliq/mirror", control), 200, { steps: [] });
    expectJson(await post("/control/cliq/mirror/check", "", control), 200, { ok: true });
    expectJson(await post("/control/cliq/mirror/bind", '{"pondId":"p1"}', control), 200, { ok: true });
    expect(bound).toEqual([{ pondId: "p1" }]);
    expectJson(await post("/control/cliq/mirror/unbind", '{"pondId":"p1"}', control), 200, { ok: true });
    expectJson(await get("/control/cliq/links", control), 200, { enabled: true, links: [], history: [] });
    expectJson(await post("/control/cliq/links/unlink", '{"id":"abc"}', control), 200, {
      ok: true,
      request: { id: "abc" },
    });
    expectText(await post("/control/cliq/links", "{}", control), 405, NOT_ALLOWED);
    expectText(await post("/control/cliq/mirror", "{}", control), 405, NOT_ALLOWED);
    expectText(await get("/control/cliq/mirror/bind", control), 405, NOT_ALLOWED);
    expectText(await get("/control/cliq/mirror", {}), 503, "cliq setup unavailable");
    expectText(await post("/control/cliq/mirror/check", "{}", {}), 503, "cliq setup unavailable");
    expectText(
      await get("/control/cliq/mirror", {
        cliqMirror: () => {
          throw new Error("secret detail");
        },
      }),
      500,
      "cliq mirror failed",
    );
  });

  it("serves the Cliq setup wizard: one view, and each action answers the new view, never an error's text", async () => {
    const seen: unknown[] = [];
    const act = (name: string) => (request?: unknown) => {
      seen.push([name, request]);
      return { step: "start" };
    };
    const control: Partial<IngressControl> = {
      cliqWizard: () => ({ step: "start" }),
      cliqWizardStart: act("start"),
      cliqWizardHost: act("host"),
      cliqWizardBot: act("bot"),
      cliqWizardBotSettings: act("bot-settings"),
      cliqWizardConnection: act("connection"),
      cliqWizardToken: act("token"),
      cliqWizardOwner: act("owner"),
      cliqWizardPondLink: act("link"),
      cliqWizardPondUnlink: act("unlink"),
      cliqWizardDisconnect: act("disconnect"),
      cliqWizardPondsSkip: act("skip"),
      cliqWizardCheck: act("check"),
    };
    expectJson(await get("/control/cliq/wizard", control), 200, { step: "start" });
    for (const [path, body] of [
      ["start", "{}"],
      ["host", '{"cliqHost":"cliq.zoho.in"}'],
      ["bot", '{"uniqueName":"squeak"}'],
      ["bot-settings", '{"done":true}'],
      ["connection", '{"later":true}'],
      ["token", '{"token":"abc"}'],
      ["owner", '{"confirm":true}'],
      ["pond/link", '{"pondId":"p1"}'],
      ["pond/unlink", '{"pondId":"p1"}'],
      ["disconnect", "{}"],
      ["ponds/skip", "{}"],
      ["check", "{}"],
    ] as const) {
      expectJson(await post(`/control/cliq/wizard/${path}`, body, control), 200, { step: "start" });
    }
    expect(seen).toContainEqual(["token", { token: "abc" }]);
    expect(seen).toContainEqual(["link", { pondId: "p1" }]);
    expect(seen).toContainEqual(["bot-settings", { done: true }]);
    expect(seen).toContainEqual(["connection", { later: true }]);
    expectText(await post("/control/cliq/wizard", "{}", control), 405, NOT_ALLOWED);
    expectText(await get("/control/cliq/wizard/token", control), 405, NOT_ALLOWED);
    expectText(await get("/control/cliq/wizard", {}), 503, "cliq setup unavailable");
    expectText(
      await post("/control/cliq/wizard/token", '{"token":"abc"}', {
        cliqWizardToken: () => {
          throw new Error("the token is abc");
        },
      }),
      500,
      "cliq mirror failed",
    );
  });

  it("serves the channels, the Telegram candidates and the Telegram test", async () => {
    const control: Partial<IngressControl> = {
      channels: () => ({ telegram: "ok" }),
      telegramCandidates: () => [{ chat: 1 }],
      telegramTest: () => Promise.resolve({ sent: 2 }),
    };
    expectJson(await get("/control/channels", control), 200, { telegram: "ok" });
    expectJson(await get("/control/telegram/candidates", control), 200, [{ chat: 1 }]);
    expectJson(await post("/control/telegram/test", "", control), 200, { sent: 2 });
    expectText(await post("/control/channels", "{}", control), 405, NOT_ALLOWED);
    expectText(await get("/control/telegram/test", control), 405, NOT_ALLOWED);
    expectText(await get("/control/channels", {}), 503, "channels unavailable");
    expectText(await post("/control/telegram/test", "{}", {}), 503, "channels unavailable");
    expectText(await get("/control/channels", { channels: boom }), 500, "channels failed");
    expectText(await post("/control/telegram/test", "{}", { telegramTest: boom }), 500, "channels failed");
  });
});

describe("session routes, exact answers", () => {
  it("reads a chat's message, activity, question and transcript", async () => {
    const seen: unknown[] = [];
    const control: Partial<IngressControl> = {
      sessionMessage: (id) => ({ id }),
      activity: (id) => ({ activity: id }),
      question: (id) => (id === "none" ? null : { q: id }),
      transcript: (id, limit, before) => {
        seen.push([id, limit, before]);
        return { id, limit, before: before ?? null };
      },
    };
    expectJson(await get("/control/session/claude-transcript:abc/message", control), 200, {
      id: "claude-transcript:abc",
    });
    expectJson(await get("/control/session/s1/activity", control), 200, { activity: "s1" });
    expectJson(await get("/control/session/s1/question", control), 200, { q: "s1" });
    expectJson(await get("/control/session/none/question", control), 200, null);
    expectJson(await get("/control/session/s1/transcript", control), 200, { id: "s1", limit: 40, before: null });
    expectJson(await get("/control/session/s1/transcript?limit=5&before=12", control), 200, {
      id: "s1",
      limit: 5,
      before: 12,
    });
    await get("/control/session/s1/transcript?limit=0", control);
    await get("/control/session/s1/transcript?limit=999", control);
    await get("/control/session/s1/transcript?limit=x", control);
    expect(seen.map((s) => (s as unknown[])[1])).toEqual([40, 5, 40, 200, 40]);
    expectText(await get("/control/session/s1/transcript?before=0", control), 400, "bad cursor");
    expectText(await get("/control/session/s1/transcript?before=abc", control), 400, "bad cursor");
    expectJson(await get(`/control/session/${"a".repeat(120)}/message`, control), 200, { id: "a".repeat(120) });
    expectText(await get(`/control/session/${"a".repeat(121)}/message`, control), 404, "not found");
    expectText(await get("/control/session/a.b/message", control), 404, "not found");
    expectText(await get("/control/session/s1/nope", control), 404, "not found");
    expectText(await get("/control/session/s1", control), 404, "not found");
    expectText(await post("/control/session/s1/message", "{}", control), 405, NOT_ALLOWED);
    expectText(await get("/control/session/s1/answer", control), 405, NOT_ALLOWED);
    expectText(await get("/control/session/s1/reply", control), 405, NOT_ALLOWED);
    expectText(await get("/control/session/s1/stop", control), 405, NOT_ALLOWED);
    expectText(await post("/control/session/s1/question", "{}", control), 405, NOT_ALLOWED);
    expectText(await post("/control/session/s1/activity", "{}", control), 405, NOT_ALLOWED);
    expectText(await post("/control/session/s1/transcript", "{}", control), 405, NOT_ALLOWED);
    expectText(await get("/control/session/s1/stop-retrying", control), 405, NOT_ALLOWED);
    expectText(await get("/control/session/s1/activity", {}), 503, "activity unavailable");
    expectText(await get("/control/session/s1/question", {}), 503, "question unavailable");
    expectText(await get("/control/session/s1/transcript", {}), 503, "transcript unavailable");
    const thrower = (): never => {
      throw new Error("secret detail");
    };
    expectText(await get("/control/session/s1/message", { sessionMessage: thrower }), 500, "unavailable");
    expectText(await get("/control/session/s1/activity", { activity: thrower }), 500, "unavailable");
    expectText(await get("/control/session/s1/question", { question: thrower }), 500, "unavailable");
    expectText(await get("/control/session/s1/transcript", { transcript: thrower }), 500, "unavailable");
  });

  it("takes a reply, validating it in a fixed order", async () => {
    const seen: unknown[] = [];
    const control: Partial<IngressControl> = {
      reply: (id, text, mode, answersTurn) => {
        seen.push([id, text, mode, answersTurn]);
        return Promise.resolve({ ok: true });
      },
    };
    const url = "/control/session/s1/reply";
    expectJson(await post(url, '{"text":"hi"}', control), 200, { ok: true });
    expectJson(await post(url, '{"text":"hi","mode":"steer","answersTurn":"t1"}', control), 200, { ok: true });
    expectJson(await post(url, '{"text":"hi","answersTurn":null}', control), 200, { ok: true });
    expect(seen).toEqual([
      ["s1", "hi", undefined, undefined],
      ["s1", "hi", "steer", "t1"],
      ["s1", "hi", undefined, null],
    ]);
    // A body that is not JSON, or is `null` (reading `.text` of it throws), is "bad json"; a blank body is `{}`.
    expectText(await post(url, "{nope", control), 400, "bad json");
    expectText(await post(url, "null", control), 400, "bad json");
    expectText(await post(url, "", control), 400, "text required");
    expectText(await post(url, "[1]", control), 400, "text required");
    expectText(await post(url, "7", control), 400, "text required");
    expectText(await post(url, '{"text":"  "}', control), 400, "text required");
    expectText(await post(url, '{"text":5}', control), 400, "text required");
    expectText(await post(url, '{"text":"hi","mode":"now"}', control), 400, "mode must be queue or steer");
    expectText(await post(url, '{"text":"","mode":"now"}', control), 400, "mode must be queue or steer");
    expectText(await post(url, '{"text":"hi","answersTurn":7}', control), 400, "answersTurn must be a string");
    expectText(await post(url, `{"text":"${BIG}"}`, control), 413, "payload too large");
    expect(seen).toHaveLength(3);
    expectText(await post(url, '{"text":"hi"}', { reply: boom }), 500, "reply failed");
  });

  it("answers a question and runs the chat actions, with an object body", async () => {
    const answers: unknown[] = [];
    const actions: unknown[] = [];
    const control: Partial<IngressControl> = {
      answer: (id, body) => {
        answers.push([id, body]);
        return Promise.resolve({ ok: true });
      },
      sessionAction: (id, action, body) => {
        actions.push([id, action, body]);
        return Promise.resolve({ done: action });
      },
      stopRetrying: (id) => Promise.resolve({ stopped: id }),
    };
    expectJson(await post("/control/session/s1/answer", '{"toolUseId":"t"}', control), 200, { ok: true });
    expectJson(await post("/control/session/s1/answer", "", control), 200, { ok: true });
    expectJson(await post("/control/session/s1/answer", "[1]", control), 200, { ok: true });
    expect(answers).toEqual([
      ["s1", { toolUseId: "t" }],
      ["s1", {}],
      ["s1", [1]],
    ]);
    expectText(await post("/control/session/s1/answer", "{nope", control), 400, "bad json");
    expectText(await post("/control/session/s1/answer", `{"k":"${BIG}"}`, control), 413, "payload too large");
    for (const action of ["stop", "setup", "pr"]) {
      expectJson(await post(`/control/session/s1/${action}`, '{"model":"m"}', control), 200, { done: action });
      expectJson(await post(`/control/session/s1/${action}`, "", control), 200, { done: action });
      expectText(await post(`/control/session/s1/${action}`, "[1]", control), 400, "bad json");
      expectText(await post(`/control/session/s1/${action}`, "null", control), 400, "bad json");
      expectText(await post(`/control/session/s1/${action}`, "{nope", control), 400, "bad json");
      expectText(await post(`/control/session/s1/${action}`, `{"k":"${BIG}"}`, control), 413, "payload too large");
      expectText(await post(`/control/session/s1/${action}`, "{}", {}), 503, "chat actions unavailable");
      expectText(await post(`/control/session/s1/${action}`, "{}", { sessionAction: boom }), 500, "chat action failed");
    }
    expect(actions.slice(0, 2)).toEqual([
      ["s1", "stop", { model: "m" }],
      ["s1", "stop", {}],
    ]);
    expectJson(await post("/control/session/s1/stop-retrying", "{}", control), 200, { stopped: "s1" });
    expectText(await post("/control/session/s1/stop-retrying", "{}", {}), 503, "unavailable");
    expectText(await post("/control/session/s1/stop-retrying", "{}", { stopRetrying: boom }), 500, "send failed");
    expectText(await post("/control/session/s1/answer", "{}", {}), 503, "answer unavailable");
    expectText(await post("/control/session/s1/answer", "{}", { answer: boom }), 500, "answer failed");
  });

  it("lists a chat's queue clipped to 4000 characters, and promotes or cancels a message", async () => {
    const seen: unknown[] = [];
    const control: Partial<IngressControl> = {
      queue: (id) =>
        Promise.resolve(id === "gone" ? null : [{ id: "m1", text: "x".repeat(5000), mode: "queue", position: 1 }]),
      queueAction: (id, message, action) => {
        seen.push([id, message, action]);
        if (message === "late") return Promise.resolve({ ok: false as const, reason: "That message already went." });
        if (message === "busy") return Promise.resolve({ ok: false as const, reason: "Not now." });
        return Promise.resolve({ ok: true as const });
      },
    };
    const listed = await get("/control/session/s1/queue", control);
    expect(listed.status).toBe(200);
    expect(JSON.parse(listed.text)).toEqual({
      items: [{ id: "m1", text: "x".repeat(4000), mode: "queue", position: 1 }],
    });
    expectText(await get("/control/session/gone/queue", control), 404, "queue unavailable");
    expectJson(await post("/control/session/s1/queue/m1/promote", "", control), 200, { ok: true });
    expectJson(await post("/control/session/s1/queue/m1/cancel", "{}", control), 200, { ok: true });
    expectJson(await post("/control/session/s1/queue/late/cancel", "{}", control), 404, {
      ok: false,
      reason: "That message already went.",
    });
    expectJson(await post("/control/session/s1/queue/busy/promote", "{}", control), 409, {
      ok: false,
      reason: "Not now.",
    });
    expect(seen).toEqual([
      ["s1", "m1", "promote"],
      ["s1", "m1", "cancel"],
      ["s1", "late", "cancel"],
      ["s1", "busy", "promote"],
    ]);
    expectText(await post("/control/session/s1/queue", "{}", control), 405, NOT_ALLOWED);
    expectText(await get("/control/session/s1/queue/m1/promote", control), 405, NOT_ALLOWED);
    expectText(await post("/control/session/s1/queue/m1/other", "{}", control), 404, "not found");
    expectText(await get("/control/session/s1/queue", {}), 503, "queue unavailable");
    expectText(
      await post("/control/session/s1/queue/m1/promote", "{}", { queue: () => Promise.resolve([]) }),
      503,
      "queue unavailable",
    );
    expectText(await get("/control/session/s1/queue", { queue: boom, queueAction: boom }), 500, "queue failed");
    expectText(
      await post("/control/session/s1/queue/m1/cancel", "{}", { queue: boom, queueAction: boom }),
      500,
      "queue failed",
    );
  });

  it("corrects a project and archives a thread, strict outcomes, POST only", async () => {
    const seen: unknown[] = [];
    const control: Partial<IngressControl> = {
      projectCorrection: (id, request) => {
        seen.push(["project", id, request]);
        return (request as { projectId?: unknown }).projectId === "nope"
          ? { ok: false as const, reason: "No such project." }
          : { ok: true as const };
      },
      archiveThread: (id, request) => {
        seen.push(["archive", id, request]);
        return Promise.resolve(
          (request as { archived?: unknown }).archived === "busy"
            ? { ok: false as const, reason: "Busy." }
            : { ok: true as const },
        );
      },
    };
    expectJson(await post("/control/session/s1/project", '{"projectId":"p"}', control), 200, { ok: true });
    expectJson(await post("/control/session/s1/project", "", control), 200, { ok: true });
    expectJson(await post("/control/session/s1/project", '{"projectId":"nope"}', control), 400, {
      error: "No such project.",
    });
    expectJson(await post("/control/session/s1/archive", '{"archived":true}', control), 200, { ok: true });
    expectJson(await post("/control/session/s1/archive", '{"archived":"busy"}', control), 400, { error: "Busy." });
    expect(seen).toEqual([
      ["project", "s1", { projectId: "p" }],
      ["project", "s1", {}],
      ["project", "s1", { projectId: "nope" }],
      ["archive", "s1", { archived: true }],
      ["archive", "s1", { archived: "busy" }],
    ]);
    for (const area of ["project", "archive"]) {
      const url = `/control/session/s1/${area}`;
      expectText(await post(url, "{nope", control), 400, "bad json");
      expectText(await post(url, `{"k":"${BIG}"}`, control), 413, "payload too large");
      expectText(await get(url, control), 405, NOT_ALLOWED);
      expectText(
        await post(url, "{}", {}),
        503,
        area === "project" ? "project correction unavailable" : "archive unavailable",
      );
    }
    expectText(await post("/control/session/s1/archive", "{}", { archiveThread: boom }), 500, "archive failed");
  });

  it("reads a session's changes, one file's diff, and one subagent's steps", async () => {
    const seen: unknown[] = [];
    const control: Partial<IngressControl> = {
      changes: (id) => Promise.resolve(id === "none" ? null : { base: "main", files: [] }),
      changeFile: (id, file) => {
        seen.push([id, file]);
        return Promise.resolve(file === "missing" ? null : { path: file, patch: "p" });
      },
      subagentActivity: (id, task) => (task === "unknown01" ? null : { id, task }),
    };
    expectJson(await get("/control/session/s1/changes", control), 200, { base: "main", files: [] });
    expectText(await get("/control/session/none/changes", control), 404, "not found");
    expectJson(await get("/control/session/s1/changes/file?path=a%2Fb.ts", control), 200, {
      path: "a/b.ts",
      patch: "p",
    });
    expectText(await get("/control/session/s1/changes/file?path=missing", control), 404, "not found");
    expectText(await get("/control/session/s1/changes/file", control), 404, "not found");
    expectText(await get("/control/session/s1/changes/file?path=", control), 404, "not found");
    expectText(await get(`/control/session/s1/changes/file?path=${"a".repeat(1025)}`, control), 404, "not found");
    expectJson(await get(`/control/session/s1/changes/file?path=${"a".repeat(1024)}`, control), 200, {
      path: "a".repeat(1024),
      patch: "p",
    });
    expectText(await get("/control/session/s1/changes/file?path=a%00b", control), 404, "not found");
    expect(seen).toEqual([
      ["s1", "a/b.ts"],
      ["s1", "missing"],
      ["s1", "a".repeat(1024)],
    ]);
    expectText(await post("/control/session/s1/changes", "{}", control), 405, NOT_ALLOWED);
    expectText(await post("/control/session/s1/changes/file", "{}", control), 405, NOT_ALLOWED);
    expectText(await get("/control/session/s1/changes", {}), 503, "changes unavailable");
    expectText(await get("/control/session/s1/changes/file?path=a", {}), 503, "changes unavailable");
    expectText(await get("/control/session/s1/changes", { changes: boom }), 500, "unavailable");
    expectText(await get("/control/session/s1/changes/file?path=a", { changeFile: boom }), 500, "unavailable");
    expectJson(await get("/control/session/s1/subagent/toolu_0123/activity", control), 200, {
      id: "s1",
      task: "toolu_0123",
    });
    expectText(await get("/control/session/s1/subagent/unknown01/activity", control), 404, "not found");
    expectText(await get("/control/session/s1/subagent/short/activity", control), 404, "not found");
    expectText(await get(`/control/session/s1/subagent/${"a".repeat(81)}/activity`, control), 404, "not found");
    expectText(await post("/control/session/s1/subagent/toolu_0123/activity", "{}", control), 405, NOT_ALLOWED);
    expectText(await get("/control/session/s1/subagent/toolu_0123/activity", {}), 503, "subagent activity unavailable");
    expectText(
      await get("/control/session/s1/subagent/toolu_0123/activity", {
        subagentActivity: () => {
          throw new Error("secret detail");
        },
      }),
      500,
      "unavailable",
    );
  });
});
