import type { ClassifiedRow, SweepResult } from "./types.js";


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
   * The sweep is a single call, so it either returns the whole queue or fails.
   * There is no partial state to preserve: unlike pr-sweep, which keeps the
   * last known rows for a repository whose detail call failed, a failure here
   * leaves the previous rows untouched and records the error.
   */
  replaceAll(result: SweepResult): void;
  readRows(): ClassifiedRow[];
  readMeta(): SweepMeta;
  recordFailure(message: string): void;
  /** Every note, keyed `repo#number`. */
  notes(): Map<string, string>;
  /** Saves a note. Empty or blank text deletes it instead. */
  setNote(repo: string, number: number, body: string, now: number): void;
  /** Each snoozed review request's day and when it was snoozed, keyed `repo#number`. */
  snoozes(): Map<string, { until: string; snoozedAt: number }>;
  /** Snoozes a review request until a day (`YYYY-MM-DD`) as of `now`, or wakes it with null. */
  setSnooze(repo: string, number: number, until: string | null, now: number): void;
  /** The comment count each pull request was last seen at, keyed `repo#number`. */
  seenCounts(): Map<string, number>;
  /**
   * Records the current count for every row not seen before, and leaves the
   * rest alone. Run on every sweep, so a review is never "new" merely because
   * this is the first sweep to list it.
   */
  recordFirstSeen(rows: readonly ClassifiedRow[], now: number): void;
  /** Records the count a pull request has now, when it is opened from the panel. */
  markSeen(repo: string, number: number, comments: number, now: number): void;
}

export function createStore(db: DatabaseLike): Store {
  const deleteAllRows = db.prepare(`DELETE FROM review_rows`);
  const insertRow = db.prepare(`INSERT INTO review_rows (repo, number, payload) VALUES (?, ?, ?)`);
  const selectRows = db.prepare(`SELECT payload FROM review_rows`);
  const selectMeta = db.prepare(
    `SELECT swept_at, skipped_repos, truncated, last_error FROM review_meta WHERE id = 1`,
  );
  const upsertMeta = db.prepare(
    `INSERT INTO review_meta (id, swept_at, skipped_repos, truncated, last_error)
     VALUES (1, ?, ?, ?, NULL)
     ON CONFLICT(id) DO UPDATE SET
       swept_at = excluded.swept_at,
       skipped_repos = excluded.skipped_repos,
       truncated = excluded.truncated,
       last_error = NULL`,
  );
  const upsertFailure = db.prepare(
    `INSERT INTO review_meta (id, swept_at, skipped_repos, truncated, last_error)
     VALUES (1, NULL, '[]', 0, ?)
     ON CONFLICT(id) DO UPDATE SET last_error = excluded.last_error`,
  );
  const selectNotes = db.prepare(`SELECT repo, number, body FROM review_notes`);
  const upsertNote = db.prepare(
    `INSERT INTO review_notes (repo, number, body, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(repo, number) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`,
  );
  const deleteNote = db.prepare(`DELETE FROM review_notes WHERE repo = ? AND number = ?`);
  const selectSnoozes = db.prepare(`SELECT repo, number, until, snoozed_at FROM review_snoozes`);
  const upsertSnooze = db.prepare(
    `INSERT INTO review_snoozes (repo, number, until, snoozed_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(repo, number) DO UPDATE SET until = excluded.until, snoozed_at = excluded.snoozed_at`,
  );
  const deleteSnooze = db.prepare(`DELETE FROM review_snoozes WHERE repo = ? AND number = ?`);
  const selectSeen = db.prepare(`SELECT repo, number, comments FROM review_seen`);
  const insertSeen = db.prepare(
    `INSERT OR IGNORE INTO review_seen (repo, number, comments, seen_at) VALUES (?, ?, ?, ?)`,
  );
  const upsertSeen = db.prepare(
    `INSERT INTO review_seen (repo, number, comments, seen_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(repo, number) DO UPDATE SET comments = excluded.comments, seen_at = excluded.seen_at`,
  );
  const writeFirstSeen = db.transaction(((rows: readonly ClassifiedRow[], now: number) => {
    for (const row of rows) insertSeen.run(row.repo, row.number, row.comments ?? 0, now);
  }) as (rows: readonly ClassifiedRow[], now: number) => void);

  const writeAll = db.transaction(
    ((rows: ClassifiedRow[], sweptAt: number, skippedRepos: string, truncated: number) => {
      deleteAllRows.run();
      for (const row of rows) insertRow.run(row.repo, row.number, JSON.stringify(row));
      upsertMeta.run(sweptAt, skippedRepos, truncated);
    }) as (rows: ClassifiedRow[], sweptAt: number, skippedRepos: string, truncated: number) => void,
  );

  return {
    replaceAll(result) {
      writeAll(
        result.rows,
        result.sweptAt,
        JSON.stringify(result.skippedRepos ?? []),
        result.truncated ? 1 : 0,
      );
    },

    readRows() {
      return (selectRows.all() as Array<{ payload: string }>).map(
        (entry) => JSON.parse(entry.payload) as ClassifiedRow,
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

    notes() {
      const rows = selectNotes.all() as Array<{ repo: string; number: number; body: string }>;
      return new Map(rows.map((row) => [`${row.repo}#${row.number}`, row.body]));
    },

    setNote(repo, number, body, now) {
      const trimmed = body.trim();
      if (trimmed === "") deleteNote.run(repo, number);
      else upsertNote.run(repo, number, trimmed, now);
    },

    snoozes() {
      const rows = selectSnoozes.all() as Array<{ repo: string; number: number; until: string; snoozed_at: number }>;
      return new Map(rows.map((row) => [`${row.repo}#${row.number}`, { until: row.until, snoozedAt: row.snoozed_at }]));
    },

    setSnooze(repo, number, until, now) {
      if (until === null) deleteSnooze.run(repo, number);
      else upsertSnooze.run(repo, number, until, now);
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
  };
}
