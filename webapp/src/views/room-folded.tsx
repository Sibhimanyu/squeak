// A Room line drawn collapsed (spec 16, slice 16.5b; the Mac draws the same two): a trace line ("Upma changed the timer for
// Sibhi") and a Duck-to-Duck message. One muted line each; a disclosure opens the whole text in place. A Duck's chat never
// leaves the Owner's Mac, so there is no link to the turn: Details opens here.

import { useState } from "preact/hooks";
import type { RoomItem } from "../pond/derive.js";
import { tint } from "./marks.js";

type Folded = Extract<RoomItem, { kind: "trace" | "relay" }>;

export function FoldedLine({ item, age }: { item: Folded; age: string }) {
  const [open, setOpen] = useState(false);
  const relay = item.kind === "relay";
  return (
    <li class={`state-line folded ${relay ? "relay" : "trace"}`} data-post={item.id} data-fold={item.kind}>
      <span class="duck" style={tint(item.duck)} aria-hidden="true" />
      <span class="line">
        <strong>{item.duck}</strong>
        {relay ? (
          <>
            {" "}
            to <strong>{item.to}</strong>: {item.text}
          </>
        ) : (
          <> {item.text}</>
        )}{" "}
        <button type="button" class="link fold-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {relay ? (open ? "Hide full message" : "Show full message") : "Details"}
        </button>
        {open ? <span class="fold-more">{item.full}</span> : null}
      </span>
      <span class="meta">{age}</span>
    </li>
  );
}
