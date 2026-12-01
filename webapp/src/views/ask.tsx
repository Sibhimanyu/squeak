// Ask the Owner (spec 13), on the web. A Member whose role is refused an action the Owner could grant sees, beside the refusal
// sentence, "Ask <Owner>"; after asking the control reads "Asked <Owner> · waiting" with Withdraw; a decline leaves it drawn
// disabled with the time left. The Owner sees the request pinned over the Room with Allow once / Always allow / Decline. The
// browser writes acts only (an ask, a withdrawal, an answer); the Owner's Mac applies them and writes the policy.

import { useState } from "preact/hooks";
import type { AskableAction } from "../../../src/shared/pond-documents.js";
import { askControlOf, type AccessAsk } from "../pond/asks.js";
import type { NeedsYouItem } from "../pond/derive.js";
import type { PondSession, SendResult } from "../pond/session.js";
import { Warning } from "./marks.js";
import { FAILED_SEND } from "./parts.js";

const ACTION_WORDS: Record<AskableAction, string> = {
  "start-duck": "start a Duck",
  "message-duck": "message this Duck",
};

/** The Member's control for one refused action: Ask, the waiting pill with Withdraw, or the time left after a decline. */
export function AskOwner(props: {
  session: PondSession;
  owner: string;
  action: AskableAction;
  asks: readonly AccessAsk[];
  memberId: string;
  now: number;
  /** A `message-duck` ask names the Duck. */
  threadId?: string;
  /** What the words ask for when the box is left empty. */
  fallback: string;
}) {
  const { session, owner, action } = props;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const control = askControlOf(props.asks, props.memberId, action, props.now, props.threadId);
  const mine = props.asks.find(
    (a) =>
      a.memberId === props.memberId &&
      a.action === action &&
      (props.threadId === undefined || a.threadId === props.threadId) &&
      (a.state === "open" || a.state === "answering"),
  );

  if (control?.kind === "waiting" && mine) {
    return (
      <span class="ask" data-ask="waiting">
        <span class="pill">Asked {owner} · waiting</span>
        <button
          type="button"
          class="link"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const result = await session.withdrawAsk(mine.key);
            setBusy(false);
            setFailed(result !== "sent");
          }}
        >
          Withdraw
        </button>
        {failed ? (
          <span class="failure-line" role="alert">
            {FAILED_SEND}
          </span>
        ) : null}
      </span>
    );
  }
  if (control?.kind === "blocked") {
    return (
      <span class="ask" data-ask="blocked">
        <button type="button" class="outline" disabled>
          Ask {owner}
        </button>
        <span class="note">
          {owner} declined · ask again in {control.hours === 1 ? "1 hour" : `${control.hours} hours`}
        </span>
      </span>
    );
  }
  if (!open) {
    return (
      <span class="ask" data-ask="idle">
        <button type="button" class="outline" onClick={() => setOpen(true)}>
          Ask {owner}
        </button>
        <span class="note">{owner} decides</span>
      </span>
    );
  }
  const send = async (e: Event): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const body = text.trim() || props.fallback;
    const result: SendResult = await session.askOwner(
      action === "start-duck"
        ? { action, text: body, agent: "claude", model: "default" }
        : { action, text: body, threadId: props.threadId ?? "" },
    );
    setBusy(false);
    if (result === "sent") setOpen(false);
    else setFailed(true);
  };
  return (
    <form class="ask sheet" data-ask="sheet" onSubmit={(e) => void send(e)}>
      <label>
        <span class="note">
          Ask {owner} to {ACTION_WORDS[action]}. A message is optional.
        </span>
        <textarea
          aria-label={`Message for ${owner}`}
          rows={2}
          value={text}
          placeholder={props.fallback}
          onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
        />
      </label>
      <span class="row">
        <button type="submit" class="primary" disabled={busy}>
          Ask {owner}
        </button>
        <button type="button" class="link" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </span>
      {failed ? (
        <span class="failure-line" role="alert">
          {FAILED_SEND}
        </span>
      ) : null}
    </form>
  );
}

/** The Owner's pinned request: what was asked, then Allow once / Always allow / Decline (a decline may say why). */
export function AccessPin(props: { item: NeedsYouItem; session: PondSession; more: string }) {
  const { item, session } = props;
  const access = item.access!;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const answer = async (choice: "allow-once" | "always-allow" | "decline"): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const result = await session.answerAsk(
      access.key,
      choice,
      choice === "decline" ? reason.trim() || undefined : undefined,
    );
    setBusy(false);
    if (result !== "sent") setFailed(true);
  };
  return (
    <aside class="pin access" data-block="pin" data-reason="access" aria-label="Needs you">
      <div class="tx">
        <strong>{item.title}</strong>
        <small>
          {access.text}
          {props.more ? <span class="more">{props.more}</span> : null}
        </small>
        {declining ? (
          <input
            aria-label="Reason"
            placeholder="Add a reason (optional)"
            value={reason}
            maxLength={200}
            onInput={(e) => setReason((e.target as HTMLInputElement).value)}
          />
        ) : null}
        {failed ? (
          <span class="failure-line" role="alert">
            {FAILED_SEND}
          </span>
        ) : null}
      </div>
      <Warning />
      <span class="acts">
        {declining ? (
          <>
            <button
              type="button"
              class="outline"
              disabled={busy}
              data-answer="decline"
              onClick={() => void answer("decline")}
            >
              Send decline
            </button>
            <button type="button" class="link" onClick={() => setDeclining(false)}>
              Back
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              class="primary answer"
              disabled={busy}
              data-answer="allow-once"
              onClick={() => void answer("allow-once")}
            >
              Allow once
            </button>
            <button
              type="button"
              class="outline"
              disabled={busy}
              data-answer="always-allow"
              onClick={() => void answer("always-allow")}
            >
              Always allow
            </button>
            <button type="button" class="outline" disabled={busy} onClick={() => setDeclining(true)}>
              Decline
            </button>
          </>
        )}
      </span>
    </aside>
  );
}
