// A Duck's Room post as a card (spec 17, slice 17.6; the Mac draws the same one): headline, a status chip, up to four points,
// one line "For you:", and a Details disclosure that opens the longer write-up inline. Only drawn when the post carries `card`
// (daemon flag `roomCards`); a post without one is today's text line. The chip is a quiet outline in the status's colour:
// "Blocked" and "Needs you" are amber, never red (red is for failure, DESIGN.md); a status this build does not know is neutral.

import { useState } from "preact/hooks";
import type { RoomCard } from "../../../src/shared/pond-documents.js";

/** The card as read off the wire; `status` is a string so a word from a newer daemon draws neutral instead of failing. */
export type CardView = Omit<RoomCard, "status"> & { status: string };

const TONE: Record<string, string> = {
  "Ready to try": "ok",
  Done: "ok",
  "In progress": "work",
  Blocked: "warn",
  "Needs you": "warn",
};

export function RoomCardView({ card, detail }: { card: CardView; detail: string | null }) {
  const [open, setOpen] = useState(false);
  // Details falls back to the post's full body; with neither there is nothing to open.
  const more = card.details ?? detail ?? null;
  return (
    <div class="room-card">
      <div class="rc-head">
        <span class="rc-headline">{card.headline}</span>
        <span class={`rc-chip ${TONE[card.status] ?? "neutral"}`}>{card.status}</span>
      </div>
      {card.points.length > 0 ? (
        <ul>
          {card.points.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      ) : null}
      {card.forYou ? (
        <p class="rc-foryou">
          <strong>For you:</strong> {card.forYou}
        </p>
      ) : null}
      {more ? (
        <div class="rc-foot">
          <button type="button" class="link rc-details" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            Details
          </button>
        </div>
      ) : null}
      {more && open ? <p class="rc-more">{more}</p> : null}
    </div>
  );
}
