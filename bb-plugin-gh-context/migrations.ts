/**
 * Every table in gh-context's one database, for the banner and for each sweep
 * it hosts. bb keeps one migration list per database, so this is the only one.
 *
 * APPEND-ONLY. Statement index is the migration id. Never edit or reorder a
 * shipped statement; only push new ones, at the end, whichever part of the
 * plugin they belong to.
 */
export const MIGRATIONS = [
  // --- Thread links (the banner, and every sweep's record of its threads) ---
  // One row per reason a thread is linked to an item. `source` is part of the
  // key, so a thread a sweep started whose prompt also names the issue is
  // recorded twice, and "threads I started" never depends on how a prompt
  // happened to read.
  `CREATE TABLE IF NOT EXISTS thread_links (
     thread_id TEXT NOT NULL,
     repo TEXT NOT NULL,
     kind TEXT NOT NULL,
     number INTEGER NOT NULL,
     source TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (thread_id, repo, kind, number, source)
   )`,
  `CREATE INDEX IF NOT EXISTS thread_links_item ON thread_links (repo, kind, number)`,
  // A first prompt never changes, so it is read once per thread, ever.
  `CREATE TABLE IF NOT EXISTS prompt_scan (
     thread_id TEXT PRIMARY KEY,
     scanned_at INTEGER NOT NULL
   )`,
  // The pull request a prompt names became a link after the first threads had
  // been scanned for issues only. Scanning again is safe: links are inserted
  // or ignored.
  `DELETE FROM prompt_scan`,

  // --- Reviews ---
  // The last sweep's review requests, replaced whole on each sweep.
  `CREATE TABLE IF NOT EXISTS review_rows (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     payload TEXT NOT NULL,
     PRIMARY KEY (repo, number)
   )`,
  // When the reviews last swept, what the project filter dropped, and why the
  // last sweep failed, so the page can explain an empty list.
  `CREATE TABLE IF NOT EXISTS review_meta (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     swept_at INTEGER,
     skipped_repos TEXT NOT NULL DEFAULT '[]',
     truncated INTEGER NOT NULL DEFAULT 0,
     last_error TEXT
   )`,
  // The local next-step note on a review. Never sent to GitHub.
  `CREATE TABLE IF NOT EXISTS review_notes (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     body TEXT NOT NULL,
     updated_at INTEGER NOT NULL,
     PRIMARY KEY (repo, number)
   )`,
  // The comment count when a pull request was last opened from the page, so
  // its row can say how many are new since.
  `CREATE TABLE IF NOT EXISTS review_seen (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     comments INTEGER NOT NULL,
     seen_at INTEGER NOT NULL,
     PRIMARY KEY (repo, number)
   )`,
  // Review requests snoozed from the page: until which day (YYYY-MM-DD), and
  // when. The request comes back on that day, or sooner when it is made again.
  `CREATE TABLE IF NOT EXISTS review_snoozes (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     until TEXT NOT NULL,
     snoozed_at INTEGER NOT NULL,
     PRIMARY KEY (repo, number)
   )`,
  // Which retired sweep plugins' databases have been copied in, so each is
  // copied once.
  `CREATE TABLE IF NOT EXISTS legacy_imports (
     plugin_id TEXT PRIMARY KEY,
     imported_at INTEGER NOT NULL,
     copied INTEGER NOT NULL
   )`,
  // --- Pull requests ---
  // The last sweep's open pull requests you authored, one repository's rows
  // replaced at a time.
  `CREATE TABLE IF NOT EXISTS pull_request_rows (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     payload TEXT NOT NULL,
     PRIMARY KEY (repo, number)
   )`,
  // When the pull requests last swept, which repositories failed and why,
  // and what the project filter dropped, so the page can explain itself.
  `CREATE TABLE IF NOT EXISTS pull_request_meta (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     swept_at INTEGER,
     failed_repos TEXT NOT NULL DEFAULT '[]',
     failure_reasons TEXT NOT NULL DEFAULT '{}',
     skipped_repos TEXT NOT NULL DEFAULT '[]',
     truncated INTEGER NOT NULL DEFAULT 0,
     last_error TEXT
   )`,
  // The local next-step note on a pull request. Never sent to GitHub.
  `CREATE TABLE IF NOT EXISTS pull_request_notes (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     body TEXT NOT NULL,
     updated_at INTEGER NOT NULL,
     PRIMARY KEY (repo, number)
   )`,
  // The comment count when a pull request was last opened from the page.
  `CREATE TABLE IF NOT EXISTS pull_request_seen (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     comments INTEGER NOT NULL,
     seen_at INTEGER NOT NULL,
     PRIMARY KEY (repo, number)
   )`,
  // Failing checks you dismissed, as the head commit and the failing check
  // names, so a new push or a different failure no longer matches.
  `CREATE TABLE IF NOT EXISTS pull_request_dismissals (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     fingerprint TEXT NOT NULL,
     dismissed_at INTEGER NOT NULL,
     PRIMARY KEY (repo, number)
   )`,
  // --- Issues ---
  // The last sweep's open issues assigned to you, replaced whole each sweep.
  `CREATE TABLE IF NOT EXISTS issue_rows (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     payload TEXT NOT NULL,
     PRIMARY KEY (repo, number)
   )`,
  `CREATE TABLE IF NOT EXISTS issue_meta (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     swept_at INTEGER,
     skipped_repos TEXT NOT NULL DEFAULT '[]',
     truncated INTEGER NOT NULL DEFAULT 0,
     last_error TEXT
   )`,
  // The board status this plugin last set on an issue, so it never sets the
  // same one twice and never undoes a move made by hand.
  `CREATE TABLE IF NOT EXISTS issue_board_auto (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     status TEXT NOT NULL,
     applied_at INTEGER NOT NULL,
     PRIMARY KEY (repo, number)
   )`,
  // The local note on an issue, and whether it is on hold. Never sent to GitHub.
  `CREATE TABLE IF NOT EXISTS issue_notes (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     body TEXT NOT NULL,
     updated_at INTEGER NOT NULL,
     on_hold INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (repo, number)
   )`,
  // The comment count when an issue was last opened from the page.
  `CREATE TABLE IF NOT EXISTS issue_seen (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     comments INTEGER NOT NULL,
     seen_at INTEGER NOT NULL,
     PRIMARY KEY (repo, number)
   )`,
  // When an issue's board status last changed, by anyone, for its age.
  `CREATE TABLE IF NOT EXISTS issue_status_moves (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     moved_at INTEGER NOT NULL,
     PRIMARY KEY (repo, number)
   )`,
  // --- Milestones ---
  // Each open milestone with its issues, replaced a repository at a time.
  `CREATE TABLE IF NOT EXISTS milestone_rows (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     payload TEXT NOT NULL,
     PRIMARY KEY (repo, number)
   )`,
  // One row per repository the last sync covered, including those with no
  // open milestones, so the page can say which those are.
  `CREATE TABLE IF NOT EXISTS milestone_repositories (
     repo TEXT PRIMARY KEY,
     error TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS milestone_meta (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     synced_at INTEGER,
     last_error TEXT
   )`,
  // The thread started from an issue's row on a milestone's page. The
  // repository is stored lower case, since GitHub's spelling can change.
  `CREATE TABLE IF NOT EXISTS milestone_threads (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     thread_id TEXT NOT NULL,
     PRIMARY KEY (repo, number)
   )`,
  // --- Dashboard ---
  // A local mirror of one repository's pull requests, reviews, timelines,
  // issues, releases, teams, and milestones, which the Dashboard page and
  // `bb gh-context dashboard activity` read instead of asking GitHub.
  `CREATE TABLE IF NOT EXISTS dashboard_pull_requests (
     id TEXT PRIMARY KEY,
     repository TEXT NOT NULL,
     number INTEGER NOT NULL,
     updated_at TEXT NOT NULL,
     data TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS dashboard_pull_requests_repository_updated_idx ON dashboard_pull_requests (repository, updated_at)`,
  `CREATE TABLE IF NOT EXISTS dashboard_pull_request_reviews (
     id TEXT PRIMARY KEY,
     pull_request_id TEXT NOT NULL,
     data TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS dashboard_pull_request_reviews_pr_idx ON dashboard_pull_request_reviews (pull_request_id)`,
  `CREATE TABLE IF NOT EXISTS dashboard_pull_request_timeline_items (
     id TEXT PRIMARY KEY,
     pull_request_id TEXT NOT NULL,
     data TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS dashboard_pull_request_timeline_items_pr_idx ON dashboard_pull_request_timeline_items (pull_request_id)`,
  // How far each repository's sync has got: the newest change read, and the
  // backfill's cursor, for pull requests and for issues.
  `CREATE TABLE IF NOT EXISTS dashboard_sync_state (
     repository TEXT PRIMARY KEY,
     high_water TEXT,
     backfill_cursor TEXT,
     backfill_done INTEGER NOT NULL DEFAULT 0,
     synced_at INTEGER,
     issue_high_water TEXT,
     issue_backfill_cursor TEXT,
     issue_backfill_done INTEGER NOT NULL DEFAULT 0
   )`,
  `CREATE TABLE IF NOT EXISTS dashboard_issues (
     id TEXT PRIMARY KEY,
     repository TEXT NOT NULL,
     number INTEGER NOT NULL,
     updated_at TEXT NOT NULL,
     data TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS dashboard_issues_repository_updated_idx ON dashboard_issues (repository, updated_at)`,
  `CREATE TABLE IF NOT EXISTS dashboard_issue_timeline_items (
     id TEXT PRIMARY KEY,
     issue_id TEXT NOT NULL,
     data TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS dashboard_issue_timeline_items_issue_idx ON dashboard_issue_timeline_items (issue_id)`,
  // The thread started from a dashboard row, until it is archived or deleted.
  `CREATE TABLE IF NOT EXISTS dashboard_threads (
     repository TEXT NOT NULL,
     kind TEXT NOT NULL,
     number INTEGER NOT NULL,
     thread_id TEXT NOT NULL,
     started_at INTEGER NOT NULL,
     PRIMARY KEY (repository, kind, number)
   )`,
  `CREATE TABLE IF NOT EXISTS dashboard_releases (
     id TEXT PRIMARY KEY,
     repository TEXT NOT NULL,
     created_at TEXT NOT NULL,
     data TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS dashboard_releases_repository_created_idx ON dashboard_releases (repository, created_at)`,
  `CREATE TABLE IF NOT EXISTS dashboard_teams (
     repository TEXT NOT NULL,
     slug TEXT NOT NULL,
     members TEXT NOT NULL,
     PRIMARY KEY (repository, slug)
   )`,
  `CREATE TABLE IF NOT EXISTS dashboard_milestones (
     repository TEXT NOT NULL,
     number INTEGER NOT NULL,
     data TEXT NOT NULL,
     PRIMARY KEY (repository, number)
   )`,
  // --- One record of threads ---
  // The Dashboard and Milestones pages kept their own record of the thread a
  // row started. Both now use thread_links, under the retired plugin's id,
  // so the banner shows those threads too.
  `INSERT OR IGNORE INTO thread_links (thread_id, repo, kind, number, source, created_at)
     SELECT thread_id, lower(repository), kind, number, 'spawned:contributor-dashboard', started_at
     FROM dashboard_threads`,
  `INSERT OR IGNORE INTO thread_links (thread_id, repo, kind, number, source, created_at)
     SELECT thread_id, lower(repo), 'issue', number, 'spawned:milestone-sweep', 0
     FROM milestone_threads`,
  `DROP TABLE IF EXISTS dashboard_threads`,
  `DROP TABLE IF EXISTS milestone_threads`,
  // --- One record of notes and seen comments ---
  // Each page kept its own notes and seen counts. They now share one table
  // each, keyed by item, so a pull request on both the Reviews and the Pull
  // requests page shows the same note. Where both pages had one, the newer
  // wins. on_hold is the Issues page's.
  `CREATE TABLE IF NOT EXISTS item_notes (
     repo TEXT NOT NULL,
     kind TEXT NOT NULL,
     number INTEGER NOT NULL,
     body TEXT NOT NULL,
     updated_at INTEGER NOT NULL,
     on_hold INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (repo, kind, number)
   )`,
  // The comment count when an item was last opened from a page, so its row
  // can say how many are new since.
  `CREATE TABLE IF NOT EXISTS item_seen (
     repo TEXT NOT NULL,
     kind TEXT NOT NULL,
     number INTEGER NOT NULL,
     comments INTEGER NOT NULL,
     seen_at INTEGER NOT NULL,
     PRIMARY KEY (repo, kind, number)
   )`,
  `INSERT INTO item_notes (repo, kind, number, body, updated_at, on_hold)
     SELECT repo, 'issue', number, body, updated_at, on_hold FROM issue_notes WHERE true
     ON CONFLICT (repo, kind, number) DO NOTHING`,
  ...["review_notes", "pull_request_notes"].map(
    (table) => `INSERT INTO item_notes (repo, kind, number, body, updated_at)
     SELECT repo, 'pull', number, body, updated_at FROM ${table} WHERE true
     ON CONFLICT (repo, kind, number) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at
       WHERE excluded.updated_at > item_notes.updated_at`,
  ),
  ...[
    ["issue_seen", "issue"],
    ["review_seen", "pull"],
    ["pull_request_seen", "pull"],
  ].map(
    ([table, kind]) => `INSERT INTO item_seen (repo, kind, number, comments, seen_at)
     SELECT repo, '${kind}', number, comments, seen_at FROM ${table} WHERE true
     ON CONFLICT (repo, kind, number) DO UPDATE SET comments = excluded.comments, seen_at = excluded.seen_at
       WHERE excluded.seen_at > item_seen.seen_at`,
  ),
  ...["review_notes", "pull_request_notes", "issue_notes", "review_seen", "pull_request_seen", "issue_seen"].map(
    (table) => `DROP TABLE IF EXISTS ${table}`,
  ),
  // --- One record of milestones ---
  // The Dashboard reads its milestones from the Milestones page's rows,
  // which that page's sync keeps for the Dashboard's repository too.
  `DROP TABLE IF EXISTS dashboard_milestones`,
  // --- The banner reads the sweeps' pull requests ---
  // The banner's view of each pull request the Pull requests and Reviews
  // sweeps fetched, with its stack when the sweep's stack lookup worked.
  `CREATE TABLE IF NOT EXISTS pull_request_snapshots (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     fetched_at INTEGER NOT NULL,
     pull_request TEXT NOT NULL,
     stack TEXT,
     stack_known INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (repo, number)
   )`,
  // --- One record per pull request ---
  // The Pull requests page, the Reviews page, and the banner all read and
  // write these. Each group of fields has its own fetch time, and a group is
  // replaced only by a newer answer. Repositories are lowercased.
  `CREATE TABLE IF NOT EXISTS pull_requests (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     core TEXT, core_at INTEGER,
     checks TEXT, checks_at INTEGER,
     mergeability TEXT, mergeability_at INTEGER,
     reviews TEXT, reviews_at INTEGER,
     comments TEXT, comments_at INTEGER,
     stack TEXT, stack_at INTEGER,
     PRIMARY KEY (repo, number)
   )`,
  // Which pull requests are on each page's list, with what only that page
  // reads. The repository is as GitHub writes it.
  `CREATE TABLE IF NOT EXISTS pull_request_lists (
     list TEXT NOT NULL,
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     extra TEXT NOT NULL,
     PRIMARY KEY (list, repo, number)
   )`,
  ...["pull_request_rows", "review_rows", "pull_request_snapshots"].map((table) => `DROP TABLE IF EXISTS ${table}`),
  // --- The Dashboard's pull requests join the shared records ---
  // Its review and timeline tables find a pull request by GitHub's node id.
  `CREATE INDEX IF NOT EXISTS pull_requests_node_id ON pull_requests (json_extract(core, '$.id'))`,
  // Lists are matched to records by lowercased repository.
  `CREATE INDEX IF NOT EXISTS pull_request_lists_item ON pull_request_lists (lower(repo), number)`,
  // These three statements do nothing, and keep their ids taken. The
  // Dashboard's mirrored pull requests are moved into the shared records at
  // startup instead, by adoptDashboardPullRequests, which merges them the way
  // every other write does.
  `SELECT 1`,
  `SELECT 1`,
  `SELECT 1`,
  // --- One record per issue ---
  // The Issues page, the Dashboard, the Milestones page, and the banner all
  // read and write these, the same way as the pull request records.
  `CREATE TABLE IF NOT EXISTS issues (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     core TEXT, core_at INTEGER,
     board TEXT, board_at INTEGER,
     relations TEXT, relations_at INTEGER,
     PRIMARY KEY (repo, number)
   )`,
  `CREATE TABLE IF NOT EXISTS issue_lists (
     list TEXT NOT NULL,
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     extra TEXT NOT NULL,
     PRIMARY KEY (list, repo, number)
   )`,
  `CREATE INDEX IF NOT EXISTS issues_node_id ON issues (json_extract(core, '$.id'))`,
  `CREATE INDEX IF NOT EXISTS issue_lists_item ON issue_lists (lower(repo), number)`,
  // The Issues page's rows are moved into the records at startup, as the
  // Dashboard's mirrored issues are, by adoptIssues.
  // A table for a feature that was removed. Migrations run by position, so it
  // stays here and the next statement drops it.
  `CREATE TABLE IF NOT EXISTS pull_request_answered (
     repo TEXT NOT NULL,
     number INTEGER NOT NULL,
     answer_key TEXT NOT NULL,
     answered_at INTEGER NOT NULL,
     PRIMARY KEY (repo, number)
   )`,
  `DROP TABLE IF EXISTS pull_request_answered`,
  // The repository the Dashboard shows, chosen from its title. One row; until
  // it is chosen, the Dashboard's repository setting stands in.
  `CREATE TABLE IF NOT EXISTS dashboard_selection (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     repository TEXT NOT NULL
   )`,
];
