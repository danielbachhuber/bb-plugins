import type { ClassifiedRow, SweepResult } from "./types.js";


export interface SweepMeta {
  sweptAt: number | null;
  failedRepos: string[];
  /** Each failed repository's error, as `gh` reported it. */
  failureReasons: Record<string, string>;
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
  replaceRepoRows(repo: string, rows: ClassifiedRow[]): void;
  replaceAll(result: SweepResult): void;
  readRows(): ClassifiedRow[];
  readMeta(): SweepMeta;
  recordFailure(message: string): void;
  /** Every note, keyed `repo#number`. */
  notes(): Map<string, string>;
  /** Saves a note. Empty or blank text deletes it instead. */
  setNote(repo: string, number: number, body: string, now: number): void;
  /** The comment count each pull request was last seen at, keyed `repo#number`. */
  seenCounts(): Map<string, number>;
  /**
   * Records the current count for every row not seen before, and for every
   * row whose newest comment is the author's own, and leaves the rest alone.
   * Run on every sweep, so a pull request is never "new" merely because this
   * is the first sweep to list it, or because you were the last to comment.
   */
  recordSeen(rows: readonly ClassifiedRow[], now: number): void;
  /** Records the count a pull request has now, when it is opened from the panel. */
  markSeen(repo: string, number: number, comments: number, now: number): void;
  /** Every dismissal of failing checks, keyed `repo#number`. */
  dismissals(): Map<string, string>;
  /** Records a dismissal, or clears it when `fingerprint` is null. */
  setDismissal(repo: string, number: number, fingerprint: string | null, now: number): void;
}

