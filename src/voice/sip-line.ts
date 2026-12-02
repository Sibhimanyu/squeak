import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

/**
 * Squeak's phone line: a SIP extension on your PBX (3CX's free edition is enough), run by `baresip`
 * as a child process and driven over its `ctrl_tcp` module. A process per call keeps the line clean:
 * nothing stays registered, listening or holding a socket between calls, and a stuck call dies with
 * its process.
 *
 * Audio never touches the Mac's speakers or microphone: `aufile` plays a WAV into the call and writes
 * what the other side says to a WAV (for dictation later).
 */

export interface LineConfig {
  /** The PBX: `host` or `host:port`. */
  host: string;
  /** The extension Squeak registers as (3CX: its extension number). */
  user: string;
  /** 3CX's separate "Authentication ID"; defaults to `user`. */
  authUser: string | null;
  secret: string;
  transport: "udp" | "tcp" | "tls";
  /** 3CX behind an SBC: the SBC's `host:port`, which every SIP message goes through; null when not used. */
  proxy: string | null;
  baresipPath: string;
  /** Where baresip's modules live; null for its compiled-in default. */
  modulePath: string | null;
  /** `<support dir>/voice`: per-call config (holding the secret, 0600) is written under it. */
  dir: string;
}

/** Values land inside a `"..."` in baresip's accounts file: no quote or newline can get through. */
export function isSafeAccountValue(value: string): boolean {
  return value.length > 0 && !/["\\\r\n;<>]/.test(value);
}

export function accountsFile(config: LineConfig): string {
  const params = [
    `auth_user="${config.authUser ?? config.user}"`,
    `auth_pass="${config.secret}"`,
    `transport=${config.transport}`,
    "regint=300",
    "answermode=manual",
    ...(config.proxy ? [`outbound="sip:${config.proxy};transport=${config.transport}"`] : []),
  ];
  return `<sip:${config.user}@${config.host}>;${params.join(";")}\n`;
}

export function configFile(config: LineConfig, port: number, firstPrompt: string, recordTo: string): string {
  const lines = [
    "call_local_timeout 40",
    "call_max_calls 1",
    // Both directions are files: nothing is played on, or recorded from, this Mac.
    `audio_source aufile,${firstPrompt}`,
    `audio_player aufile,${recordTo}`,
    `audio_alert aufile,${recordTo}.alert`,
    ...(config.modulePath ? [`module_path ${config.modulePath}`] : []),
    "module g711.so",
    "module aufile.so",
    "module account.so",
    "module menu.so",
    "module ctrl_tcp.so",
    `ctrl_tcp_listen 127.0.0.1:${port}`,
  ];
  return `${lines.join("\n")}\n`;
}

/** One baresip ctrl_tcp message: a netstring (`<length>:<json>,`). */
export function encodeNetstring(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  return Buffer.concat([Buffer.from(`${body.length}:`), body, Buffer.from(",")]);
}

/** Splits a stream into netstring payloads; keeps a trailing partial one for the next chunk. */
export class NetstringReader {
  private buffer = Buffer.alloc(0);

  push(chunk: Buffer): string[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const out: string[] = [];
    for (;;) {
      const colon = this.buffer.indexOf(":");
      if (colon < 0) break;
      const length = Number(this.buffer.subarray(0, colon).toString());
      if (!Number.isInteger(length) || length < 0 || length > 1_000_000) {
        this.buffer = Buffer.alloc(0);
        break;
      }
      const end = colon + 1 + length;
      if (this.buffer.length < end + 1) break;
      out.push(this.buffer.subarray(colon + 1, end).toString("utf8"));
      this.buffer = this.buffer.subarray(end + 1);
    }
    return out;
  }
}

export interface BaresipEvent {
  type: string;
  param: string;
  direction: string;
}

export function parseEvent(payload: string): BaresipEvent | null {
  try {
    const value = JSON.parse(payload) as Record<string, unknown>;
    if (value.event !== true || typeof value.type !== "string") return null;
    return {
      type: value.type,
      param: typeof value.param === "string" ? value.param : "",
      direction: typeof value.direction === "string" ? value.direction : "",
    };
  } catch {
    return null;
  }
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function connectWithRetry(port: number, child: ChildProcess): Promise<net.Socket> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (child.exitCode !== null) throw new Error("baresip exited before it was ready");
    try {
      return await new Promise<net.Socket>((resolve, reject) => {
        const socket = net.connect(port, "127.0.0.1");
        socket.once("connect", () => resolve(socket));
        socket.once("error", reject);
      });
    } catch {
      await delay(150);
    }
  }
  throw new Error("baresip's control port never opened");
}

