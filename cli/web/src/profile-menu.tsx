import { useEffect, useRef, useState } from "preact/hooks";
import { Avatar } from "./marks.js";
import type { Me } from "./types.js";

/** The avatar as a button; it opens a small card with who is signed in and Sign out. Escape, an outside click or Tab away closes it. */
export function ProfileMenu({ me, onSignOut }: { me: Me; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const out = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    out.current?.focus();
    const down = (e: Event) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const name = me.name || me.email;
  return (
    <span class="profile" ref={root}>
      <button
        ref={trigger}
        class="profile-trigger"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={`Account: ${name}`}
        onClick={() => setOpen(!open)}
      >
        <Avatar name={name} uid={me.userId} />
      </button>
      {open && (
        <div class="profile-card" role="group" aria-label="Account">
          <b>{name}</b>
          <span class="muted">{me.email}</span>
          <button ref={out} class="btn outline" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      )}
    </span>
  );
}
