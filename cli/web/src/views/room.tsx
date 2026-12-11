import { useRef, useState } from "preact/hooks";
import type { Api } from "../api.js";
import { askedOf, ago, insertMention, mentionAt, mentionOptions, roomItems, type RoomItem } from "../model.js";
import type { Me } from "../types.js";
import { DuckGlyph, Avatar, Triangle } from "../marks.js";
import { routeHash } from "../router.js";
import type { PondData } from "./pond.js";
import { PinnedQuestion } from "./answer.js";

export function Room({
  api,
  me,
  data,
  onPosted,
  onEnded,
  pinQuestions,
}: {
  api: Api;
  me: Me;
  data: PondData;
  onPosted: () => Promise<void>;
  onEnded: () => void;
  /** Show the Questions waiting on this person at the top of the panel (on a phone the page shows them above everything). */
  pinQuestions: boolean;
}) {
  const asked = askedOf(data.state, me);
  const waiting = new Set(asked.map((q) => q.n));
  // Newest first, with the Questions pinned on top shown there only.
  const items = roomItems(data.events, me, data.state.questions)
    .filter((it) => !(it.type === "question" && waiting.has(it.n)))
    .reverse();
  const now = Date.now();
  return (
    <aside class="room-panel" aria-label="Room">
      <div class="room-head">
        <h2>Room</h2>
        <span class="muted">Newest first</span>
        <button
          class="icon-btn"
          onClick={() => {
            window.location.hash = routeHash({ name: "pond", id: data.pond.id, tab: "room" });
          }}
          aria-label="Open the Room"
          title="Open the Room"
        >
          <svg
            viewBox="0 0 20 20"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            aria-hidden="true"
          >
            <path d="M12 3h5v5M8 17H3v-5M17 3l-6 6M3 17l6-6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>
      {pinQuestions &&
        asked.map((q) => (
          <PinnedQuestion key={q.n} api={api} pondId={data.pond.id} q={q} onPosted={onPosted} onEnded={onEnded} />
        ))}
      <div class="room">
        {items.length === 0 && <p class="muted">Nothing has been said yet. Say something below.</p>}
        {items.map((it) => (
          <Item key={it.key} it={it} now={now} />
        ))}
      </div>
      <Composer api={api} me={me} data={data} onPosted={onPosted} onEnded={onEnded} />
    </aside>
  );
}

export function Item({ it, now }: { it: RoomItem; now: number }) {
  if (it.type === "note") return <p class="note">{it.text}</p>;
  if (it.type === "line")
    return (
      <div class={`line${it.mine ? " mine" : ""}`}>
        {it.person ? <Avatar name={it.who} uid={it.uid} /> : <DuckGlyph uid={it.uid} />}
        <div>
          <div class="by">
            <strong>{it.who}</strong> <span class="muted">{ago(it.at, now)}</span>
          </div>
          <p class="text">{it.text}</p>
        </div>
      </div>
    );
  if (it.type === "milestone")
    return (
      <div class="line">
        <span class="spacer" />
        <div>
          <div class="by">
            <strong>{it.title}</strong>
            <span class="muted">
              {it.who} · {ago(it.at, now)}
            </span>
          </div>
          {it.text && <p class="text">{it.text}</p>}
          {it.pr && (
            <a class="pr" href={safeHref(it.pr)} rel="noreferrer noopener" target="_blank">
              {it.pr.replace(/^https?:\/\/(www\.)?/, "")}
            </a>
          )}
        </div>
      </div>
    );
  return (
    <div class="line">
      <span class="spacer">{!it.answered && <Triangle />}</span>
      <div>
        <div class="by">
          <strong>
            {it.who} asks {it.to}
          </strong>
          <span class="muted">
            q{it.n} · {ago(it.at, now)}
          </span>
        </div>
        <p class="text">{it.text}</p>
        <p class="muted">{it.answered ? "Answered" : `Waiting for ${it.to}`}</p>
      </div>
    </div>
  );
}

const safeHref = (u: string): string => (/^https?:\/\//.test(u) ? u : "#");

export function Composer({
  api,
  me,
  data,
  onPosted,
  onEnded,
}: {
  api: Api;
  me: Me;
  data: PondData;
  onPosted: () => Promise<void>;
  onEnded: () => void;
}) {
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const at = mentionAt(text, caret);
  const options = at ? mentionOptions(at.query, data.state.ducks, data.members, me) : [];

  const choose = (i: number) => {
    const o = options[i];
    if (!o) return;
    const r = insertMention(text, caret, o);
    setText(r.text);
    setCaret(r.caret);
    queueMicrotask(() => {
      box.current?.focus();
      box.current?.setSelectionRange(r.caret, r.caret);
    });
  };
  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setErr("");
    const r = await api.post(data.pond.id, { kind: "say", text: body });
    setBusy(false);
    if (r.status === "unauthorized") return onEnded();
    if (r.status !== "ok")
      return setErr(
        r.status === "refused" ? r.message : "Squeak can't be reached right now. Your words are still here.",
      );
    setText("");
    setCaret(0);
    await onPosted();
  };
  return (
    <form
      class="composer"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      {options.length > 0 && (
        <ul class="mentions" role="listbox" aria-label="Mention">
          {options.map((o, i) => (
            <li
              key={o.insert + o.kind}
              role="option"
              aria-selected={i === pick}
              class={i === pick ? "on" : ""}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(i);
              }}
            >
              {o.label} <span class="muted">{o.kind === "duck" ? "Duck" : "person"}</span>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={box}
        value={text}
        rows={2}
        maxLength={4000}
        placeholder="Say something. @ to mention"
        aria-label="Say something to the Room"
        onInput={(e) => {
          const t = e.currentTarget as HTMLTextAreaElement;
          setText(t.value);
          setCaret(t.selectionStart);
          setPick(0);
        }}
        onKeyUp={(e) => setCaret((e.currentTarget as HTMLTextAreaElement).selectionStart)}
        onClick={(e) => setCaret((e.currentTarget as HTMLTextAreaElement).selectionStart)}
        onKeyDown={(e) => {
          if (options.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setPick((p) => (p + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
          } else if (options.length && (e.key === "Enter" || e.key === "Tab")) {
            e.preventDefault();
            choose(pick);
          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div class="composer-row">
        {err ? (
          <span class="error" role="alert">
            {err}
          </span>
        ) : (
          <span class="muted">Ducks wake only when you @ them.</span>
        )}
        <button class="btn outline" disabled={busy || !text.trim()}>
          Say
        </button>
      </div>
    </form>
  );
}
