// Storage for snoozed Gmail threads, one row per thread. The rules for what a
// snooze does are in snooze.ts.
import type { DatabaseLike } from "../now/store.js";
import type { Snooze } from "./snooze.js";

export interface SnoozeStore {
  all(): Snooze[];
  /** Records the threads behind one row as snoozed until `until`. */
  add(threadIds: readonly string[], snooze: Omit<Snooze, "threadId" | "wokeAt">): void;
  /** Marks a thread as back in the inbox. */
  woke(threadId: string, now: Date): void;
  /** Forgets threads, as when a snooze is undone, answered, or over. */
  remove(threadIds: readonly string[]): void;
}

interface Row {
  thread_id: string;
  item_id: string;
  until: string;
  snoozed_at: string;
  woke_at: string | null;
}

export function createSnoozeStore(db: DatabaseLike): SnoozeStore {
  const selectAll = db.prepare(`SELECT * FROM email_snoozes ORDER BY until`);
  const upsert = db.prepare(
    `INSERT INTO email_snoozes (thread_id, item_id, until, snoozed_at, woke_at) VALUES (?, ?, ?, ?, NULL)
     ON CONFLICT(thread_id) DO UPDATE SET item_id = excluded.item_id, until = excluded.until,
       snoozed_at = excluded.snoozed_at, woke_at = NULL`,
  );
  const setWoke = db.prepare(`UPDATE email_snoozes SET woke_at = ? WHERE thread_id = ?`);
  const deleteOne = db.prepare(`DELETE FROM email_snoozes WHERE thread_id = ?`);

  const add = db.transaction((threadIds: readonly string[], snooze: Omit<Snooze, "threadId" | "wokeAt">) => {
    for (const threadId of threadIds) upsert.run(threadId, snooze.itemId, snooze.until, snooze.snoozedAt);
  });
  const remove = db.transaction((threadIds: readonly string[]) => {
    for (const threadId of threadIds) deleteOne.run(threadId);
  });

  return {
    all() {
      return (selectAll.all() as Row[]).map((row) => ({
        threadId: row.thread_id,
        itemId: row.item_id,
        until: row.until,
        snoozedAt: row.snoozed_at,
        wokeAt: row.woke_at,
      }));
    },
    add,
    woke(threadId, now) {
      setWoke.run(now.toISOString(), threadId);
    },
    remove,
  };
}
