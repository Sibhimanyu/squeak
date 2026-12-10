import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { logger } from "../utils/logger.js";
import {
  CLIQ_MIRROR_SCOPES,
  cliqHandlerBlocks as rawHandlerBlocks,
  cliqMirrorHandlerBlocks as rawMirrorBlocks,
  type MirrorHandlerSettings,
  type RelaySettings,
} from "./handler-code.js";
import type { CliqInboxRecord } from "./inbox.js";

/**
 * The one owner of what a pasted Cliq handler must be. A piece's version is derived, never typed: a short hash of the
 * generated Deluge with every per-install value (secret, ids, URLs, names) replaced by a fixed placeholder. Change the
 * handler code and the version changes with it, so a paste from before the change reads as stale and forgetting to
 * bump a number is impossible. Every handler stamps its own version on what it writes (`v`); this file keeps what was
 * last heard and says whether it is the one expected. The setup wizard and the Room mirror both read it and keep no
 * version state of their own.
 */

/** In the order the setup screen shows them. */
export const HANDLER_PIECES = ["message", "incoming", "participation", "button", "reply"] as const;
export type HandlerPiece = (typeof HANDLER_PIECES)[number];

/** Which piece wrote a record: its own `src`, else the record's kind (a handler pasted before `src`). */
export function pieceOf(record: Pick<CliqInboxRecord, "kind" | "src">): HandlerPiece | null {
  switch (record.src) {
    case "message":
      return "message";
    case "participation":
      return "participation";
    case "incoming":
      return "incoming";
    case "squeakbutton":
      return "button";
    case "squeakreply":
      return "reply";
    default:
  }
  switch (record.kind) {
    case "message":
      return "message";
    case "button":
      return "button";
    case "reply":
      return "reply";
    case "room":
    case "joined":
      return "participation";
    default:
      return null;
  }
}

// ---- derived versions --------------------------------------------------------------------------------------------------

const PLACEHOLDER_V = "@V";
const CANON_MIRROR: MirrorHandlerSettings = { bot: "bot", connection: "connection", cliqHost: "cliq.invalid" };
/** Both relay shapes: the handlers differ in how they reach the relay, and a change to either is a change. */
const CANON_RELAYS: RelaySettings[] = [
  {
    projectId: "project",
    relayId: "relay",
    secret: "secret",
    catalyst: { relayUrl: "https://relay.invalid", cliqKey: "key" },
  },
  { projectId: "project", relayId: "relay", secret: "secret", databaseUrl: "https://database.invalid" },
];

let derived: Record<HandlerPiece, string> | null = null;

/** The version every piece must carry: a hash of its template, the same on every Mac. */
export function expectedVersions(): Record<HandlerPiece, string> {
  if (derived) return derived;
  const sources: Record<HandlerPiece, string[]> = {
    message: [],
    incoming: [],
    participation: [],
    button: [],
    reply: [],
  };
  for (const relay of CANON_RELAYS) {
    const own = rawHandlerBlocks(relay, {
      message: PLACEHOLDER_V,
      squeakbutton: PLACEHOLDER_V,
      squeakreply: PLACEHOLDER_V,
    });
    const mirror = rawMirrorBlocks(relay, CANON_MIRROR, { incoming: PLACEHOLDER_V, participation: PLACEHOLDER_V });
    sources.message.push(own.message);
    sources.button.push(own.squeakbutton);
    sources.reply.push(own.squeakreply);
    sources.incoming.push(mirror.incoming);
    sources.participation.push(mirror.participation);
  }
  const hash = (parts: string[]): string =>
    createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 12);
  derived = {
    message: hash(sources.message),
    incoming: hash(sources.incoming),
    participation: hash(sources.participation),
    button: hash(sources.button),
    reply: hash(sources.reply),
  };
  return derived;
}

/** The three handlers' code with this Mac's relay filled in and each piece's own version inside it. */
export function cliqHandlerBlocks(settings: RelaySettings): {
  message: string;
  squeakbutton: string;
  squeakreply: string;
} {
  const v = expectedVersions();
  return rawHandlerBlocks(settings, { message: v.message, squeakbutton: v.button, squeakreply: v.reply });
}