export function persistentConfigFile(
  config: LineConfig,
  port: number,
  silence: string,
  discard: string,
  listen?: string,
): string {
  return (
    [
      "call_max_calls 1",
      ...(listen ? [`sip_listen ${listen}`] : []),
      `audio_source aufile,${silence}`,
      `audio_player aufile,${discard}`,
      `audio_alert aufile,${discard}.alert`,
      ...(config.modulePath ? [`module_path ${config.modulePath}`] : []),
      "module g711.so",
      "module aufile.so",
      "module account.so",
      "module menu.so",
      "module ctrl_tcp.so",
      `ctrl_tcp_listen 127.0.0.1:${port}`,
    ].join("\n") + "\n"
  );
}

/** The digit of a `CALL_DTMF_START` event, or null when baresip sent none. */
export function dtmfDigit(event: BaresipEvent): string | null {
  return event.param ? event.param.trim().slice(0, 1) : null;
}

export interface SipLineOptions {
  line: LineConfig;
  /** baresip's `-f` directory: `accounts` and `config` are written into it, the secret one at 0600. */
  runDir: string;
  /** The `config` text for baresip, given the loopback port its ctrl_tcp listens on. */
  configText: (port: number) => string;
  /** Command-line flags after `-f <runDir>`. */
  extraArgs: string[];
  /** How much of baresip's last output to keep for an error message. */
  tailChars: number;
}

export interface SipLineHandlers {
  /** An event (`REGISTER_OK`, `CALL_ESTABLISHED`, ...). */
  onEvent?: (event: BaresipEvent) => void;
  /** Anything else baresip says: the answer to a command. */
  onReply?: (payload: string) => void;
  onSocketError?: () => void;
}

/**
 * One baresip child process and its `ctrl_tcp` control connection: the `accounts` and `config` files it is started
 * with, the stream of events and replies it sends, and the commands it takes. What a call means (a one-shot dialog on
 * the direct line, a registered phone for the gateway) is the caller's; this owns the process.
 */
export class SipLine {
  private child: ChildProcess | null = null;
  private socket: net.Socket | null = null;
  private tail = "";
  /** Settles when baresip exits; set the moment it is spawned, so an early exit is never missed. */
  exited: Promise<void> = new Promise<void>(() => undefined);

  constructor(private readonly options: SipLineOptions) {}

  /** Writes baresip's files, starts it and connects to its control port. Throws when it never gets that far. */
  async start(): Promise<void> {
    const { line, runDir } = this.options;
    fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
    const port = await freePort();
    fs.writeFileSync(path.join(runDir, "accounts"), accountsFile(line), { mode: 0o600 });
    fs.writeFileSync(path.join(runDir, "config"), this.options.configText(port), { mode: 0o600 });
    const child = spawn(line.baresipPath, ["-f", runDir, "-c", ...this.options.extraArgs], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const keep = (chunk: Buffer): void => {
      this.tail = (this.tail + chunk.toString()).slice(-this.options.tailChars);
    };
    child.stderr?.on("data", keep);
    child.stdout?.on("data", keep);
    this.child = child;
    this.exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    this.socket = await connectWithRetry(port, child);
  }

  /** Starts reading the control connection. */
  listen(handlers: SipLineHandlers): void {
    const reader = new NetstringReader();
    this.socket?.on("data", (chunk: Buffer) => {
      for (const payload of reader.push(chunk)) {
        const event = parseEvent(payload);
        if (event) handlers.onEvent?.(event);
        else handlers.onReply?.(payload);
      }
    });
    this.socket?.on("error", () => handlers.onSocketError?.());
  }

  /** The end of baresip's output, two lines of it, for an error message. */
  lastOutput(): string {
    return this.tail.trim().split("\n").slice(-2).join(" ");
  }

  send(command: string, params?: string): void {
    this.socket?.write(encodeNetstring({ command, ...(params ? { params } : {}) }));
  }

  /** Rings `callee` through the PBX. */
  dial(callee: string): void {
    this.send("dial", `sip:${callee}@${this.options.line.host}`);
  }

  /** Closes the control connection. */
  closeSocket(): void {
    this.socket?.destroy();
  }

  kill(signal: NodeJS.Signals): void {
    this.child?.kill(signal);
  }

  /** SIGTERM now, SIGKILL if it is still there three seconds on. */
  terminate(): void {
    const child = this.child;
    child?.kill("SIGTERM");
    setTimeout(() => child?.kill("SIGKILL"), 3000).unref();
  }

  /** Forgets the process and connection (after it has been killed). */
  release(): void {
    this.child = null;
    this.socket = null;
  }
}
