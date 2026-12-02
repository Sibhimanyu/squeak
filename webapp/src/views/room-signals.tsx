// What the Room draws from its live signals (19.10): who is here, who is typing, the relay's read marker. `useRoomSignals`
// owns the timers and requests; with `enabled` false (the Pond's documents carry no thread fields) it does nothing at all.

import { useEffect, useRef, useState } from "preact/hooks";
import type { Markers, PondSignals, SignalView } from "../relay/room-signals.js";
import { HERE_EVERY_MS } from "../relay/room-signals.js";
import { hereLabel, typingLine } from "../pond/room-copy.js";
import type { Member } from "../pond/people-format.js";
import { firstName } from "../pond/derive.js";
import { Avatar } from "./marks.js";

const EMPTY: SignalView = { here: [], typing: [] };
const visible = (): boolean => typeof document === "undefined" || document.visibilityState !== "hidden";

export interface RoomSignalsState extends SignalView {
  /** The relay has answered (or failed to) for the read marker: the divider may be placed. True at once when disabled. */
  ready: boolean;
  markers: Markers | null;
}

/** Subscribes to the Pond's signals and, while the Room is open and the page visible, announces "here" every 20 s. */
export function useRoomSignals(signals: PondSignals | null, enabled: boolean, open: boolean): RoomSignalsState {
  const on = enabled && signals !== null;
  const [view, setView] = useState<SignalView>(EMPTY);
  const [markers, setMarkers] = useState<{ done: boolean; value: Markers | null }>({ done: false, value: null });
  useEffect(() => {
    if (!on || !signals) return;
    setView(signals.view());
    const off = signals.subscribe(() => setView(signals.view()));
    void signals.load();
    let live = true;
    void signals.markers().then((value) => live && setMarkers({ done: true, value }));
    return () => {
      live = false;
      off();
    };
  }, [signals, on]);
  useEffect(() => {
    if (!on || !signals || !open) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = (): void => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const start = (): void => {
      if (timer || !visible()) return;
      void signals.sendHere();
      timer = setInterval(() => void signals.sendHere(), HERE_EVERY_MS);
    };
    const change = (): void => (visible() ? start() : stop());
    start();
    document.addEventListener("visibilitychange", change);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", change);
    };
  }, [signals, on, open]);
  return { ...(on ? view : EMPTY), ready: !on || markers.done, markers: on ? markers.value : null };
}

/** Members of the Pond that are in `ids` (account ids), this person left out, in the Pond's order. */
export function othersIn(members: readonly Member[], ids: readonly string[], selfAccount: string | null): Member[] {
  return members.filter((m) => m.accountId !== null && m.accountId !== selfAccount && ids.includes(m.accountId));
}

/** Small avatars of who is here now, beside the Pond's people. */
export function HereNow({ people }: { people: readonly Member[] }) {
  if (people.length === 0) return null;
  return (
    <span class="here-now" data-here="" role="img" aria-label={hereLabel(people.map((m) => firstName(m.name)))}>
      {people.map((m) => (
        <Avatar key={m.id} name={m.name} small />
      ))}
    </span>
  );
}

/** "Asha is typing…", gone when they stop. */
export function TypingLine({ people }: { people: readonly Member[] }) {
  if (people.length === 0) return null;
  return (
    <p class="typing-line" role="status" data-typing="">
      {typingLine(people.map((m) => firstName(m.name)))}
    </p>
  );
}

/** Notices for the mentions in `fresh` (the newest three), once each across devices: `Notification` only if already granted. */
export function useMentionNotices(
  signals: PondSignals | null,
  fresh: readonly { seq: number; title: string; body: string }[],
  enabled: boolean,
): void {
  const done = useRef(0);
  useEffect(() => {
    const N = typeof Notification === "undefined" ? null : Notification;
    if (!enabled || !signals || !N || N.permission !== "granted") return;
    const todo = fresh.filter((f) => f.seq > done.current);
    if (todo.length === 0) return;
    done.current = Math.max(...todo.map((f) => f.seq));
    for (const f of todo.slice(-3)) {
      try {
        new N(f.title, { body: f.body, tag: `squeak-mention-${f.seq}` });
      } catch {
        // a browser that refuses to construct one: the highlighted row is still there
      }
    }
    signals.markNotified(done.current);
  }, [signals, enabled, fresh.map((f) => f.seq).join()]);
}
