// What is a Duck doing right now? The one place that decides (ADR 0002 wake, ADR 0005 away). Pure: no store, no clock and
// no network; callers read the facts and pass them in, then draw or act on the verdict. Every threshold lives here.
//
//   presenceOf({ duck, seen, listeners, question, paused, hasTask, now }) -> verdict
//     duck       the Duck's record (helloAt, claim)
//     seen       its seen record ({ at, away? }), or undefined
//     listeners  how many `squeak wait` requests it holds open right now
//     question   it has an unanswered Question for a person
//     paused     the Pond stopped its Ducks until a person speaks
//     hasTask    it holds a Taken Task
//   verdict:
//     status      needs_you > paused > waiting > working > away
//     state       the older per-Duck mark: waiting (open Question) | working (Task and recent) | idle
//     presence    "active" | "away"
//     lastSeen    the newest sign of life (hello or any activity), ms
//     live        a session is probably running (do not start a second one for it)
//     claimsStale it has been gone long enough that its Claims are released
//     goodbye     it has been gone long enough to be removed

/** A Duck with no live `squeak wait` and no activity for this long is away (ADR 0005). `squeak wait` reconnects every 50 s. */
const AWAY_MS = 2 * 60 * 1000;
/** A Duck seen within this long may be mid-turn: a launch must not start a second session for it. */
const LIVE_MS = 5 * 60 * 1000;
/** An away Duck keeps its Claims this long, for a resume; then they are released with a notice in the Room. */
const CLAIM_HOLD_MS = 2 * 60 * 60 * 1000;
const GOODBYE_MS = 24 * 60 * 60 * 1000;

function presenceOf({ duck, seen, listeners = 0, question = false, paused = false, hasTask = false, now }) {
  const said = seen || {};
  const lastSeen = Math.max(duck.helloAt || 0, said.at || 0);
  const age = now - lastSeen;
  const left = Boolean(said.away); // its session ended: away at once, whatever else
  const waiting = !left && listeners > 0; // holds a live `squeak wait`
  const active = !left && (waiting || age < AWAY_MS);
  const status =
    question && active
      ? "needs_you"
      : paused && active
        ? "paused"
        : waiting
          ? "waiting"
          : active
            ? "working" // active without a wait means seen within AWAY_MS: real activity
            : "away";
  return {
    status,
    state: question ? "waiting" : hasTask && active && age < LIVE_MS ? "working" : "idle",
    presence: active ? "active" : "away",
    lastSeen,
    live: !left && (waiting || age < LIVE_MS),
    claimsStale: (duck.claim || []).length > 0 && age >= CLAIM_HOLD_MS,
    goodbye: age >= GOODBYE_MS,
  };
}

module.exports = { presenceOf, AWAY_MS, LIVE_MS, CLAIM_HOLD_MS, GOODBYE_MS };
