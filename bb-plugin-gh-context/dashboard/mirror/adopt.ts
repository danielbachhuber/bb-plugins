import { createPullRequestTable, type DatabaseLike, type PullRequestCore } from "../../context/pull-request-record.js";
import { createIssueTable, recordFromRow, type IssueCore } from "../../context/issue-record.js";
import type { IssueRow } from "../../issues/types.js";

interface AdoptDatabase extends DatabaseLike {
  exec(sql: string): unknown;
}

/**
 * Moves the pull requests in the Dashboard's own mirror table into the shared
 * records and onto the Dashboard's list, then drops that table. Each is merged
 * as any other write is, so a record a sweep wrote keeps its own fields and the
 * newer of the two answers wins. Runs at startup, after Contributor
 * Dashboard's database is copied in; does nothing once the table is gone.
 *
 * Returns how many pull requests it moved.
 */
export function adoptDashboardPullRequests(db: AdoptDatabase): number {
  const exists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dashboard_pull_requests'`).get();
  if (exists === undefined) return 0;
  const rows = db.prepare(`SELECT repository, number, data FROM dashboard_pull_requests`).all() as Array<{
    repository: string;
    number: number;
    data: string;
  }>;
  const table = createPullRequestTable(db);
  const move = db.transaction((() => {
    // When the mirror fetched each is not known, so any answer fetched since
    // with the same update time replaces it.
    table.write(
      rows.map((row) => ({ repo: row.repository, number: row.number, core: JSON.parse(row.data) as PullRequestCore })),
      0,
    );
    table.addToList(
      "dashboard",
      rows.map((row) => ({ repo: row.repository, number: row.number, extra: null })),
    );
    db.exec(`DROP TABLE dashboard_pull_requests`);
  }) as () => void);
  move();
  return rows.length;
}

/**
 * Moves the issues in the Issues page's old table and the Dashboard's mirror
 * table into the shared issue records, onto each one's list, then drops both
 * tables. Merged as any other write, like adoptDashboardPullRequests. Does
 * nothing once the tables are gone.
 *
 * Returns how many issues it moved from each.
 */
export function adoptIssues(db: AdoptDatabase): { issuesPage: number; dashboard: number } {
  const has = (name: string) =>
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !== undefined;
  const table = createIssueTable(db);
  const moved = { issuesPage: 0, dashboard: 0 };
  const move = db.transaction((() => {
    if (has("issue_rows")) {
      const rows = (db.prepare(`SELECT payload FROM issue_rows`).all() as Array<{ payload: string }>).map(
        (row) => JSON.parse(row.payload) as IssueRow,
      );
      // A row saved before sub-issues were stamped has no parent yet, which
      // reads as none, as it did on the page.
      table.write(
        rows.map((row) => recordFromRow(row)),
        0,
      );
      table.addToList(
        "assigned",
        rows.map((row) => ({ repo: row.repo, number: row.number, extra: null })),
      );
      db.exec(`DROP TABLE issue_rows`);
      moved.issuesPage = rows.length;
    }
    if (has("dashboard_issues")) {
      const rows = db.prepare(`SELECT repository, number, data FROM dashboard_issues`).all() as Array<{
        repository: string;
        number: number;
        data: string;
      }>;
      table.write(
        rows.map((row) => ({ repo: row.repository, number: row.number, core: JSON.parse(row.data) as IssueCore })),
        0,
      );
      table.addToList(
        "dashboard",
        rows.map((row) => ({ repo: row.repository, number: row.number, extra: null })),
      );
      db.exec(`DROP TABLE dashboard_issues`);
      moved.dashboard = rows.length;
    }
  }) as () => void);
  move();
  return moved;
}
