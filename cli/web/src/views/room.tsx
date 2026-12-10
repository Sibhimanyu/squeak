import { useEffect, useRef, useState } from "preact/hooks";
import type { Api } from "../api.js";
import { ago, insertMention, mentionAt, mentionOptions, roomItems, type RoomItem } from "../model.js";
import type { Me } from "../types.js";
import { Avatar } from "../marks.js";
import { Triangle } from "../marks.js";
import type { PondData } from "./pond.js";

export function Room({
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
  const items = roomItems(data.events, me, data.state.questions);
  const end = useRef<HTMLDivElement>(null);
  const last = items.at(-1)?.key;
  // Follow the end of the Room when a new line arrives, unless the person has scrolled up to read.
  const pinned = useRef(true);
  useEffect(() => {
    if (pinned.current) end.current?.scrollIntoView({ block: "end" });
  }, [last]);
  const now = Date.now();
  return (
    <>
      <div
        class="room"
        onScroll={(e) => {
          const el = e.currentTarget as HTMLDivElement;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {items.length === 0 && <p class="muted pad">Nothing has been said yet. Say something below.</p>}
        {items.map((it) => (
          <Item key={it.key} it={it} now={now} api={api} pondId={data.pond.id} onPosted={onPosted} onEnded={onEnded} />
        ))}
        <div ref={end} />
      </div>
      <Composer api={api} me={me} data={data} onPosted={onPosted} onEnded={onEnded} />
    </>
  );
}

function Item({
  it,
  now,
  api,
  pondId,
  onPosted,
  onEnded,
}: {
  it: RoomItem;
  now: number;
  api: Api;
  pondId: string;
  onPosted: () => Promise<void>;
  onEnded: () => void;
}) {
  if (it.type === "note") return <p class="note">{it.text}</p>;
  if (it.type === "line")
    return (
      <div class={`line${it.mine ? " mine" : ""}`}>
        <Avatar name={it.who} />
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
      <div class="card milestone">
        <div class="by">
          <strong>{it.title}</strong>{" "}
          <span class="muted">
            {it.who} · {ago(it.at, now)}
          </span>
        </div>
        {it.text && <p class="text">{it.text}</p>}
        {it.pr && (
          <a href={safeHref(it.pr)} rel="noreferrer noopener" target="_blank">
            {it.pr}
          </a>
        )}
      </div>
    );
  return <Question it={it} now={now} api={api} pondId={pondId} onPosted={onPosted} onEnded={onEnded} />;
}

const safeHref = (u: string): string => (/^https?:\/\//.test(u) ? u : "#");

function Question({
  it,
  now,
  api,
  pondId,
  onPosted,
  onEnded,
}: {
  it: Extract<RoomItem, { type: "question" }>;
  now: number;
  api: Api;
  pondId: string;
  onPosted: () => Promise<void>;
  onEnded: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const answer = async (e: Event) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    const r = await api.post(pondId, { kind: "answer", question: it.n, text: text.trim() });
    setBusy(false);
    if (r.status === "unauthorized") return onEnded();
    if (r.status !== "ok")
      return setErr(r.status === "refused" ? r.message : "Squeak can't be reached right now. Try again.");
    setText("");
    await onPosted();
  };
  return (
    <div class={`card question${it.forMe && !it.answered ? " forme" : ""}`}>
      <div class="by">
        {!it.answered && <Triangle />}
        <strong>
          {it.who} asks {it.to}
        </strong>{" "}
        <span class="muted">
          q{it.n} · {ago(it.at, now)}
        </span>
      </div>
      <p class="text">{it.text}</p>
      {it.answered ? (
        <p class="muted">Answered</p>
      ) : it.forMe ? (
        <form class="answer" onSubmit={answer}>
          <input
            value={text}
            onInput={(e) => setText((e.currentTarget as HTMLInputElement).value)}
            placeholder="Your answer"
            aria-label={`Answer q${it.n}`}
            maxLength={4000}
          />
          <button class="primary" disabled={busy || !text.trim()}>
            Answer
          </button>
          {err && (
            <p class="error" role="alert">
              {err}
            </p>
          )}
        </form>
      ) : (
        <p class="muted">Waiting for {it.to}</p>
      )}
    </div>
  );
}

function Composer({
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
        placeholder={`Say something to the Room as ${me.name || "yourself"}. @ picks a Duck or a person.`}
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
          <span class="muted">Posts as you. Ducks are woken only when you @ them.</span>
        )}
        <button class="primary" disabled={busy || !text.trim()}>
          Send
        </button>
      </div>
    </form>
  );
}