/** The Room mirror's two handlers, the same way. */
export function cliqMirrorHandlerBlocks(
  settings: RelaySettings,
  mirror: MirrorHandlerSettings,
): { incoming: string; participation: string } {
  const v = expectedVersions();
  return rawMirrorBlocks(settings, mirror, { incoming: v.incoming, participation: v.participation });
}

/** The three handlers as one private file (docs/cliq.md explains each). */
export function cliqHandlerScripts(settings: RelaySettings): string {
  const { message, squeakbutton, squeakreply } = cliqHandlerBlocks(settings);
  return [
    settings.catalyst
      ? "Squeak's Cliq handlers. They hold the signing secret and the write-only Cliq key (it can only add Cliq records): keep this file to yourself."
      : "Squeak's Cliq handlers. They hold the relay's signing secret: keep this file to yourself.",
    "",
    "===== 1. Bots → Squeak → Edit Handlers → Message handler (replace everything) =====",
    message,
    "",
    "===== 2. Integrations → Functions → Create: name squeakbutton, type Button =====",
    squeakbutton,
    "",
    "===== 3. Integrations → Functions → Create: name squeakreply, type Form =====",
    squeakreply,
    "",
  ].join("\n");
}

/** The Room mirror's two handlers as one private file, with the connection steps. */
export function cliqMirrorHandlerScripts(settings: RelaySettings, mirror: MirrorHandlerSettings): string {
  const { incoming, participation } = cliqMirrorHandlerBlocks(settings, mirror);
  return [
    "Squeak's Cliq Room mirror handlers. They hold the signing secret: keep this file to yourself.",
    "",
    `===== 0. Connection: Cliq → Integrations → Connections → Create, Default Services → Zoho Cliq, name ${mirror.connection} =====`,
    `Scopes: ${CLIQ_MIRROR_SCOPES.join(", ")}. Connect it with your own Zoho account.`,
    "",
    "===== 1. Bots → Squeak → Edit Handlers → Incoming Webhook handler (replace everything) =====",
    incoming,
    "",
    "===== 2. Bots → Squeak → Edit Handlers → Participation handler (replace everything) =====",
    participation,
    "",
  ].join("\n");
}

// ---- what was heard ------------------------------------------------------------------------------------------------

export interface HandlerStatus {
  piece: HandlerPiece;
  expected: string;
  /** The version the piece last reported: null when it was never heard, `legacy-<n>` for an old integer, `unversioned` for none. */
  heard: string | null;
  heardAt: string | null;
  /** The piece last reported exactly the expected version. */
  current: boolean;
}

interface HeardEntry {
  v: string;
  at: string;
}

/** Where the contract lives in the support dir. */
export const CLIQ_HANDLER_CONTRACT_FILE = "cliq-handler-contract.json";

export interface HandlerContractOptions {
  /** `cliq-handler-contract.json` in the support dir: the daemon (which hears the records) writes it, the session host reads it. */
  file: string;
  now?: () => number;
  /** A piece became current or stopped being current (one log line, and the mirror's cue to pause or resume). */
  onChange?: (piece: HandlerPiece, current: boolean) => void;
}

/**
 * What each pasted piece last reported, compared with what it must report. The file is the only memory: the setup
 * wizard in the daemon and the Room mirror in the session host both ask it, neither keeps a copy.
 */
export class HandlerContract {
  private readonly now: () => number;
  private cache: { stamp: string; heard: Partial<Record<HandlerPiece, HeardEntry>> } | null = null;
  private lastCurrent: Partial<Record<HandlerPiece, boolean>> | null = null;
  private readonly listeners = new Set<(piece: HandlerPiece, current: boolean) => void>();

  constructor(private readonly o: HandlerContractOptions) {
    this.now = o.now ?? Date.now;
    if (o.onChange) this.listeners.add(o.onChange);
  }

