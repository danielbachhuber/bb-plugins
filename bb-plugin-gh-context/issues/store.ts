import { createIssueTable, recordFromRow, rowOf } from "../context/issue-record.js";
import { createItemStatements } from "../context/item-state.js";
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
  /**
   * Saves the sweep's issues as the shared records and makes them the Issues
   * page's list, keeping the entries of repositories whose listing failed.
   */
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

export function createStore(db: DatabaseLike, now: () => number = Date.now): Store {
  const issues = createIssueTable(db);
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

  const { selectNotes, selectHolds, upsertNote, deleteNote, selectSeen, insertSeen, upsertSeen } = createItemStatements(db, "issue");
  const selectMoves = db.prepare(`SELECT repo, number, moved_at FROM issue_status_moves`);
  const upsertMove = db.prepare(
    `INSERT INTO issue_status_moves (repo, number, moved_at) VALUES (?, ?, ?)
     ON CONFLICT(repo, number) DO UPDATE SET moved_at = excluded.moved_at`,
  );
  const writeFirstSeen = db.transaction(((rows: readonly IssueRow[], now: number) => {
    for (const row of rows) insertSeen.run(row.repo, row.number, row.commentsCount, now);
  }) as (rows: readonly IssueRow[], now: number) => void);

  const writeAll = db.transaction(((result: SweepResult) => {
    issues.write(
      result.rows.map((row) => recordFromRow(row, { relations: !result.relationsMissing })),
      result.sweptAt,
    );
    issues.replaceList(
      "assigned",
      result.rows.map((row) => ({ repo: row.repo, number: row.number, extra: null })),
      result.failedRepos,
    );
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

    // An issue another writer has since seen closed is left out until the
    // next sweep takes it off the list.
    readRows() {
      return sortRows(
        issues.readList("assigned").flatMap(({ record }) => {
          const row = record.core?.state === "CLOSED" ? null : rowOf(record);
          return row ? [row] : [];
        }),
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
      const listed = issues
        .readList("assigned")
        .find(({ member }) => member.repo.toLowerCase() === repo.toLowerCase() && member.number === number);
      if (!listed) return false;
      const board = listed.record.board ?? { onBoard: true, status: null, board: null };
      if (board.status === status) return false;
      issues.write([{ repo, number, board: { ...board, status } }], now());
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
