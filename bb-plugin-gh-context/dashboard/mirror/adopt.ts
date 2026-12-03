import { createPullRequestTable, type DatabaseLike, type PullRequestCore } from "../../context/pull-request-record.js";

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
