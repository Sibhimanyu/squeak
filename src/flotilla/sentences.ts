// The fixed sentences the Pond says when the relay or the membership says no (split out of service.ts so the pieces share them).

/** A write that cannot reach the relay always says this one sentence, whichever read it failed on first; reads say `CLOUD_DOWN`. */
export const OFFLINE_WRITE = "The pond can't be reached right now, so it is read-only until the connection returns.";
/** What a read says when the relay did not answer: never `fetch failed` or a status code. */
export const CLOUD_DOWN = "Can't reach Squeak's cloud. Try again in a moment.";
export const ACCESS_ENDED = "You no longer have access to this pond.";
export const WAITING_FOR_KEY = "Waiting for the pond owner's Mac to send you the new pond key.";
export const OWN_THREADS_OFF =
  "Running a Duck on your own Mac in someone else's Pond is a Beta setting that is switched off. Use Runs on the owner's Mac.";
/** Said when the start route is asked for a Duck that runs on the Owner's Mac: the list's answer is "ask", not "start here". */
export const ASK_OWNERS_MAC = "This Duck runs on the Owner’s Mac: ask for it from the Pond.";
