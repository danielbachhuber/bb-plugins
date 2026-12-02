import { sortRows, type IssueRow, type SweepResult } from "./types.js";


export interface SweepMeta {
  sweptAt: number | null;
  skippedRepos: string[];
  truncated: boolean;
  lastError: string | null;
}

interface StatementLike {
  run(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
}

export interface DatabaseLike {
  prepare(sql: string): StatementLike;
  exec(sql: string): unknown;
  transaction<T extends (...args: never[]) => unknown>(fn: T): T;
}

export interface Store {
  /** Swaps the whole listing in one transaction. The sweep is all-or-nothing. */
  replaceAll(result: SweepResult): void;
  readRows(): IssueRow[];
  readMeta(): SweepMeta;
  /** Notes why a sweep failed, leaving the last good rows in place. */
  recordFailure(message: string): void;
  /**
   * The last board status this plugin moved an issue to on its own, or null.
   *
   * The point is to move an issue at most once per target. Without it the
   * sweep would drag a card back to "In Review" every five minutes for as long
   * as the pull request stayed open, undoing any move made by hand.
   */
  autoAppliedStatus(repo: string, number: number): string | null;
  recordAutoStatus(repo: string, number: number, status: string, appliedAt: number): void;
  /**
   * Patches one row's board status in place, without a sweep.
   *
   * The board stays the source of truth; this only stops the panel from
   * contradicting a move it just made. A card dragged to "In Progress" that
   * still reads "Ready" until the next five-minute sweep looks like the click
   * failed, and invites a second one.
   *
   * Returns false when the row is not in the listing, which is how the caller
   * learns the patch went nowhere.
   */
  setRowStatus(repo: string, number: number, status: string): boolean;
  /** Every note with text, keyed `repo#number`. */
  notes(): Map<string, string>;
  /** The issues put on hold from the note editor, keyed `repo#number`. */
  holds(): Set<string>;
  /**
   * Saves a note and its On hold box. Empty or blank text with the box clear
   * deletes it instead.
   */
  setNote(repo: string, number: number, body: string, now: number, onHold?: boolean): void;
  /** The comment count each issue was last seen at, keyed `repo#number`. */
  seenCounts(): Map<string, number>;
  /**
   * Records the current count for every row not seen before, and leaves the
   * rest alone. Run on every sweep, so an issue is never "new" merely because
   * this is the first sweep to list it.
   */
  recordFirstSeen(rows: readonly IssueRow[], now: number): void;
  /** Records the count an issue has now, when it is opened from the panel. */
  markSeen(repo: string, number: number, comments: number, now: number): void;
  /** Records that this plugin just moved the issue's board status. */
  recordMove(repo: string, number: number, movedAt: number): void;
  /** When each issue was last moved from here, keyed `repo#number`. */
  moves(): Map<string, number>;
}

export function createStore(db: DatabaseLike): Store {
  const deleteRows = db.prepare(`DELETE FROM issue_rows`);
  const insertRow = db.prepare(`INSERT INTO issue_rows (repo, number, payload) VALUES (?, ?, ?)`);
  const selectRows = db.prepare(`SELECT payload FROM issue_rows`);
  const selectRow = db.prepare(`SELECT payload FROM issue_rows WHERE repo = ? AND number = ?`);
  const updateRow = db.prepare(`UPDATE issue_rows SET payload = ? WHERE repo = ? AND number = ?`);
  const selectMeta = db.prepare(`SELECT swept_at, skipped_repos, truncated, last_error FROM issue_meta WHERE id = 1`);
  const upsertMeta = db.prepare(
    `INSERT INTO issue_meta (id, swept_at, skipped_repos, truncated, last_error)
     VALUES (1, ?, ?, ?, NULL)
     ON CONFLICT(id) DO UPDATE SET
       swept_at = excluded.swept_at,
       skipped_repos = excluded.skipped_repos,
       truncated = excluded.truncated,
       last_error = NULL`,
  );
  const selectAuto = db.prepare(`SELECT status FROM issue_board_auto WHERE repo = ? AND number = ?`);
  const upsertAuto = db.prepare(
    `INSERT INTO issue_board_auto (repo, number, status, applied_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(repo, number) DO UPDATE SET
       status = excluded.status,
       applied_at = excluded.applied_at`,
  );
  const upsertFailure = db.prepare(
    `INSERT INTO issue_meta (id, swept_at, skipped_repos, truncated, last_error)
     VALUES (1, NULL, '[]', 0, ?)
     ON CONFLICT(id) DO UPDATE SET last_error = excluded.last_error`,
  );

  const selectNotes = db.prepare(`SELECT repo, number, body FROM issue_notes WHERE body != ''`);
  const selectHolds = db.prepare(`SELECT repo, number FROM issue_notes WHERE on_hold = 1`);
  const upsertNote = db.prepare(
    `INSERT INTO issue_notes (repo, number, body, updated_at, on_hold) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(repo, number) DO UPDATE SET
       body = excluded.body, updated_at = excluded.updated_at, on_hold = excluded.on_hold`,
  );
  const deleteNote = db.prepare(`DELETE FROM issue_notes WHERE repo = ? AND number = ?`);
  const selectSeen = db.prepare(`SELECT repo, number, comments FROM issue_seen`);
  const insertSeen = db.prepare(
    `INSERT OR IGNORE INTO issue_seen (repo, number, comments, seen_at) VALUES (?, ?, ?, ?)`,
  );
  const upsertSeen = db.prepare(
    `INSERT INTO issue_seen (repo, number, comments, seen_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(repo, number) DO UPDATE SET comments = excluded.comments, seen_at = excluded.seen_at`,
  );
  const selectMoves = db.prepare(`SELECT repo, number, moved_at FROM issue_status_moves`);
  const upsertMove = db.prepare(
    `INSERT INTO issue_status_moves (repo, number, moved_at) VALUES (?, ?, ?)
     ON CONFLICT(repo, number) DO UPDATE SET moved_at = excluded.moved_at`,
  );
  const writeFirstSeen = db.transaction(((rows: readonly IssueRow[], now: number) => {
    for (const row of rows) insertSeen.run(row.repo, row.number, row.commentsCount, now);
  }) as (rows: readonly IssueRow[], now: number) => void);

  const writeAll = db.transaction(((result: SweepResult) => {
    deleteRows.run();
    for (const row of result.rows) insertRow.run(row.repo, row.number, JSON.stringify(row));
    upsertMeta.run(
      result.sweptAt,
      JSON.stringify(result.skippedRepos ?? []),
      result.truncated ? 1 : 0,
    );
  }) as (result: SweepResult) => void);

  return {
    replaceAll(result) {
      writeAll(result);
    },

    // Sorting on read rather than trusting insertion order: SQLite makes no
    // ordering promise without an ORDER BY, and the payload is opaque to it.
    readRows() {
      return sortRows(
        (selectRows.all() as Array<{ payload: string }>).map(
          (entry) => JSON.parse(entry.payload) as IssueRow,
        ),
      );
    },

    readMeta() {
      const meta = selectMeta.get() as
        | {
            swept_at: number | null;
            skipped_repos: string;
            truncated: number;
            last_error: string | null;
          }
        | undefined;
      if (!meta) return { sweptAt: null, skippedRepos: [], truncated: false, lastError: null };
      return {
        sweptAt: meta.swept_at,
        skippedRepos: JSON.parse(meta.skipped_repos ?? "[]") as string[],
        truncated: meta.truncated === 1,
        lastError: meta.last_error,
      };
    },

    recordFailure(message) {
      upsertFailure.run(message);
    },

    autoAppliedStatus(repo, number) {
      const row = selectAuto.get(repo, number) as { status: string } | undefined;
      return row?.status ?? null;
    },

    setRowStatus(repo, number, status) {
      const stored = selectRow.get(repo, number) as { payload: string } | undefined;
      if (!stored) return false;
      const row = JSON.parse(stored.payload) as IssueRow;
      if (row.boardStatus === status) return false;
      updateRow.run(JSON.stringify({ ...row, boardStatus: status }), repo, number);
      return true;
    },

    recordAutoStatus(repo, number, status, appliedAt) {
      upsertAuto.run(repo, number, status, appliedAt);
    },

    notes() {
      const rows = selectNotes.all() as Array<{ repo: string; number: number; body: string }>;
      return new Map(rows.map((row) => [`${row.repo}#${row.number}`, row.body]));
    },

    holds() {
      const rows = selectHolds.all() as Array<{ repo: string; number: number }>;
      return new Set(rows.map((row) => `${row.repo}#${row.number}`));
    },

    setNote(repo, number, body, now, onHold = false) {
      const trimmed = body.trim();
      if (trimmed === "" && !onHold) deleteNote.run(repo, number);
      else upsertNote.run(repo, number, trimmed, now, onHold ? 1 : 0);
    },

    seenCounts() {
      const rows = selectSeen.all() as Array<{ repo: string; number: number; comments: number }>;
      return new Map(rows.map((row) => [`${row.repo}#${row.number}`, row.comments]));
    },

    recordFirstSeen(rows, now) {
      writeFirstSeen(rows, now);
    },

    markSeen(repo, number, comments, now) {
      upsertSeen.run(repo, number, comments, now);
    },

    recordMove(repo, number, movedAt) {
      upsertMove.run(repo, number, movedAt);
    },

    moves() {
      const rows = selectMoves.all() as Array<{ repo: string; number: number; moved_at: number }>;
      return new Map(rows.map((row) => [`${row.repo}#${row.number}`, row.moved_at]));
    },
  };
}
