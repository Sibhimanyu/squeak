// Pieces the Pond and Duck screens share: the back bar, the session hook, "Open on your Mac" lines, the composer and the
// reason a Viewer sees instead of one.

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { insertMention, matchTargets, mentionQuery, type MentionTarget } from "../pond/mentions.js";
import { noOneCalled } from "../pond/room-copy.js";
import type { SendResult, PondSession, SessionState } from "../pond/session.js";
import { parentRoute, routePath, type Route } from "../router.js";

export const FAILED_SEND = "That didn't go through. Try again.";
export const OPEN_ON_MAC = "Open on your Mac";
export const href = (route: Route): string => `#${routePath(route)}`;

export function BackBar({ route, title, sub }: { route: Route; title: string; sub?: string | undefined }) {
  const parent = parentRoute(route);
  return (
    <header class="bar">
      {parent ? (
        <a class="back" href={href(parent)} aria-label="Back">
          <svg
            viewBox="0 0 24 24"
            width="20"
            height="20"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="m15 18-6-6 6-6" />
          </svg>
        </a>
      ) : null}
      <div class="titles">
        <h1>{title}</h1>
        {sub ? <span class="subtitle">{sub}</span> : null}
      </div>
    </header>
  );
}

export function useSession(session: PondSession | null): SessionState | null {
  const [state, setState] = useState<SessionState | null>(session ? session.state() : null);
  useEffect(() => {
    setState(session ? session.state() : null);
    return session?.subscribe(setState);
  }, [session]);
  return state;
}

/** A thing the web does not do: one plain line that says where it is done. Not a control. */
export function OpenOnMac({ text }: { text: string }) {
  return (
    <p class="mac-line" data-open-on-mac="">
      {text} · {OPEN_ON_MAC}
    </p>
  );
}

/**
 * Keeps the newest in view: scrolls to the bottom when something is added, unless the person has scrolled up to read.
 * `count` (how many rows there are) lets it say how many arrived while they were away: `away` is true off the bottom and
 * `newCount` counts the rows added since they left it; `jump` goes back down.
 */
export function useStickToBottom(signal: unknown, count = 0) {
  const ref = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const lastAtBottom = useRef(count);
  const [away, setAway] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stuck.current) {
      el.scrollTop = el.scrollHeight;
      lastAtBottom.current = count;
    }
  }, [signal]);
  const onScroll = (): void => {
    const el = ref.current;
    if (!el) return;
    stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    if (stuck.current) lastAtBottom.current = count;
    setAway(!stuck.current);
  };
  const jump = (): void => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    stuck.current = true;
    lastAtBottom.current = count;
    setAway(false);
  };
  return { ref, onScroll, away, newCount: away ? Math.max(0, count - lastAtBottom.current) : 0, jump };
}

export const VIEWER_LINE = (owner: string): string =>
  `You can read this Pond. Ask ${owner} to make you a Member to write.`;

export interface ComposerProps {
  /** Set when this person may not write here (the Viewer line replaces the box); drawn from `can.postRoom`, never from a role. */
  readOnly: boolean;
  /** The Owner's first name (the Viewer line names them). */
  owner: string;
  label: string;
  placeholder: string;
  send: (text: string, asTask?: boolean) => Promise<SendResult>;
  /** Offer "Make task": the message is posted and then asked to become a Task. */
  taskOption?: boolean | undefined;
  /** A quiet line under the box ("Sibhi approves Tasks"). */
  note?: string | undefined;
  /** The Pond policy says this person may not use the box: the daemon's refusal sentence, shown as the reason. */
  blocked?: string | undefined;
  /** The Pond's Ducks and people: typing @ offers them. Absent: no picker (a new Duck's first message). */
  mentions?: MentionTarget[] | undefined;
  /** The person is typing (19.10): called on each input with text in the box; the caller throttles. */
  onType?: (() => void) | undefined;
}

