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
export interface BoardDuck extends DuckRef {
  model?: string;
  intent?: string;
  presence: "active" | "away";
  lastSeen: number;
  goal?: string;
  branch?: string;
  claim: string[];
  changed: string[];
  task?: number;
  state: DuckState;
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
  to?: TaskRef;
  reason?: string;
  pr?: string;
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
  tasks: Task[];
  questions: Question[];
  seq: number;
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
