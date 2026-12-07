// The one quiet row a chat gets for each compaction: "Compacting…", then "Compacted · 412k → 38k tokens", or why it
// could not. It is a `system/note` carrying `compact`, so every surface that draws notes draws it; the host rewrites
// the same row as the compaction moves along (see `startCompactRow` and friends in host.ts).

export type CompactState = "running" | "done" | "failed";

export interface CompactInfo {
  state: CompactState;
  /** The host started it by itself (the chat got long), or the CLI did. */
  auto: boolean;
  /** Tokens before compaction. */
  before?: number;
  /** Tokens after: known once the next usage report arrives. */
  after?: number;
  reason?: string;
}

/** 412000 -> "412k", 38400 -> "38k", 850 -> "850", 1.2M -> "1.2M". */
export function tokenWords(n: number): string {
  if (n >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(Math.max(0, Math.round(n)));
}

export function compactText(c: CompactInfo): string {
  if (c.state === "running") return c.auto ? "Compacting automatically…" : "Compacting…";
  if (c.state === "failed") return `Couldn't compact: ${c.reason?.trim() || "something went wrong"}`;
  const head = c.auto ? "Compacted automatically" : "Compacted";
  if (c.before && c.after) return `${head} · ${tokenWords(c.before)} → ${tokenWords(c.after)} tokens`;
  if (c.before) return `${head} · was ${tokenWords(c.before)} tokens`;
  return head;
}

export function compactPayloadOf(c: CompactInfo): Record<string, unknown> {
  return { text: compactText(c), compact: { ...c }, ...(c.auto ? { autoCompact: true } : {}) };
}

/** What `system/compact_boundary` says: tokens before and who triggered it (`auto` / `manual`). */
export function boundaryInfo(payload: unknown): { before?: number; auto?: boolean } {
  const meta = (payload as { compact_metadata?: { pre_tokens?: unknown; trigger?: unknown } } | null)?.compact_metadata;
  const pre = meta?.pre_tokens;
  return {
    ...(typeof pre === "number" && pre > 0 ? { before: pre } : {}),
    ...(meta?.trigger === "auto" ? { auto: true } : meta?.trigger === "manual" ? { auto: false } : {}),
  };
}