/** The list under "@": who matches what was typed, or "No one called ..." when nobody does. */
export function MentionPicker(props: {
  typed: string;
  matches: MentionTarget[];
  active: number;
  onPick: (t: MentionTarget) => void;
}) {
  if (props.matches.length === 0) {
    return (
      <p class="mention-pop empty" role="status" data-mention="none">
        {noOneCalled(props.typed)}
      </p>
    );
  }
  return (
    <ul class="mention-pop" role="listbox" aria-label="Mention" data-mention="list">
      {props.matches.map((t, i) => (
        <li key={`${t.kind}:${t.name}`} role="option" aria-selected={i === props.active}>
          <button
            type="button"
            class={i === props.active ? "on" : ""}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.onPick(t)}
          >
            <span class="who">{t.name}</span>
            <span class="kind">{t.kind === "duck" ? "Duck" : "Person"}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The composer at the bottom. A Viewer gets the reason instead (never a dead box). A failure keeps the words and says so once. */
export function Composer(props: ComposerProps) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [task, setTask] = useState(false);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  if (props.readOnly) {
    return (
      <p class="readonly" data-readonly="">
        {VIEWER_LINE(props.owner)}
      </p>
    );
  }
  if (props.blocked) {
    return (
      <form class="composer" data-blocked="" onSubmit={(e) => e.preventDefault()}>
        <div class="field">
          <textarea aria-label={props.label} placeholder={props.placeholder} rows={1} disabled />
          <button type="submit" class="primary send" aria-label="Send" disabled>
            <svg
              viewBox="0 0 24 24"
              width="19"
              height="19"
              fill="none"
              stroke="currentColor"
              stroke-width="2.2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="m5 12 7-7 7 7M12 19V5" />
            </svg>
          </button>
        </div>
        <p class="note" data-reason="">
          {props.blocked}
        </p>
      </form>
    );
  }
  const query = props.mentions && !dismissed ? mentionQuery(text, caret) : null;
  const matches = query ? matchTargets(props.mentions!, query.typed) : [];
  const pick = (t: MentionTarget): void => {
    if (!query) return;
    const next = insertMention(text, query, caret, t.name);
    setText(next.text);
    setCaret(next.caret);
    setActive(0);
    requestAnimationFrame(() => box.current?.setSelectionRange(next.caret, next.caret));
  };
  const onKey = (e: KeyboardEvent): void => {
    if (query && matches.length > 0 && !e.isComposing) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setActive((a) => (a + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pick(matches[Math.min(active, matches.length - 1)]!);
        return;
      }
    }
    if (query && e.key === "Escape") setDismissed(true);
    else if (e.key === "Enter" && !e.shiftKey && !e.isComposing) void submit(e);
  };
  const submit = async (e: Event): Promise<void> => {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setFailed(false);
    const result = await props.send(body, task);
    setBusy(false);
    if (result === "sent") {
      setText("");
      setTask(false);
    } else setFailed(true);
  };
  return (
    <form class="composer" onSubmit={(e) => void submit(e)}>
      {query ? <MentionPicker typed={query.typed} matches={matches} active={active} onPick={pick} /> : null}
      <div class="field">
        {props.taskOption ? (
          <button type="button" class="task-chip" aria-pressed={task} onClick={() => setTask(!task)}>
            <svg
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <path d="M5 12h14M12 5v14" />
            </svg>
            Make task
          </button>
        ) : null}
        <textarea
          ref={box}
          aria-label={props.label}
          placeholder={props.placeholder}
          rows={1}
          value={text}
          onInput={(e) => {
            const el = e.target as HTMLTextAreaElement;
            setText(el.value);
            if (el.value.trim()) props.onType?.();
            setCaret(el.selectionStart ?? el.value.length);
            setActive(0);
            setDismissed(false);
          }}
          onKeyUp={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
          onClick={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
          onKeyDown={onKey}
        />
        <button type="submit" class="primary send" aria-label="Send" disabled={busy || !text.trim()}>
          <svg
            viewBox="0 0 24 24"
            width="19"
            height="19"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="m5 12 7-7 7 7M12 19V5" />
          </svg>
        </button>
      </div>
      {failed ? (
        <p class="failure-line" role="alert">
          {FAILED_SEND}{" "}
          <button type="submit" class="link">
            Try again
          </button>
        </p>
      ) : null}
      {props.note ? <p class="note">{props.note}</p> : null}
    </form>
  );
}
