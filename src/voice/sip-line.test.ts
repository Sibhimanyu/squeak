import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BaresipLine } from "./baresip-line.js";
import { encodeNetstring, NetstringReader, type LineConfig } from "./sip-line.js";
import { SipPhone } from "./sip-phone.js";
import type { CallDialog } from "./dialog.js";
import type { Speaker } from "./tts.js";

/**
 * Characterisation of the baresip plumbing both phone lines share: the command line, the `accounts` and `config`
 * files written for baresip, and how ctrl_tcp events become call states. No baresip runs and no SIP leaves the
 * machine: `spawn` is replaced by a fake child that listens, on the loopback port named in the config file, as
 * baresip's ctrl_tcp module would.
 */

interface FakeChild extends EventEmitter {
  stderr: EventEmitter;
  stdout: EventEmitter;
  exitCode: number | null;
  kill: (signal?: string) => boolean;
}

interface Spawned {
  path: string;
  args: string[];
  accounts: string;
  accountsMode: number;
  config: string;
  child: FakeChild;
  received: Array<Record<string, unknown>>;
  sockets: net.Socket[];
  event(type: string, param?: string): void;
  reply(data: string): void;
  killed: string[];
}

const spawned: Spawned[] = [];
const spawnWaiters: Array<() => void> = [];

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: (bin: string, args: string[]) => {
    const dir = args[1] as string;
    const config = fs.readFileSync(path.join(dir, "config"), "utf8");
    const port = Number(/ctrl_tcp_listen 127\.0\.0\.1:(\d+)/.exec(config)?.[1]);
    const child = new EventEmitter() as FakeChild;
    child.stderr = new EventEmitter();
    child.stdout = new EventEmitter();
    child.exitCode = null;
    const record: Spawned = {
      path: bin,
      args,
      accounts: fs.readFileSync(path.join(dir, "accounts"), "utf8"),
      accountsMode: fs.statSync(path.join(dir, "accounts")).mode & 0o777,
      config,
      child,
      received: [],
      sockets: [],
      killed: [],
      event: (type, param = "") =>
        record.sockets.forEach((s) => s.write(encodeNetstring({ event: true, type, param, direction: "" }))),
      reply: (data) => record.sockets.forEach((s) => s.write(encodeNetstring({ response: true, data }))),
    };
    const server = net.createServer((socket) => {
      const reader = new NetstringReader();
      record.sockets.push(socket);
      socket.on("data", (chunk) => {
        for (const payload of reader.push(chunk as Buffer))
          record.received.push(JSON.parse(payload) as Record<string, unknown>);
      });
      socket.on("error", () => undefined);
    });
    server.listen(port, "127.0.0.1");
    child.kill = (signal = "SIGTERM") => {
      record.killed.push(signal);
      if (child.exitCode === null) {
        child.exitCode = 0;
        record.sockets.forEach((s) => s.destroy());
        server.close();
        setImmediate(() => child.emit("exit", 0));
      }
      return true;
    };
    spawned.push(record);
    for (const wake of spawnWaiters.splice(0)) wake();
    return child;
  },
}));

const line: LineConfig = {
  host: "pbx.local",
  user: "900",
  authUser: "abc123",
  secret: "pw",
  transport: "udp",
  proxy: "sbc.local:5060",
  baresipPath: "/opt/baresip",
  modulePath: "/opt/modules",
  dir: "",
};

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting");
}

