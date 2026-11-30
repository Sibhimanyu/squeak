# 13. Ask the Owner for access

Owner request 2026-11-30: a Member who cannot start a Duck should be able to ask for it seamlessly.

## Today

Under the default Pond policy (`startDucks: room`, `reachDucks: room`, ADR 0006) a Member sees the refusal sentence
from `me.can` and has no way to ask. `members-approval` exists only as a Pond-wide mode the Owner must switch on.

## Decisions

- Every control refused by a policy-grantable action (`start-duck`, `message-duck`) shows **Ask <Owner>**. Owner-only
  actions (approving edits, shell, pushes; Stop) show no Ask.
- The request carries who, what and an optional message ("Start a Duck to fix the login page"). The Owner chooses
  **Allow once** (does it now; a start starts the Duck with the Member's message), **Always allow** (does it now and
  sets that person's override) or **Decline** (optional one-line reason).
- The Owner sees it in Needs you on their Mac with a notification, and on the web; never in the Room.
- The Member's control reads "Asked Sibhi · waiting" with Withdraw; the answer arrives as a notice and the action
  happens if allowed. After a Decline the same request may be asked again after 24 hours.
- Owner's Mac offline: the relay holds the request; the Member sees "Sibhi will see this when their Mac is back".
- A request is the same ask item as a Duck's question (spec E's Room ask: same item, buttons and settling), private
  to the Owner.

## Design

`decide` returns `{ refused: sentence, askable: true }` for grantable actions; `me.can` carries it. A new
`access-request` command document (Member → Host Mac, sealed, relay-held) and `access-answer` back. The Host Mac turns it
into an ask item addressed to the Owner; Allow once replays the original action through `decide` with a one-time grant;
Always allow writes the override through `set-policy`. One open request per person per action; Withdraw settles it.
Reuses spec 02's `PondStanding` and `Quota`.

## Tests

Grantable refusal is askable, Owner-only is not; Allow once runs the action once and leaves policy unchanged; Always
allow sets the override; Decline blocks re-asking for 24 hours; Withdraw settles the Owner's item; offline Owner gets
the request on reconnect; the item never appears in the Room.

## Follow-up decisions (2026-11-30, from the mock)

- `startDucks: members-approval` is dropped: `startDucks` is `room` (default) or `members`; Ask the Owner covers
  approval for anyone refused. Existing Ponds set to `members-approval` migrate to `room`.
- The notification offers Allow once, Decline and Open; Always allow is only in the app.
- Always allow writes the matching override: `start-duck` → `startDucks: members`, `message-duck` → `reachDucks:
direct`, for that person.
- Always allow leaves a quiet Room line ("Sibhi let Asha start Ducks"); Allow once leaves none.
- Requests and answers carry an idempotency key (spec 21).
