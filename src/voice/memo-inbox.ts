// The Mac's half of calling in, under its old name. The work is `CallInSession` (call-in-session.ts), composed of the
// directory, intake, speech, confirm, hold and new-chat parts (call-in-*.ts); this file keeps the names callers import.
import { CallInSession } from "./call-in-session.js";

export { cleanNewChatText } from "./call-in-new-chat.js";
export { spokenModelLabel } from "./call-in-directory.js";
export { LAST_CHAT_FRESH_MS } from "./call-in-session.js";
export type { MemoInboxDependencies, MemoStore, MemoTarget, TraceKind } from "./call-in-types.js";

export class MemoInbox extends CallInSession {}
