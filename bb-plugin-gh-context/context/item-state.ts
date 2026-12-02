import type { ItemKind } from "./store.js";

/**
 * Your notes on an issue or pull request, and how many of its comments you
 * had seen, kept once per item in `item_notes` and `item_seen` for every page.
 * A pull request on both the Reviews and Pull requests pages shows the same
 * note and the same count of new comments on each.
 */
interface StatementLike {
  run(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

interface DatabaseLike {
  prepare(sql: string): StatementLike;
}

/**
 * The statements a page's store uses, each bound to one kind of item, and
 * taking the same parameters the page's own tables used to take.
 */
export function createItemStatements(db: DatabaseLike, kind: ItemKind) {
  const selectNotes = db.prepare(`SELECT repo, number, body FROM item_notes WHERE kind = ? AND body != ''`);
  const selectHolds = db.prepare(`SELECT repo, number FROM item_notes WHERE kind = ? AND on_hold = 1`);
  const upsertNote = db.prepare(
    `INSERT INTO item_notes (repo, kind, number, body, updated_at, on_hold) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(repo, kind, number) DO UPDATE SET
       body = excluded.body, updated_at = excluded.updated_at, on_hold = excluded.on_hold`,
  );
  const deleteNote = db.prepare(`DELETE FROM item_notes WHERE repo = ? AND kind = ? AND number = ?`);
  const selectSeen = db.prepare(`SELECT repo, number, comments FROM item_seen WHERE kind = ?`);
  const insertSeen = db.prepare(
    `INSERT OR IGNORE INTO item_seen (repo, kind, number, comments, seen_at) VALUES (?, ?, ?, ?, ?)`,
  );
  const upsertSeen = db.prepare(
    `INSERT INTO item_seen (repo, kind, number, comments, seen_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(repo, kind, number) DO UPDATE SET comments = excluded.comments, seen_at = excluded.seen_at`,
  );

  return {
    selectNotes: { all: () => selectNotes.all(kind) },
    /** Issues only: the ones put on hold, with or without a note. */
    selectHolds: { all: () => selectHolds.all(kind) },
    upsertNote: {
      run: (repo: string, number: number, body: string, now: number, onHold: 0 | 1 = 0) =>
        upsertNote.run(repo, kind, number, body, now, onHold),
    },
    deleteNote: { run: (repo: string, number: number) => deleteNote.run(repo, kind, number) },
    selectSeen: { all: () => selectSeen.all(kind) },
    /** Records the count the first time an item is seen, so none of its comments read as new. */
    insertSeen: {
      run: (repo: string, number: number, comments: number, now: number) =>
        insertSeen.run(repo, kind, number, comments, now),
    },
    upsertSeen: {
      run: (repo: string, number: number, comments: number, now: number) =>
        upsertSeen.run(repo, kind, number, comments, now),
    },
  };
}
