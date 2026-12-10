import { useState } from "preact/hooks";
import type { Api } from "../api.js";
import type { PondData } from "./pond.js";
import { CopyLine } from "./copy.js";

/** The pond header's "Invite a teammate": opens an inline panel with the email field, the result and who is still waiting. */
export function InviteButton({
  api,
  data,
  onChanged,
  onEnded,
}: {
  api: Api;
  data: PondData;
  onChanged: () => Promise<void>;
  onEnded: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [sent, setSent] = useState<{ pasteLine: string; mailed: boolean; email: string } | null>(null);
  if (data.pond.role !== "owner") return null;
  const fail = (r: { status: string; message?: string }) => {
    if (r.status === "unauthorized") return onEnded();
    setErr(
      r.status === "refused" ? (r.message ?? "That did not work.") : "Squeak can't be reached right now. Try again.",
    );
  };
  const invite = async (e: Event) => {
    e.preventDefault();
    if (!email.trim() || busy) return;
    setBusy(true);
    setErr("");
    const r = await api.invite(data.pond.id, email.trim());
    setBusy(false);
    if (r.status !== "ok") return fail(r);
    setSent({ pasteLine: r.value.pasteLine, mailed: r.value.mailed, email: email.trim() });
    setEmail("");
    await onChanged();
  };
  const cancel = async (addr: string) => {
    const r = await api.cancelInvite(data.pond.id, addr);
    if (r.status !== "ok") return fail(r);
    await onChanged();
  };
  return (
    <div class="invite-wrap">
      <button class="btn onpond" aria-expanded={open} onClick={() => setOpen(!open)}>
        Invite a teammate
      </button>
      {open && (
        <div class="invite-panel">
          <form class="invite" onSubmit={invite}>
            <input
              type="email"
              value={email}
              onInput={(e) => setEmail((e.currentTarget as HTMLInputElement).value)}
              placeholder="teammate@company.com"
              aria-label="Email to invite"
              autoFocus
            />
            <button class="btn" disabled={busy || !email.trim()}>
              Invite
            </button>
          </form>
          {err && (
            <p class="error" role="alert">
              {err}
            </p>
          )}
          {sent && (
            <div class="sent">
              <p class="muted">
                {sent.mailed
                  ? `Invite emailed to ${sent.email}.`
                  : `The email to ${sent.email} could not be sent. Send them this instead.`}
              </p>
              <CopyLine text={sent.pasteLine} />
            </div>
          )}
          {data.invites && data.invites.length > 0 && (
            <ul class="waiting-list">
              {data.invites.map((i) => (
                <li key={i.email}>
                  <span>{i.email} is waiting to join</span>
                  <button class="link" onClick={() => void cancel(i.email)} aria-label={`Cancel invite for ${i.email}`}>
                    Cancel
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
