import { useState } from "preact/hooks";
import type { Api } from "../api.js";
import { Triangle } from "../marks.js";
import type { Question } from "../types.js";

/** The answer box for one Question waiting on this person: posts the answer to the Room, where the asking Duck reads it. */
export function AnswerBox({
  api,
  pondId,
  q,
  onPosted,
  onEnded,
  button = "Send",
}: {
  api: Api;
  pondId: string;
  q: Pick<Question, "n">;
  onPosted: () => Promise<void>;
  onEnded: () => void;
  button?: string;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setErr("");
    const r = await api.post(pondId, { kind: "answer", question: q.n, text: text.trim() });
    setBusy(false);
    if (r.status === "unauthorized") return onEnded();
    if (r.status !== "ok")
      return setErr(r.status === "refused" ? r.message : "Squeak can't be reached right now. Try again.");
    setText("");
    await onPosted();
  };
  return (
    <form class="answer" onSubmit={submit}>
      <input
        value={text}
        onInput={(e) => setText((e.currentTarget as HTMLInputElement).value)}
        placeholder="Your answer"
        aria-label={`Answer q${q.n}`}
        maxLength={4000}
        enterkeyhint="send"
      />
      <button class="btn" disabled={busy || !text.trim()}>
        {button}
      </button>
      {err && (
        <p class="error" role="alert">
          {err}
        </p>
      )}
    </form>
  );
}

/** A Question waiting on this person, as a card: who asks, the words, the answer box. */
export function PinnedQuestion({
  api,
  pondId,
  q,
  onPosted,
  onEnded,
}: {
  api: Api;
  pondId: string;
  q: Question;
  onPosted: () => Promise<void>;
  onEnded: () => void;
}) {
  return (
    <div class="pinned">
      <div class="who">
        <Triangle />
        <b>{q.from.name}</b> asks you
      </div>
      <p class="qtext">{q.text}</p>
      <AnswerBox api={api} pondId={pondId} q={q} onPosted={onPosted} onEnded={onEnded} />
      <p class="hint">Your answer goes to the Room and straight to {q.from.name}.</p>
    </div>
  );
}
