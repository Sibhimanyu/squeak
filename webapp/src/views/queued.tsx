// 21.12b: the messages waiting for a working Duck (mock 21.0, docs/mocks/2026-11-30/chat-queue): one card each with the sender's
// name and words. A person who may change one (its sender, or the Owner) gets a menu: Withdraw, Edit, Send now. Each is a signed
// command the Owner's Mac applies; the card stays (marked) until the Mac says the message left the queue. Everyone else sees the
// card with nothing to press.

import { useState } from "preact/hooks";
import type { QueuedItem } from "../pond/derive.js";
import type { SendResult } from "../pond/session.js";

export type QueuedAct = "withdraw" | "edit-queued" | "steer-queued";

export interface QueuedCardsProps {
  items: readonly QueuedItem[];
  /** Whether this person may withdraw, edit or send this one now (its sender, or the Owner). */
  canChange: (item: QueuedItem) => boolean;
  act: (act: QueuedAct, item: QueuedItem, text?: string) => Promise<SendResult>;
}

const DOING: Record<QueuedAct, string> = {
  withdraw: "Withdrawing…",
  "edit-queued": "Saving…",
  "steer-queued": "Sending now…",
};
const DONE: Record<QueuedAct, string> = {
  withdraw: "Withdrawn",
  "edit-queued": "Saved",
  "steer-queued": "Sent now",
};

const FAILED = ["Sign in again to do that.", "Didn't go. Try again."];

export function QueuedCards(props: QueuedCardsProps) {
  const [menu, setMenu] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  // What each card says while its command is out: the line under it, and the words an Edit just saved.
  const [line, setLine] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<Record<string, string>>({});
  if (props.items.length === 0) return null;

  const run = async (act: QueuedAct, item: QueuedItem, text?: string) => {
    setMenu(null);
    setLine((l) => ({ ...l, [item.id]: DOING[act] }));
    const result = await props.act(act, item, text);
    if (result === "sent") {
      setLine((l) => ({ ...l, [item.id]: DONE[act] }));
      if (act === "edit-queued" && text !== undefined) setSaved((s) => ({ ...s, [item.id]: text }));
    } else {
      setLine((l) => ({
        ...l,
        [item.id]: FAILED[result === "signed-out" ? 0 : 1]!,
      }));
    }
  };

  return (
    <section class="queue" data-block="queue" aria-label="Waiting messages">
      <p class="qmeta">{props.items.length} queued</p>
      {props.items.map((item) => {
        const text = saved[item.id] ?? item.text;
        const changes = props.canChange(item);
        // Out, or done for good (a withdrawn or sent card goes when the Mac says so): nothing more to press. A saved edit may be edited again.
        const busy =
          line[item.id] !== undefined && line[item.id] !== DONE["edit-queued"] && !FAILED.includes(line[item.id]!);
        return (
          <div key={item.id} class="qcard" data-queued={item.id}>
            {editing?.id === item.id ? (
              <form
                class="qedit"
                onSubmit={(e) => {
                  e.preventDefault();
                  const next = editing.text.trim();
                  setEditing(null);
                  if (next && next !== text) void run("edit-queued", item, next);
                }}
              >
                <textarea
                  aria-label="Edit the queued message"
                  value={editing.text}
                  rows={2}
                  onInput={(e) => setEditing({ id: item.id, text: (e.currentTarget as HTMLTextAreaElement).value })}
                />
                <div class="qact">
                  <button type="submit" class="primary" disabled={!editing.text.trim()}>
                    Save
                  </button>
                  <button type="button" class="outline" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <>
                <div class="qbody">
                  <span class="who">{item.who}</span>
                  <span class="txt">{text}</span>
                  {line[item.id] ? (
                    <span class="qline" role="status">
                      {line[item.id]}
                    </span>
                  ) : null}
                </div>
                {changes ? (
                  <button
                    type="button"
                    class="more"
                    aria-label={`More for ${item.who}'s message`}
                    aria-haspopup="menu"
                    aria-expanded={menu === item.id}
                    disabled={busy}
                    onClick={() => setMenu(menu === item.id ? null : item.id)}
                  >
                    {"⋯"}
                  </button>
                ) : null}
              </>
            )}
            {menu === item.id ? (
              <div class="menu" role="menu">
                <button type="button" role="menuitem" class="mi neg" onClick={() => void run("withdraw", item)}>
                  Withdraw
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="mi"
                  onClick={() => {
                    setMenu(null);
                    setEditing({ id: item.id, text });
                  }}
                >
                  Edit
                </button>
                <button type="button" role="menuitem" class="mi hot" onClick={() => void run("steer-queued", item)}>
                  Send now
                </button>
              </div>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
