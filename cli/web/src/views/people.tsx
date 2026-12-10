import { useState } from "preact/hooks";
import type { Api } from "../api.js";
import { Avatar } from "../marks.js";
import type { PondData } from "./pond.js";
import { CopyLine } from "./copy.js";

export function People({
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
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [sent, setSent] = useState<{ pasteLine: string; mailed: boolean; email: string } | null>(null);
  const owner = data.pond.role === "owner";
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
    <div class="people">
      <ul class="members">
        {data.members.map((m) => (
          <li key={m.userId}>
            <Avatar name={m.name} />
            <span>{m.name}</span>
            <span class="muted">{m.role === "owner" ? "Owner" : "Member"}</span>
          </li>
        ))}
      </ul>
      {owner && (
        <>
          <h3>Invite</h3>
          <form class="invite" onSubmit={invite}>
            <input
              type="email"
              value={email}
              onInput={(e) => setEmail((e.currentTarget as HTMLInputElement).value)}
              placeholder="teammate@company.com"
              aria-label="Email to invite"
            />
            <button class="primary" disabled={busy || !email.trim()}>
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
            <>
              <h3>Waiting to join</h3>
              <ul class="members">
                {data.invites.map((i) => (
                  <li key={i.email}>
                    <span>{i.email}</span>
                    <button
                      class="link"
                      onClick={() => void cancel(i.email)}
                      aria-label={`Cancel invite for ${i.email}`}
                    >
                      Cancel
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}
