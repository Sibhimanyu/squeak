// The Suggested Task card's one projection: the facts every surface draws for a proposed Task (the Mac, and the mirror once
// it reads this). Surfaces decide nothing (ADR 0016): the title, what it carries, the Duck it goes to and which buttons
// are offered are all fixed here.

import type { RoomTask } from "./room-task-types.js";
import { carriedAuthors, type CarriedAuthor } from "./room-task-types.js";

/** The buttons a Suggested card offers, in order. Go always; New Duck only when Go names a Duck. */
export type SuggestionButton = "go" | "newDuck" | "drop";

export interface SuggestionCardView {
  /** Starts at 1; each revision adds one. */
  version: number;
  title: string;
  /** What the Suggestion was made from: how many messages and whose (`kind: "owner"` is the signed-in person). */
  carries: { count: number; from: CarriedAuthor[] };
  /** The Duck it goes to by name, or null: a new Duck. */
  goesTo: string | null;
  buttons: SuggestionButton[];
}

/** The Suggested card of a Task, or null when it is not a standing Suggestion (taken up, dropped, or a sub-Task). */
export function suggestionCardOf(task: RoomTask): SuggestionCardView | null {
  if (!task.proposed || task.state !== "waiting" || task.parentTaskId) return null;
  const goesTo = task.suggestion ? task.suggestion.name?.trim() || task.suggestion.title?.trim() || null : null;
  return {
    version: task.suggestionVersion ?? 1,
    title: task.title,
    carries: task.carries ?? { count: task.discussion.length, from: carriedAuthors(task.discussion) },
    goesTo,
    buttons: task.suggestion ? ["go", "newDuck", "drop"] : ["go", "drop"],
  };
}
