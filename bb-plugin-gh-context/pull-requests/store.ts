import { createItemStatements } from "../context/item-state.js";
import { createPullRequestTable, ghJsonOf } from "../context/pull-request-record.js";
import { classifyOne } from "./classify.js";
import { FLAG_SEVERITY, type AuthoredExtra, type ClassifiedRow, type SweepResult } from "./types.js";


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
  /** Saves the sweep's pull requests to the shared table, and its list of them. */
  replaceAll(result: SweepResult): void;
  /**
   * Each pull request on the list, classified from its shared record as it
   * stands now, so a newer answer from the banner or the Reviews sweep shows
   * here without waiting for this page's next sweep.
   */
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
  const table = createPullRequestTable(db);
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

  const { selectNotes, upsertNote, deleteNote, selectSeen, insertSeen, upsertSeen } = createItemStatements(db, "pull");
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


  function writeSweep(result: SweepResult): void {
    table.write(result.records ?? [], result.sweptAt);
    table.replaceList("authored", result.extras ?? [], result.failedRepos);
  }

  function readRows(): ClassifiedRow[] {
    const rank = (row: ClassifiedRow) =>
      row.flags.length === 0 ? FLAG_SEVERITY.length : FLAG_SEVERITY.indexOf(row.flags[0]!);
    return table
      .readList<AuthoredExtra>("authored")
      .flatMap(({ member, record }) => {
        const pr = ghJsonOf(record);
        if (!pr) return [];
        const { extra } = member;
        const row = classifyOne(pr, member.repo, extra.repoHasChecks, { reviewerOptional: extra.reviewerOptional });
        row.unresolvedThreads = extra.unresolvedThreads;
        row.outdatedThreads = extra.outdatedThreads;
        row.repliedThreads = extra.repliedThreads;
        row.unansweredBy = extra.unansweredBy;
        if (extra.inlineComments !== undefined) row.inlineComments = extra.inlineComments;
        if (extra.unansweredComments !== undefined) row.unansweredComments = extra.unansweredComments;
        row.stack = record.stack ?? null;
        // A field GitHub left out stays out, rather than reaching the RPC as undefined.
        for (const key of Object.keys(row) as Array<keyof ClassifiedRow>) if (row[key] === undefined) delete row[key];
        return [row];
      })
      .sort((a, b) => a.repo.localeCompare(b.repo) || rank(a) - rank(b) || a.number - b.number);
  }

  return {
    replaceAll(result) {
      writeSweep(result);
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
