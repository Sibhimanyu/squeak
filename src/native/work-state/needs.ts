// Needs from the places that ask: a request's payload and a reply's words. The ask extractors stay in room-turns.ts.

import { askOf, askOfRequest, numberedAskOf, type RoomAsk } from "../room-turns.js";
import type { Need } from "./types.js";

function questionNeed(requestId: string, ask: RoomAsk): Need {
  const rec = ask.options.findIndex((o) => o.recommended);
  return {
    kind: "question",
    requestId,
    text: ask.question,
    options: ask.options.map((o) => o.text),
    ...(rec >= 0 ? { recommended: rec } : {}),
  };
}

/** The Need an AskUserQuestion request holds; null when it holds no question. (For the request port's mapper.) */
export function needOfRequest(requestId: string, payload: unknown): Need | null {
  const ask = askOfRequest(requestId, payload);
  return ask ? questionNeed(requestId, ask) : null;
}

/** The Need a reply's words make (a numbered question, or lettered choices); null when it asks nothing. */
export function needOfReply(turnId: string, reply: string | undefined): Need | null {
  const ask = numberedAskOf(reply) ?? askOf(reply);
  return ask ? questionNeed(`reply:${turnId}`, ask) : null;
}
