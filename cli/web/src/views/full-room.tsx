import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Api } from "../api.js";
import { askedOf, boardOrder, harnessLabel, markOf, roomItems } from "../model.js";
import type { Me } from "../types.js";
import { Avatar, DuckGlyph, StateMark, crewStyle } from "../marks.js";
import { routeHash } from "../router.js";
import type { PondData } from "./pond.js";
import { PinnedQuestion } from "./answer.js";
import { Composer, Item } from "./room.js";

/** How close to the end still counts as "reading the newest": within this many pixels the page follows new messages. */
const FOLLOW_PX = 80;

/**
 * The Room as a page of its own: the conversation in chat order (oldest at the top, the newest at the bottom, which is
 * where it opens), the message box fixed under it, and what waits on this person pinned above. A slim strip names the
 * people and their Ducks with their goals; it goes away on a phone.
 */
export function FullRoom({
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
  const asked = askedOf(data.state, me);
  const waiting = new Set(asked.map((q) => q.n));
  const items = roomItems(data.events, me, data.state.questions).filter(
    (it) => !(it.type === "question" && waiting.has(it.n)),
  );
  const feed = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const seen = useRef(0);
  const [fresh, setFresh] = useState(0);
  const now = Date.now();
  const last = items.at(-1)?.key ?? 0;

  const toEnd = () => {
    const el = feed.current;
    if (el) el.scrollTop = el.scrollHeight;
    following.current = true;
    seen.current = last;
    setFresh(0);
  };
  // Opens at the newest; afterwards follows new messages unless the person has scrolled up to read.
  useLayoutEffect(() => {
    if (seen.current === 0 || following.current) return toEnd();
    const newer = items.filter((it) => typeof it.key === "number" && it.key > seen.current).length;
    setFresh(newer);
  }, [last]);

  const ducks = boardOrder(data.state.ducks);
  return (
    <main class="fullroom">
      <header class="fr-head">
        <a class="back" href={routeHash({ name: "pond", id: data.pond.id, tab: "board" })}>
          &larr; {data.pond.name}
        </a>
        <h1>Room</h1>
      </header>
      {asked.length > 0 && (
        <div class="fr-pinned">
          {asked.map((q) => (
            <PinnedQuestion key={q.n} api={api} pondId={data.pond.id} q={q} onPosted={onPosted} onEnded={onEnded} />
          ))}
        </div>
      )}
      <div class="fr-body">
        <div class="fr-feedwrap">
          <div
            class="fr-feed"
            ref={feed}
            role="log"
            aria-label="Room"
            onScroll={(e) => {
              const el = e.currentTarget as HTMLDivElement;
              following.current = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_PX;
              if (following.current && fresh) {
                seen.current = last;
                setFresh(0);
              }
            }}
          >
            {items.length === 0 && <p class="muted">Nothing has been said yet. Say something below.</p>}
            {items.map((it) => (
              <Item key={it.key} it={it} now={now} />
            ))}
          </div>
          {fresh > 0 && (
            <button class="fr-new" onClick={toEnd}>
              New messages
            </button>
          )}
        </div>
        <aside class="fr-people" aria-label="People and their Ducks">
          {data.members.map((m) => {
            const mine = ducks.filter((d) => d.owner.userId === m.userId);
            return (
              <section class="fr-person" style={crewStyle(m.userId)} key={m.userId}>
                <div class="fr-who">
                  <Avatar name={m.name} uid={m.userId} />
                  <b>{m.name}</b>
                </div>
                {mine.map((d) => (
                  <div class="fr-duck" key={d.id}>
                    <DuckGlyph uid={m.userId} small />
                    <div>
                      <span>
                        <b>{d.name}</b> <span class="muted">{harnessLabel(d.harness)}</span>
                      </span>
                      {(d.goal || d.intent) && <p class="muted small">{d.goal || d.intent}</p>}
                    </div>
                    <StateMark mark={markOf(d.status)} />
                  </div>
                ))}
              </section>
            );
          })}
        </aside>
      </div>
      <div class="fr-compose">
        <Composer api={api} me={me} data={data} onPosted={onPosted} onEnded={onEnded} />
      </div>
    </main>
  );
}
