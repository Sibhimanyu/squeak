// A Room Task's life now lives in WorkState (work-state/moves.ts): one implementation, which the `act` fact and the turn
// facts also run. This file re-exports it so today's callers (room-task-act, room-tasks, room-task-turns, work-units…)
// keep compiling and behaving unchanged; it goes when the last of them moves to WorkState.
export * from "./work-state/moves.js";
