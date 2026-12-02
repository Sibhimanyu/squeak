// Small pieces of a Room row: attachment chips, the unread divider, the jump-to-latest button and a message's text with
// its @mentions drawn. Each draws what the Mac draws (macos Room rows) from the Room's own documents; none decides anything.

import type { BlobRef } from "../../../src/shared/room-documents.js";
import { mentionParts } from "../pond/mentions.js";
import { attachmentSize, JUMP_TO_LATEST, NEW_DIVIDER, newMessages } from "../pond/room-copy.js";

/** Pictures and files a post carries, one chip each. The bytes open on the Mac for now (no blob client on the web). */
export function Attachments({ blobs }: { blobs: readonly BlobRef[] }) {
  if (blobs.length === 0) return null;
  return (
    <ul class="attachments" aria-label="Attachments" data-block="attachments">
      {blobs.map((b) => (
        <li key={b.id} class={`chip ${b.kind}`} data-blob={b.id} data-kind={b.kind}>
          <span class="glyph" aria-hidden="true">
            {b.kind === "image" ? "▣" : "▤"}
          </span>
          <span class="name">{b.name}</span>
          <span class="size">{attachmentSize(b.size)}</span>
        </li>
      ))}
    </ul>
  );
}

/** A line with "New" in a pill on both sides of the first row you have not seen. */
export function UnreadDivider() {
  return (
    <li class="unread-divider" role="separator" aria-label="New messages" data-unread="">
      <span class="pill">{NEW_DIVIDER}</span>
    </li>
  );
}

/** Always there when the feed is scrolled off the bottom; says how many arrived meanwhile. */
export function JumpToLatest({ count, onJump }: { count: number; onJump: () => void }) {
  return (
    <button
      type="button"
      class="jump-latest"
      data-jump=""
      aria-label={count > 0 ? newMessages(count) : JUMP_TO_LATEST}
      onClick={onJump}
    >
      <svg
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M12 5v14M5 12l7 7 7-7" />
      </svg>
      {count > 0 ? <span class="count">{newMessages(count)}</span> : null}
    </button>
  );
}

/** A message's words with each @mention of a known name set apart. */
export function MentionText({ text, names }: { text: string; names: readonly string[] }) {
  const parts = mentionParts(text, names);
  return (
    <>
      {parts.map((p, i) =>
        p.mention ? (
          <span key={i} class="mention">
            {p.text}
          </span>
        ) : (
          p.text
        ),
      )}
    </>
  );
}
