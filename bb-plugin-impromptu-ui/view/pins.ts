// Files pinned above a thread's composer.
//
// A thread working on the same files turn after turn, such as a draft email
// and its screenshot, or a before-and-after page it keeps rebuilding, pins
// them with `bb impromptu-ui pin`. Each shows as a chip at the top of the
// composer card and opens in bb's file preview. A pin stays until the agent
// unpins it or the user presses its ×. A file the user unpinned is remembered,
// so an agent pinning on its own does not put it back; `--again` does, for when
// the user asks.
import { homedir } from "node:os";
import { isAbsolute, normalize, resolve } from "node:path";
import type { Database } from "better-sqlite3";

export { pinKind, pinName } from "./pin-names.js";

/** At most this many pins per thread; past it, the oldest go. */
export const MAX_PINS = 12;

export const PIN_MIGRATIONS = [
  `CREATE TABLE pins (
     thread_id   TEXT NOT NULL,
     path        TEXT NOT NULL,
     host_id     TEXT,
     pinned_at   TEXT NOT NULL,
     removed_at  TEXT,
     removed_by  TEXT,
     PRIMARY KEY (thread_id, path)
   )`,
];

export interface Pin {
  path: string;
  /** The bb host the file is on, which bb's file preview needs. Null when the thread had none. */
  hostId: string | null;
  pinnedAt: string;
}

interface PinRow {
  thread_id: string;
  path: string;
  host_id: string | null;
  pinned_at: string;
  removed_at: string | null;
  removed_by: string | null;
}

export type PinResult = "pinned" | "already" | "unpinned-by-user";

export interface PinStore {
  /** A thread's pins, oldest first, without the removed ones. */
  list(threadId: string): Pin[];
  add(threadId: string, path: string, hostId: string | null, at: string, again: boolean): PinResult;
  /** False when the file was not pinned. */
  remove(threadId: string, path: string, by: "user" | "agent", at: string): boolean;
  /** Every thread that has a pin row, removed or not. */
  threads(): string[];
  forget(threadIds: string[]): void;
}

export function createPinStore(db: Database): PinStore {
  const live = (threadId: string) =>
    db.prepare("SELECT * FROM pins WHERE thread_id = ? AND removed_at IS NULL ORDER BY pinned_at, path").all(threadId) as PinRow[];
  return {
    list(threadId) {
      return live(threadId).map((row) => ({ path: row.path, hostId: row.host_id, pinnedAt: row.pinned_at }));
    },
    add(threadId, path, hostId, at, again) {
      const row = db.prepare("SELECT * FROM pins WHERE thread_id = ? AND path = ?").get(threadId, path) as PinRow | undefined;
      if (row !== undefined && row.removed_at === null) return "already";
      if (row?.removed_by === "user" && !again) return "unpinned-by-user";
      db.transaction(() => {
        db.prepare(
          `INSERT INTO pins (thread_id, path, host_id, pinned_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (thread_id, path) DO UPDATE SET host_id = excluded.host_id, pinned_at = excluded.pinned_at, removed_at = NULL, removed_by = NULL`,
        ).run(threadId, path, hostId, at);
        // The oldest go once a thread holds more than the cap.
        for (const old of live(threadId).slice(0, -MAX_PINS)) {
          db.prepare("UPDATE pins SET removed_at = ?, removed_by = 'agent' WHERE thread_id = ? AND path = ?").run(at, threadId, old.path);
        }
      })();
      return "pinned";
    },
    remove(threadId, path, by, at) {
      const result = db
        .prepare("UPDATE pins SET removed_at = ?, removed_by = ? WHERE thread_id = ? AND path = ? AND removed_at IS NULL")
        .run(at, by, threadId, path) as { changes: number };
      return result.changes > 0;
    },
    threads() {
      return (db.prepare("SELECT DISTINCT thread_id FROM pins").all() as Array<{ thread_id: string }>).map((row) => row.thread_id);
    },
    forget(threadIds) {
      const statement = db.prepare("DELETE FROM pins WHERE thread_id = ?");
      db.transaction(() => {
        for (const id of threadIds) statement.run(id);
      })();
    },
  };
}

/** The absolute path a `pin` argument names: `~` is the home directory, and a relative path is from where the command ran. */
export function pinPath(arg: string, cwd: string | undefined, home = homedir()): string {
  const expanded = arg === "~" ? home : arg.startsWith("~/") ? `${home}/${arg.slice(2)}` : arg;
  if (isAbsolute(expanded)) return normalize(expanded);
  return cwd === undefined ? normalize(expanded) : resolve(cwd, expanded);
}