  /** Called when a piece becomes current or stops being. Returns the unsubscribe. */
  subscribe(listener: (piece: HandlerPiece, current: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  expected(piece: HandlerPiece): string {
    return expectedVersions()[piece];
  }

  private load(): Partial<Record<HandlerPiece, HeardEntry>> {
    let stamp = "none";
    try {
      const stat = fs.statSync(this.o.file);
      stamp = `${stat.mtimeMs}:${stat.size}`;
    } catch {
      // not written yet
    }
    if (this.cache?.stamp === stamp) return this.cache.heard;
    let heard: Partial<Record<HandlerPiece, HeardEntry>> = {};
    try {
      const value = JSON.parse(fs.readFileSync(this.o.file, "utf8")) as { heard?: unknown };
      if (value.heard && typeof value.heard === "object") {
        for (const piece of HANDLER_PIECES) {
          const entry = (value.heard as Record<string, unknown>)[piece] as Partial<HeardEntry> | undefined;
          if (entry && typeof entry.v === "string" && typeof entry.at === "string")
            heard[piece] = { v: entry.v, at: entry.at };
        }
      }
    } catch {
      heard = {};
    }
    this.cache = { stamp, heard };
    return heard;
  }

  private save(heard: Partial<Record<HandlerPiece, HeardEntry>>): void {
    fs.mkdirSync(path.dirname(this.o.file), { recursive: true });
    const tmp = `${this.o.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ heard }), { mode: 0o600 });
    fs.renameSync(tmp, this.o.file);
    this.cache = null;
  }

  status(piece: HandlerPiece): HandlerStatus {
    const entry = this.load()[piece];
    const expected = this.expected(piece);
    return {
      piece,
      expected,
      heard: entry?.v ?? null,
      heardAt: entry?.at ?? null,
      current: entry?.v === expected,
    };
  }

  isCurrent(piece: HandlerPiece): boolean {
    return this.status(piece).current;
  }

  view(): HandlerStatus[] {
    return HANDLER_PIECES.map((piece) => this.status(piece));
  }

  /** Records what a piece reported (`undefined`: its code predates versions, or the record carried none). */
  hear(piece: HandlerPiece, reported: string | undefined): void {
    // The state before this record is the baseline: the first record after a start can itself be the change.
    this.baseline();
    const heard = { ...this.load() };
    const v = reported ?? "unversioned";
    if (heard[piece]?.v !== v) {
      heard[piece] = { v, at: new Date(this.now()).toISOString() };
      this.save(heard);
    } else if (this.o.file) {
      // Same version again: only the time moves, and not on every record (a busy channel would rewrite the file).
      const age = this.now() - Date.parse(heard[piece]!.at);
      if (age > 60_000) {
        heard[piece] = { v, at: new Date(this.now()).toISOString() };
        this.save(heard);
      }
    }
    this.noticeChanges();
  }

  /** Hears a relay record's piece. A result for another source than the Incoming Webhook handler says nothing about it. */
  observe(record: CliqInboxRecord): void {
    if (record.kind === "result" && record.src !== "incoming") return;
    const piece = pieceOf(record);
    if (piece) this.hear(piece, record.v);
  }

  /** Looks at the file again (another process may have written it) and reports any change. Cheap: a stat. */
  refresh(): void {
    this.noticeChanges();
  }

  private baseline(): void {
    if (this.lastCurrent) return;
    const now: Partial<Record<HandlerPiece, boolean>> = {};
    for (const piece of HANDLER_PIECES) now[piece] = this.isCurrent(piece);
    this.lastCurrent = now;
  }

  private noticeChanges(): void {
    const now: Partial<Record<HandlerPiece, boolean>> = {};
    for (const piece of HANDLER_PIECES) now[piece] = this.isCurrent(piece);
    const before = this.lastCurrent;
    this.lastCurrent = now;
    if (!before) return;
    for (const piece of HANDLER_PIECES) {
      if (before[piece] === now[piece]) continue;
      logger.info(
        now[piece]
          ? `cliq handler ${piece} is current`
          : `cliq handler ${piece} is out of date: paste it again in Settings`,
        {},
      );
      for (const listener of this.listeners) listener(piece, now[piece] === true);
    }
  }
}
