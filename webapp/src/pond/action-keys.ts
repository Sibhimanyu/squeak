// The idempotency key of a Room action (21.7c). An action (make a Task, answer or withdraw an ask, start a Duck) is one signed
// document; when the write ends uncertain (network error, timeout, a refusal the relay does not tell apart) the person taps
// again and that tap must be the same action, not a second one. So an identical action keeps its pending key (and the document
// id and time it was first written under, so the inbox order does not move) until a write lands. A different action gets its
// own key. The Mac applies a key once, so a repeat after a Mac wakes is a no-op. Pure: the caller supplies the generators.

/** What one action is written under; reused as is on a retry. */
export interface PendingAction {
  /** The document's idempotency key (`IDEMPOTENCY_KEY` in src/shared/pond-wire.ts). */
  key: string;
  /** The `rposts` document id (time ordered, so the inbox drains oldest first). */
  docId: string;
  /** When the action was first written. */
  at: number;
}

export interface ActionKeys {
  /** The pending entry for this identical action, or a fresh one. */
  begin(action: string): PendingAction;
  /** The write landed: the action is done, a new tap is a new action. */
  settle(action: string): void;
  clear(): void;
}

/** Few and short-lived: the oldest pending action goes first. */
export const MAX_PENDING_ACTIONS = 50;

export function createActionKeys(make: () => PendingAction): ActionKeys {
  const pending = new Map<string, PendingAction>();
  return {
    begin(action) {
      const have = pending.get(action);
      if (have) return have;
      const fresh = make();
      pending.set(action, fresh);
      if (pending.size > MAX_PENDING_ACTIONS) pending.delete(pending.keys().next().value as string);
      return fresh;
    },
    settle: (action) => void pending.delete(action),
    clear: () => pending.clear(),
  };
}
