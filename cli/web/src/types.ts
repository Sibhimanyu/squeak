// The relay's shapes for a CLI Pond, as documented in cli/docs/api.md. Only what the page reads.

export interface Pond {
  id: string;
  name: string;
  remote: string;
  role: "owner" | "member";
  createdAt: number;
}
export interface Member {
  userId: string;
  name: string;
  email: string;
  role: "owner" | "member";
  color?: CrewColour;
  /** The GitHub login they linked, when they did. */
  github?: string;
  /** "none" until the repository can be opened ("ok"); absent when Squeak doesn't know. */
  repoAccess?: "ok" | "none";
  /** Their computers running `squeak watch` with a clone of this repository. */
  watching?: { name: string }[];
}
export interface Invite {
  email: string;
  expiresAt: number;
}
export interface DuckOwner {
  userId: string;
  name: string;
}
export interface DuckRef {
  id: string;
  name: string;
  harness: string;
  owner: DuckOwner;
}
export type DuckState = "working" | "waiting" | "idle";
/** What a Duck is doing, computed by the relay: the page only draws it. */
export type DuckStatus = "working" | "waiting" | "needs_you" | "paused" | "idle" | "away";
/** A colour the relay gave a Member or a Duck: no two in a Pond share one. Surfaces only draw it. */
export interface CrewColour {
  c: string;
  soft: string;
}
export interface DuckCounts {
  ducks: number;
  working: number;
  waiting: number;
  needs_you: number;
  paused?: number;
  idle?: number;
  away: number;
}
export interface BoardDuck extends DuckRef {
  model?: string;
  intent?: string;
  presence: "active" | "away";
  color?: CrewColour;
  /** Work that exists only on the Duck's computer: uncommitted or not pushed. */
  unpushed?: boolean;
  lastSeen: number;
  goal?: string;
  branch?: string;
  claim: string[];
  changed: string[];
  task?: number;
  state: DuckState;
  status: DuckStatus;
  /** The goal, or the title of the Task it took. */
  doing?: string;
  /** When the goal (or Task) started. */
  since?: number;
  /** Its last Milestone or Room line, kept to one line. */
  update?: { text: string; at: number };
}
export type TaskState = "open" | "taken" | "blocked" | "done";
export interface TaskRef {
  kind?: "duck" | "person";
  id?: string;
  userId?: string;
  name: string;
}
export interface Task {
  n: number;
  title: string;
  detail?: string;
  state: TaskState;
  by?: DuckRef;
  /** The Duck holding this Task is away (computed by the backend). */
  away?: boolean;
  to?: TaskRef;
  reason?: string;
  pr?: string;
  branch?: string;
  parent?: number;
}
export interface Question {
  n: number;
  to: DuckOwner;
  from: DuckRef;
  text: string;
  answered: boolean;
}
export interface PondState {
  pond: Pond;
  members: Member[];
  ducks: BoardDuck[];
  counts: DuckCounts;
  tasks: Task[];
  questions: Question[];
  seq: number;
  /** The relay paused the Ducks after wakes with no progress; any person message resumes them. */
  paused?: boolean;
  /** The Room is mirrored to a Cliq channel (the backend words the state; this only draws it). */
  cliq?: { channel: string; state: "live" | "paused" | "setting_up"; reason?: string };
}
/** One event of the Pond's log. Kind-specific fields are optional; `person` is true when a person said it. */
export interface PondEvent {
  seq: number;
  at: number;
  kind: string;
  duck?: DuckRef;
  /** A person who posted from a browser (no Duck). */
  member?: DuckOwner;
  person: boolean;
  text?: string;
  title?: string;
  task?: number;
  question?: number;
  to?: TaskRef & { userId?: string };
  mentions?: string[];
  reason?: string;
  summary?: string;
  pr?: string;
  branch?: string;
  what?: string;
  paths?: string[];
  auto?: boolean;
  /** A line from Squeak itself (someone removed, access given), not from a Duck or a person. */
  notice?: boolean;
  milestone?: boolean;
  harness?: string;
}
export interface Me {
  userId: string;
  email: string;
  name: string;
}
