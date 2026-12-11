/** The relay's shapes (cli/docs/api.md), read loosely: a field the relay adds later must not break the CLI. */
export interface Pond {
  id: string;
  name: string;
  remote: string;
  role?: "owner" | "member";
}

export interface DuckRef {
  id: string;
  name: string;
  owner?: { userId?: string; name?: string } | string;
  harness?: string;
}

export interface Duck extends DuckRef {
  model?: string;
  intent?: string;
  presence?: "active" | "away";
  lastSeen?: number | string;
  goal?: string;
  branch?: string;
  claim?: string[];
  changed?: string[];
  task?: number;
  state?: "working" | "waiting" | "idle";
}

export interface TaskRec {
  n: number;
  title: string;
  detail?: string;
  state: "open" | "taken" | "blocked" | "done";
  by?: DuckRef;
  /** The Duck holding this Task is away (computed by the backend). */
  away?: boolean;
  to?: DuckRef | string;
  reason?: string;
  pr?: string;
  branch?: string;
  parent?: number;
}

export interface Question {
  n: number;
  to: string;
  from: DuckRef;
  text: string;
  answered: boolean;
}

export interface PondState {
  pond: Pond;
  members: {
    userId: string;
    name: string;
    email?: string;
    role: string;
    github?: string;
    repoAccess?: string;
    watching?: { name: string }[];
  }[];
  ducks: Duck[];
  tasks: TaskRec[];
  questions: Question[];
  seq: number;
}

export interface EventRec {
  seq: number;
  at: number | string;
  kind: string;
  duck?: DuckRef;
  person?: boolean;
  [field: string]: unknown;
}

export interface InboxItem {
  why: string;
  paused?: boolean;
  event: EventRec;
}

export interface Warning {
  kind: string;
  path?: string;
  duck?: DuckRef;
  claim?: string[] | string;
}

export interface Out {
  data: Record<string, unknown>;
  lines: string[];
  next?: string;
  /** More `Next:` lines after the first, e.g. the one-time setup suggestion. */
  more?: string[];
  /** Exit code; 0 when absent. 2 means "not finished, run the Next command" (sign-in waiting for a person). */
  exitCode?: number;
}
