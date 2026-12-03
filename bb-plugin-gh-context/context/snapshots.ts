import type { StackPosition } from "@danielb/gh-shared/gh";
import type { GhPullRequest, GhStack } from "./gh.js";
import type { IssueRef } from "./rules.js";

/**
 * The banner's view of each pull request the Pull requests and Reviews sweeps
 * fetched, so a thread on one of those pull requests draws its banner without
 * asking `gh` again. Each sweep already reads everything the banner shows.
 *
 * A snapshot older than `maxAgeMs` is not used, and the banner asks `gh` as
 * before. Rows are deleted a day after the sweep that last wrote them.
 */
interface StatementLike {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
}

interface DatabaseLike {
  prepare(sql: string): StatementLike;
}

export interface Snapshot {
  repo: string;
  number: number;
  pullRequest: GhPullRequest;
  /** The stack it is in, null for none; undefined when the sweep's stack lookup failed. */
  stack?: GhStack | null;
}

export interface Snapshots {
  save(snapshots: readonly Snapshot[], now: number): void;
  pullRequest(ref: IssueRef, now: number): GhPullRequest | null;
  /** Null when there is no fresh answer; `{ stack: null }` when the answer is "in no stack". */
  stack(ref: IssueRef, now: number): { stack: GhStack | null } | null;
}

/**
 * The sweeps' 5-minute default plus the time a sweep takes, so a snapshot is
 * about as fresh as the banner's own 5-minute cache of a `gh` answer.
 */
export const SNAPSHOT_MAX_AGE_MS = 6 * 60_000;
const KEEP_MS = 24 * 60 * 60_000;

/** The banner's stack, from the shape the sweeps' stack lookup returns. */
export function toGhStack(stack: StackPosition | null): GhStack | null {
  if (!stack) return null;
  return {
    number: stack.number,
    position: stack.position,
    size: stack.size,
    entries: stack.entries.map(({ number, title, url, state }) => ({ number, title, url, state })),
  };
}

export function createSnapshots(db: DatabaseLike, maxAgeMs = SNAPSHOT_MAX_AGE_MS): Snapshots {
  const upsert = db.prepare(
    `INSERT INTO pull_request_snapshots (repo, number, fetched_at, pull_request, stack, stack_known)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (repo, number) DO UPDATE SET
       fetched_at = excluded.fetched_at,
       pull_request = excluded.pull_request,
       stack = excluded.stack,
       stack_known = excluded.stack_known`,
  );
  const prune = db.prepare(`DELETE FROM pull_request_snapshots WHERE fetched_at < ?`);
  const select = db.prepare(
    `SELECT fetched_at, pull_request, stack, stack_known FROM pull_request_snapshots WHERE repo = ? AND number = ?`,
  );

  function fresh(ref: IssueRef, now: number) {
    const row = select.get(ref.repo.toLowerCase(), ref.number) as
      | { fetched_at: number; pull_request: string; stack: string | null; stack_known: number }
      | undefined;
    if (!row || now - row.fetched_at > maxAgeMs) return null;
    return row;
  }

  return {
    save(snapshots, now) {
      for (const snapshot of snapshots) {
        const known = snapshot.stack !== undefined;
        upsert.run(
          snapshot.repo.toLowerCase(),
          snapshot.number,
          now,
          JSON.stringify(snapshot.pullRequest),
          known && snapshot.stack ? JSON.stringify(snapshot.stack) : null,
          known ? 1 : 0,
        );
      }
      prune.run(now - KEEP_MS);
    },
    pullRequest(ref, now) {
      const row = fresh(ref, now);
      return row ? (JSON.parse(row.pull_request) as GhPullRequest) : null;
    },
    stack(ref, now) {
      const row = fresh(ref, now);
      if (!row || row.stack_known !== 1) return null;
      return { stack: row.stack ? (JSON.parse(row.stack) as GhStack) : null };
    },
  };
}
