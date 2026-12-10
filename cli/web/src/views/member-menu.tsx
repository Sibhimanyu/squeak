import { useEffect, useRef, useState } from "preact/hooks";
import type { Api } from "../api.js";

/**
 * The Owner's small ⋯ menu on another Member's card: "Remove from Pond", then a plain confirm before anything happens.
 * Same card as the profile menu; Escape, an outside click or Cancel closes it.
 */
export function MemberMenu({
  api,
  pondId,
  userId,
  name,
  onRemoved,
  onEnded,
}: {
  api: Api;
  pondId: string;
  userId: string;
  name: string;
  /** Called once the relay has removed them, so the page can reload and say what is left to do on GitHub. */
  onRemoved: (name: string) => Promise<void>;
  onEnded: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    setConfirming(false);
    setErr("");
  };
  useEffect(() => {
    if (!open) return;
    const down = (e: Event) => {
      if (root.current && !root.current.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      close();
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    setErr("");
    const r = await api.removeMember(pondId, userId);
    setBusy(false);
    if (r.status === "unauthorized") return onEnded();
    if (r.status !== "ok")
      return setErr(r.status === "refused" ? r.message : "Squeak can't be reached right now. Try again.");
    close();
    await onRemoved(name);
  };

  return (
    <span class="member-menu" ref={root}>
      <button
        ref={trigger}
        class="dots"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={`More for ${name}`}
        onClick={() => (open ? close() : setOpen(true))}
      >
        &hellip;
      </button>
      {open && (
        <div class="profile-card member-card" role="group" aria-label={`${name}`}>
          {!confirming ? (
            <button class="menu-item danger" onClick={() => setConfirming(true)}>
              Remove from Pond
            </button>
          ) : (
            <>
              <p>
                <b>Remove {name}?</b> Their Ducks leave and their Tasks go back to open.
              </p>
              {err && (
                <p class="error" role="alert">
                  {err}
                </p>
              )}
              <div class="confirm-row">
                <button class="btn danger" disabled={busy} onClick={() => void remove()}>
                  Remove
                </button>
                <button class="btn outline" onClick={close}>
                  Cancel
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </span>
  );
}