export function createStore(db: DatabaseLike): Store {
  const deleteRepo = db.prepare(`DELETE FROM pull_request_rows WHERE repo = ?`);
  const insertRow = db.prepare(`INSERT INTO pull_request_rows (repo, number, payload) VALUES (?, ?, ?)`);
  const selectRows = db.prepare(`SELECT payload FROM pull_request_rows`);
  const selectMeta = db.prepare(
    `SELECT swept_at, failed_repos, failure_reasons, skipped_repos, truncated, last_error FROM pull_request_meta WHERE id = 1`,
  );
  const upsertMeta = db.prepare(
    `INSERT INTO pull_request_meta (id, swept_at, failed_repos, failure_reasons, skipped_repos, truncated, last_error)
     VALUES (1, ?, ?, ?, ?, ?, NULL)
     ON CONFLICT(id) DO UPDATE SET
       swept_at = excluded.swept_at,
       failed_repos = excluded.failed_repos,
       failure_reasons = excluded.failure_reasons,
       skipped_repos = excluded.skipped_repos,
       truncated = excluded.truncated,
       last_error = NULL`,
  );
  const upsertFailure = db.prepare(
    `INSERT INTO pull_request_meta (id, swept_at, failed_repos, skipped_repos, truncated, last_error)
     VALUES (1, NULL, '[]', '[]', 0, ?)
     ON CONFLICT(id) DO UPDATE SET last_error = excluded.last_error`,
  );

  const selectNotes = db.prepare(`SELECT repo, number, body FROM pull_request_notes`);
  const upsertNote = db.prepare(
    `INSERT INTO pull_request_notes (repo, number, body, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(repo, number) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`,
  );
  const deleteNote = db.prepare(`DELETE FROM pull_request_notes WHERE repo = ? AND number = ?`);
  const selectSeen = db.prepare(`SELECT repo, number, comments FROM pull_request_seen`);
  const insertSeen = db.prepare(
    `INSERT OR IGNORE INTO pull_request_seen (repo, number, comments, seen_at) VALUES (?, ?, ?, ?)`,
  );
  const upsertSeen = db.prepare(
    `INSERT INTO pull_request_seen (repo, number, comments, seen_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(repo, number) DO UPDATE SET comments = excluded.comments, seen_at = excluded.seen_at`,
  );
  const selectDismissals = db.prepare(`SELECT repo, number, fingerprint FROM pull_request_dismissals`);
  const upsertDismissal = db.prepare(
    `INSERT INTO pull_request_dismissals (repo, number, fingerprint, dismissed_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(repo, number) DO UPDATE SET
       fingerprint = excluded.fingerprint,
       dismissed_at = excluded.dismissed_at`,
  );
  const deleteDismissal = db.prepare(`DELETE FROM pull_request_dismissals WHERE repo = ? AND number = ?`);
  const writeSeen = db.transaction(((rows: readonly ClassifiedRow[], now: number) => {
    for (const row of rows) {
      const write = row.newestCommentIsMine ? upsertSeen : insertSeen;
      write.run(row.repo, row.number, row.commentsCount ?? 0, now);
    }
  }) as (rows: readonly ClassifiedRow[], now: number) => void);


  const writeRepo = db.transaction(((repo: string, rows: ClassifiedRow[]) => {
    deleteRepo.run(repo);
    for (const row of rows) insertRow.run(row.repo, row.number, JSON.stringify(row));
  }) as (repo: string, rows: ClassifiedRow[]) => void);

  function readRows(): ClassifiedRow[] {
    return (selectRows.all() as Array<{ payload: string }>).map(
      (entry) => JSON.parse(entry.payload) as ClassifiedRow,
    );
  }

  return {
    replaceRepoRows(repo, rows) {
      writeRepo(repo, rows);
    },

    replaceAll(result) {
      const byRepo = new Map<string, ClassifiedRow[]>();
      for (const repo of result.repos) {
        if (!result.failedRepos.includes(repo)) byRepo.set(repo, []);
      }
      for (const row of result.rows) {
        byRepo.get(row.repo)?.push(row);
      }

      // Drop repositories that no longer appear at all, but keep the ones whose
      // detail call failed so a partial sweep never blanks their rows.
      const keep = new Set([...byRepo.keys(), ...result.failedRepos]);
      for (const repo of new Set(readRows().map((row) => row.repo))) {
        if (!keep.has(repo)) deleteRepo.run(repo);
      }
      for (const [repo, rows] of byRepo) writeRepo(repo, rows);

      upsertMeta.run(
        result.sweptAt,
        JSON.stringify(result.failedRepos),
        JSON.stringify(result.failureReasons ?? {}),
        JSON.stringify(result.skippedRepos ?? []),
        result.truncated ? 1 : 0,
      );
    },

    readRows,

    readMeta() {
      const meta = selectMeta.get() as
        | {
            swept_at: number | null;
            failed_repos: string;
            failure_reasons: string | null;
            skipped_repos: string;
            truncated: number;
            last_error: string | null;
          }
        | undefined;
      if (!meta) {
        return {
          sweptAt: null,
          failedRepos: [],
          failureReasons: {},
          skippedRepos: [],
          truncated: false,
          lastError: null,
        };
      }
      return {
        sweptAt: meta.swept_at,
        failedRepos: JSON.parse(meta.failed_repos) as string[],
        failureReasons: JSON.parse(meta.failure_reasons ?? "{}") as Record<string, string>,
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

    seenCounts() {
      const rows = selectSeen.all() as Array<{ repo: string; number: number; comments: number }>;
      return new Map(rows.map((row) => [`${row.repo}#${row.number}`, row.comments]));
    },

    recordSeen(rows, now) {
      writeSeen(rows, now);
    },

    markSeen(repo, number, comments, now) {
      upsertSeen.run(repo, number, comments, now);
    },

    dismissals() {
      const rows = selectDismissals.all() as Array<{ repo: string; number: number; fingerprint: string }>;
      return new Map(rows.map((row) => [`${row.repo}#${row.number}`, row.fingerprint]));
    },

    setDismissal(repo, number, fingerprint, now) {
      if (fingerprint === null) deleteDismissal.run(repo, number);
      else upsertDismissal.run(repo, number, fingerprint, now);
    },
  };
}
