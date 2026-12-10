import { useEffect, useRef, useState } from "preact/hooks";
import type { Api } from "../api.js";
import { mergeEvents } from "../model.js";
import { startPolling } from "../poller.js";
import { routeHash, type Route, type Tab } from "../router.js";
import type { Invite, Me, Member, Pond, PondEvent, PondState } from "../types.js";
import { Room } from "./room.js";
import { Board } from "./board.js";
import { Tasks } from "./tasks.js";
import { People } from "./people.js";

/** The relay holds the events request open this long (seconds) until something new arrives: one request per wait, not one per 4 s. */
const HOLD_SECONDS = 50;
/** The pause between one held request and the next. */
const GAP_MS = 300;
const STATE_EVERY_MS = 20_000;

export interface PondData {
  pond: Pond;
  members: Member[];
  invites: Invite[] | undefined;
  state: PondState;
  events: PondEvent[];
}

export function PondPage({
  api,
  me,
  id,
  tab,
  onEnded,
  go,
}: {
  api: Api;
  me: Me;
  id: string;
  tab: Tab;
  onEnded: () => void;
  go: (r: Route) => void;
}) {
  const [data, setData] = useState<PondData | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const live = useRef<{ data: PondData | null; stateAt: number }>({ data: null, stateAt: 0 });

  /** `hold`: wait on the relay for new events (the live loop); a reload after a post or the first look never waits. */
  const refresh = async (full: boolean, hold = false) => {
    const cur = live.current.data;
    const stateDue = full || !cur || Date.now() - live.current.stateAt > STATE_EVERY_MS;
    const after = cur ? (cur.events.at(-1)?.seq ?? 0) : null;
    const [ev, st, detail] = await Promise.all([
      after === null ? Promise.resolve(null) : api.events(id, after, 200, hold ? HOLD_SECONDS : 0),
      stateDue ? api.state(id) : Promise.resolve(null),
      full || !cur ? api.pond(id) : Promise.resolve(null),
    ]);
    for (const r of [ev, st, detail]) {
      if (r && r.status === "unauthorized") return onEnded();
      if (r && r.status === "refused") return setProblem(r.message);
    }
    // The held request can outlive a reload that ran meanwhile: build on what is on screen now, not on what it started with.
    let next = live.current.data ?? cur;
    if (st && st.status === "ok") {
      live.current.stateAt = Date.now();
      if (!next) {
        // First load: the newest 200 events, so a long Room opens at its end.
        const first = await api.events(id, Math.max(0, st.value.seq - 200), 200);
        if (first.status !== "ok") return setProblem("Squeak can't be reached right now.");
        const d = detail && detail.status === "ok" ? detail.value : null;
        if (!d) return setProblem("Squeak can't be reached right now.");
        next = { pond: d.pond, members: d.members, invites: d.invites, state: st.value, events: first.value.events };
      } else next = { ...next, state: st.value };
    }
    if (next && ev && ev.status === "ok" && ev.value.events.length) {
      const merged = mergeEvents(next.events, ev.value.events);
      if (merged !== next.events) {
        next = { ...next, events: merged };
        // New events change the Board and Tasks: read them now rather than at the next 20 s.
        const again = await api.state(id);
        if (again.status === "ok") next = { ...next, state: again.value };
        live.current.stateAt = Date.now();
      }
    }
    if (next && detail && detail.status === "ok")
      next = { ...next, pond: detail.value.pond, members: detail.value.members, invites: detail.value.invites };
    if (next && next !== live.current.data) {
      live.current.data = next;
      setData(next);
    }
    setProblem(null);
  };

  useEffect(() => startPolling(() => refresh(false, true), GAP_MS, document), [id]);

  if (problem && !data)
    return (
      <main class="page">
        <p>{problem}</p>
        <a href="#/ponds">Back to your Ponds</a>
      </main>
    );
  if (!data)
    return (
      <main class="page">
        <p class="muted">Opening the Pond.</p>
      </main>
    );

  const tabs: { id: Tab; label: string }[] = [
    { id: "board", label: "Board" },
    { id: "tasks", label: "Tasks" },
    { id: "people", label: "People" },
  ];
  const reload = () => refresh(true);
  return (
    <main class="pond">
      <div class="pond-head">
        <a class="back" href="#/ponds">
          Ponds
        </a>
        <h1>{data.pond.name}</h1>
        <span class="muted remote">{data.pond.remote}</span>
      </div>
      <section class="room-col" aria-label="Room">
        <Room api={api} me={me} data={data} onPosted={reload} onEnded={onEnded} />
      </section>
      <aside class="side">
        <nav class="tabs" role="tablist">
          {tabs.map((t) => (
            <a
              key={t.id}
              role="tab"
              aria-selected={t.id === tab}
              class={t.id === tab ? "on" : ""}
              href={routeHash({ name: "pond", id, tab: t.id })}
              onClick={() => go({ name: "pond", id, tab: t.id })}
            >
              {t.label}
            </a>
          ))}
        </nav>
        {tab === "board" && <Board data={data} me={me} />}
        {tab === "tasks" && <Tasks api={api} me={me} data={data} onPosted={reload} onEnded={onEnded} />}
        {tab === "people" && <People api={api} data={data} onChanged={reload} onEnded={onEnded} />}
      </aside>
    </main>
  );
}