let home: string;
beforeEach(() => {
  spawned.length = 0;
  home = fs.mkdtempSync(path.join(os.tmpdir(), "sip-line-test-"));
  line.dir = home;
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

const sent = (s: Spawned): string[] =>
  s.received.map((m) => `${m.command as string} ${(m.params as string) ?? ""}`.trim());

const speaker: Speaker = {
  speak: async (text) => ({ file: `/wav/${text}.wav`, durationMs: 10 }),
  dispose: () => undefined,
};

describe("the direct line (BaresipLine)", () => {
  it("starts baresip on a per-call directory with a time cap and writes accounts and config", async () => {
    const dialog = { start: () => [{ type: "play", text: "hello" }], key: () => [] } as unknown as CallDialog;
    const result = new BaresipLine(line, speaker).call("35210", dialog);
    await until(() => spawned.length > 0);
    const s = spawned[0] as Spawned;
    expect(s.path).toBe("/opt/baresip");
    expect(s.args.slice(0, 1)).toEqual(["-f"]);
    expect(path.dirname(s.args[1] as string)).toBe(home);
    expect(path.basename(s.args[1] as string)).toMatch(/^call-\d+$/);
    expect(s.args.slice(2)).toEqual(["-c", "-t", "240"]);
    expect(s.accounts).toBe(
      '<sip:900@pbx.local>;auth_user="abc123";auth_pass="pw";transport=udp;regint=300;answermode=manual;outbound="sip:sbc.local:5060;transport=udp"\n',
    );
    expect(s.accountsMode).toBe(0o600);
    expect(s.config).toContain("call_local_timeout 40\ncall_max_calls 1\naudio_source aufile,/wav/hello.wav\n");
    expect(s.config).toContain(`audio_player aufile,${s.args[1] as string}/heard.wav\n`);
    expect(s.config).toContain("module_path /opt/modules\nmodule g711.so\n");
    s.child.kill();
    expect((await result).status).toBe("failed");
  });

  it("dials once registered, follows keys, and answers on close", async () => {
    const keys: string[] = [];
    const dialog = {
      start: () => [{ type: "play", text: "hello" }],
      key: (d: string) => {
        keys.push(d);
        return [{ type: "answer", letter: "A" }];
      },
    } as unknown as CallDialog;
    const result = new BaresipLine(line, speaker).call("35210", dialog);
    await until(() => spawned[0]?.sockets.length === 1);
    const s = spawned[0] as Spawned;
    s.event("REGISTER_OK");
    await until(() => sent(s).includes("dial sip:35210@pbx.local"));
    s.event("CALL_ESTABLISHED");
    s.event("CALL_DTMF_START", " 2 ");
    await until(() => keys.length === 1);
    expect(keys).toEqual(["2"]);
    s.event("CALL_CLOSED");
    expect(await result).toEqual({ status: "answered", letter: "A" });
    expect(s.killed).toContain("SIGTERM");
  });

  it("reports a refused registration and an unanswered call", async () => {
    const dialog = { start: () => [{ type: "play", text: "hi" }], key: () => [] } as unknown as CallDialog;
    const refused = new BaresipLine(line, speaker).call("1", dialog);
    await until(() => spawned[0]?.sockets.length === 1);
    spawned[0]?.event("REGISTER_FAIL", "403 Forbidden");
    expect(await refused).toEqual({
      status: "failed",
      reason:
        "The PBX refused Squeak's extension (403 Forbidden). Check the extension, authentication ID and password.",
    });
    const unanswered = new BaresipLine(line, speaker).call("1", dialog);
    await until(() => spawned[1]?.sockets.length === 1);
    spawned[1]?.event("REGISTER_OK");
    spawned[1]?.event("CALL_CLOSED");
    expect(await unanswered).toEqual({ status: "unanswered" });
  });

  it("turns a baresip that dies into a failure carrying its last output", async () => {
    const dialog = { start: () => [{ type: "play", text: "hi" }], key: () => [] } as unknown as CallDialog;
    const result = new BaresipLine(line, speaker).call("1", dialog);
    await until(() => spawned[0]?.sockets.length === 1);
    spawned[0]?.child.stderr.emit("data", Buffer.from("boom\n"));
    spawned[0]?.child.kill();
    expect(await result).toEqual({ status: "failed", reason: "baresip stopped. boom" });
  });

  it("refuses a number it will not dial without starting baresip", async () => {
    const dialog = { start: () => [], key: () => [] } as unknown as CallDialog;
    const result = await new BaresipLine(line, speaker).call("1;2", dialog);
    expect(result.status).toBe("failed");
    expect(spawned).toHaveLength(0);
  });
});

describe("the gateway phone (SipPhone)", () => {
  let phone: SipPhone;
  afterEach(() => phone.stop());

  it("starts one long-lived baresip on the phone directory with its own config", async () => {
    phone = new SipPhone({ line, speaker });
    phone.start();
    await until(() => spawned.length > 0 && spawned[0]!.sockets.length === 1);
    const s = spawned[0] as Spawned;
    expect(s.args).toEqual(["-f", path.join(home, "phone"), "-c"]);
    expect(s.accounts).toContain('<sip:900@pbx.local>;auth_user="abc123"');
    expect(s.accountsMode).toBe(0o600);
    expect(s.config).toMatch(
      /^call_max_calls 1\naudio_source aufile,.*silence\.wav\naudio_player aufile,.*discard\.wav\n/,
    );
    expect(s.config).not.toContain("call_local_timeout");
    expect(s.config.endsWith(`ctrl_tcp_listen 127.0.0.1:${/:(\d+)\n$/.exec(s.config)?.[1]}\n`)).toBe(true);
  });

  it("registers, takes an incoming call, and passes keys and the end of the call on", async () => {
    phone = new SipPhone({ line, speaker });
    const incoming: string[] = [];
    let answered: Promise<unknown> | null = null;
    phone.onIncoming((call) => {
      incoming.push(call.peer);
      answered = call.answer();
    });
    phone.start();
    await until(() => spawned[0]?.sockets.length === 1);
    const s = spawned[0] as Spawned;
    expect(phone.registration()).toEqual({ registered: false });
    s.event("REGISTER_FAIL", "403");
    await until(() => phone.registration().error === "403");
    s.event("REGISTER_OK");
    await until(() => phone.registration().registered);
    s.event("CALL_INCOMING", '"Ann" <sip:35210@pbx.local;x=1>');
    await until(() => sent(s).includes("accept"));
    expect(incoming).toEqual(["35210"]);
    s.event("CALL_ESTABLISHED");
    const call = (await answered) as unknown as { open: boolean; key(ms: number): Promise<string | null> };
    s.event("CALL_DTMF_START", "7");
    expect(await call.key(1000)).toBe("7");
    s.event("CALL_CLOSED");
    await until(() => !call.open);
  });

  it("dials over ctrl_tcp and resolves unanswered when the call closes", async () => {
    phone = new SipPhone({ line, speaker });
    phone.start();
    await until(() => spawned[0]?.sockets.length === 1);
    const s = spawned[0] as Spawned;
    s.event("REGISTER_OK");
    await until(() => phone.registration().registered);
    const outcome = phone.dial("35210");
    await until(() => sent(s).includes("dial sip:35210@pbx.local"));
    s.event("CALL_CLOSED");
    expect(await outcome).toEqual({ status: "unanswered" });
  });

  it("keeps a stats reply and reports it when the call ends", async () => {
    const reports: string[] = [];
    phone = new SipPhone({ line, speaker, onQuality: (stats) => reports.push(stats) });
    phone.onIncoming((call) => void call.answer());
    phone.start();
    await until(() => spawned[0]?.sockets.length === 1);
    const s = spawned[0] as Spawned;
    s.event("REGISTER_OK");
    s.event("CALL_INCOMING", "sip:1@pbx.local");
    await until(() => sent(s).includes("accept"));
    s.event("CALL_ESTABLISHED");
    await until(() => s.sockets.length > 0);
    s.reply("rx packets: 10 lost: 0\nunrelated line");
    await new Promise((r) => setTimeout(r, 50));
    s.event("CALL_CLOSED");
    await until(() => reports.length === 1);
    expect(reports).toEqual(["rx packets: 10 lost: 0"]);
  });
});
