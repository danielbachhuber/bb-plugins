// A local mirror of the GitHub objects this plugin reads.
//
// One table per GitHub object type, keyed by GitHub's node id. Each row keeps
// the whole object as GitHub returned it in `data`, with GitHub's field names,
// and promotes only the few fields queries filter or join on into columns.
// Reading a new field later means asking GitHub for it and reading it out of
// `data`; the tables do not change. Metrics are computed when the page reads,
// never stored, so changing how one is defined never needs a refetch.
import type { Database } from "better-sqlite3";

import { createIssueTable, type IssueCore } from "../../context/issue-record.js";
import { createPullRequestTable, type PullRequestCore } from "../../context/pull-request-record.js";

import type {
  Issue,
  IssueNode,
  IssueTimelineItem,
  IssueWithActivity,
  Milestone,
  PullRequest,
  PullRequestNode,
  PullRequestReview,
  PullRequestWithActivity,
  Release,
  TimelineItem,
} from "./github.js";


/** One object type's progress through the repository. */
export interface KindState {
  /** The newest `updatedAt` a completed pass has reached; later passes stop here. */
  highWater: string | null;
  /** Where an unfinished backfill resumes. */
  backfillCursor: string | null;
  backfillDone: boolean;
}

export interface SyncState extends KindState {
  issues: KindState;
  /** When the last sync finished, epoch ms. */
  syncedAt: number | null;
}

/** What a row was started from: an issue or a pull request. */
export type ThreadKind = "issue" | "pull";

export type Store = ReturnType<typeof createStore>;

function withoutConnections(node: PullRequestNode): PullRequest {
  const { reviews: _reviews, timelineItems: _timelineItems, assignees, closingIssuesReferences, ...pullRequest } =
    node;
  // Connections arrive with their `nodes` wrapper and are stored as plain lists.
  return {
    ...pullRequest,
    assignees: assignees?.nodes ?? [],
    ...(closingIssuesReferences && { closingIssuesReferences: closingIssuesReferences.nodes }),
  };
}

function issueWithoutConnections(node: IssueNode): Issue {
  const { timelineItems: _timelineItems, assignees, labels, ...issue } = node;
  return {
    ...issue,
    assignees: assignees?.nodes ?? [],
    ...(labels ? { labels: labels.nodes.map((label) => label.name) } : {}),
  };
}

/** Below this much free space, a VACUUM rewrites the file for too little. */
export const RECLAIM_MIN_BYTES = 32 * 1024 * 1024;

function staleRows(statement: { all(...params: unknown[]): unknown[] }, cutoff: string) {
  return statement.all(cutoff) as Array<{ repo: string; number: number; id: string | null }>;
}

export function createStore(db: Database, now: () => number = Date.now) {
  // Pull requests are the shared records every GitHub surface here reads, on
  // the Dashboard's list. Their reviews and events stay in the Dashboard's own
  // tables, keyed by GitHub's node id.
  const pullRequests = createPullRequestTable(db as never);
  const upsertReview = db.prepare(
    `INSERT INTO dashboard_pull_request_reviews (id, pull_request_id, data) VALUES (?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET pull_request_id = excluded.pull_request_id, data = excluded.data`,
  );
  const upsertTimelineItem = db.prepare(
    `INSERT INTO dashboard_pull_request_timeline_items (id, pull_request_id, data) VALUES (?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET pull_request_id = excluded.pull_request_id, data = excluded.data`,
  );
  const listed = `FROM pull_request_lists l
     JOIN pull_requests p ON p.repo = lower(l.repo) AND p.number = l.number
     WHERE l.list = 'dashboard' AND lower(l.repo) = lower(?) AND json_extract(p.core, '$.updatedAt') >= ?`;
  const selectPrs = db.prepare(`SELECT json_extract(p.core, '$.id') AS id, p.core AS data ${listed} ORDER BY p.number`);
  const selectReviews = db.prepare(
    `SELECT r.pull_request_id AS pr, r.data FROM dashboard_pull_request_reviews r
     JOIN pull_requests p ON json_extract(p.core, '$.id') = r.pull_request_id
     JOIN pull_request_lists l ON l.list = 'dashboard' AND lower(l.repo) = p.repo AND l.number = p.number
     WHERE p.repo = lower(?) AND json_extract(p.core, '$.updatedAt') >= ?`,
  );
  const selectTimeline = db.prepare(
    `SELECT t.pull_request_id AS pr, t.data FROM dashboard_pull_request_timeline_items t
     JOIN pull_requests p ON json_extract(p.core, '$.id') = t.pull_request_id
     JOIN pull_request_lists l ON l.list = 'dashboard' AND lower(l.repo) = p.repo AND l.number = p.number
     WHERE p.repo = lower(?) AND json_extract(p.core, '$.updatedAt') >= ?`,
  );
  const selectRawPr = db.prepare(`SELECT core AS data FROM pull_requests WHERE json_extract(core, '$.id') = ?`);
  const selectState = db.prepare(`SELECT * FROM dashboard_sync_state WHERE repository = ?`);
  const upsertState = db.prepare(
    `INSERT INTO dashboard_sync_state
       (repository, high_water, backfill_cursor, backfill_done, synced_at,
        issue_high_water, issue_backfill_cursor, issue_backfill_done)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (repository) DO UPDATE SET high_water = excluded.high_water,
       backfill_cursor = excluded.backfill_cursor, backfill_done = excluded.backfill_done,
       synced_at = excluded.synced_at, issue_high_water = excluded.issue_high_water,
       issue_backfill_cursor = excluded.issue_backfill_cursor,
       issue_backfill_done = excluded.issue_backfill_done`,
  );
  const countPrs = db.prepare(
    `SELECT COUNT(*) AS n FROM pull_request_lists WHERE list = 'dashboard' AND lower(repo) = lower(?)`,
  );
  // Issues are shared records too, on the Dashboard's list, with their events
  // in the Dashboard's own table, keyed by node id.
  const issues = createIssueTable(db as never);
  const upsertIssueItem = db.prepare(
    `INSERT INTO dashboard_issue_timeline_items (id, issue_id, data) VALUES (?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET issue_id = excluded.issue_id, data = excluded.data`,
  );
  const listedIssues = `FROM issue_lists l
     JOIN issues i ON i.repo = lower(l.repo) AND i.number = l.number
     WHERE l.list = 'dashboard' AND lower(l.repo) = lower(?) AND json_extract(i.core, '$.updatedAt') >= ?`;
  const selectIssues = db.prepare(
    `SELECT json_extract(i.core, '$.id') AS id, i.core AS data ${listedIssues} ORDER BY i.number`,
  );
  const selectIssueItems = db.prepare(
    `SELECT t.issue_id AS issue, t.data FROM dashboard_issue_timeline_items t
     JOIN issues i ON json_extract(i.core, '$.id') = t.issue_id
     JOIN issue_lists l ON l.list = 'dashboard' AND lower(l.repo) = i.repo AND l.number = i.number
     WHERE i.repo = lower(?) AND json_extract(i.core, '$.updatedAt') >= ?`,
  );
  const countIssues = db.prepare(
    `SELECT COUNT(*) AS n FROM issue_lists WHERE list = 'dashboard' AND lower(repo) = lower(?)`,
  );
  const upsertRelease = db.prepare(
    `INSERT INTO dashboard_releases (id, repository, created_at, data) VALUES (?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET created_at = excluded.created_at, data = excluded.data`,
  );
  const selectReleases = db.prepare(`SELECT data FROM dashboard_releases WHERE repository = ? ORDER BY created_at DESC`);
  const countReleases = db.prepare(`SELECT COUNT(*) AS n FROM dashboard_releases WHERE repository = ?`);
  const deleteTeams = db.prepare(`DELETE FROM dashboard_teams WHERE repository = ?`);
  const insertTeam = db.prepare(`INSERT INTO dashboard_teams (repository, slug, members) VALUES (?, ?, ?)`);
  const selectTeams = db.prepare(`SELECT slug, members FROM dashboard_teams WHERE repository = ?`);

  // Trimming history: entries on the Dashboard's list GitHub last updated
  // before the cutoff, unless still open, go with their reviews and events.
  const stalePrs = db.prepare(
    `SELECT l.repo AS repo, l.number AS number, json_extract(p.core, '$.id') AS id
     FROM pull_request_lists l JOIN pull_requests p ON p.repo = lower(l.repo) AND p.number = l.number
     WHERE l.list = 'dashboard' AND COALESCE(json_extract(p.core, '$.state'), '') != 'OPEN'
       AND json_extract(p.core, '$.updatedAt') < ?`,
  );
  const staleIssues = db.prepare(
    `SELECT l.repo AS repo, l.number AS number, json_extract(i.core, '$.id') AS id
     FROM issue_lists l JOIN issues i ON i.repo = lower(l.repo) AND i.number = l.number
     WHERE l.list = 'dashboard' AND COALESCE(json_extract(i.core, '$.state'), '') != 'OPEN'
       AND json_extract(i.core, '$.updatedAt') < ?`,
  );
  const unlistPr = db.prepare(`DELETE FROM pull_request_lists WHERE list = 'dashboard' AND repo = ? AND number = ?`);
  const unlistIssue = db.prepare(`DELETE FROM issue_lists WHERE list = 'dashboard' AND repo = ? AND number = ?`);
  const deleteReviews = db.prepare(`DELETE FROM dashboard_pull_request_reviews WHERE pull_request_id = ?`);
  const deletePrItems = db.prepare(`DELETE FROM dashboard_pull_request_timeline_items WHERE pull_request_id = ?`);
  const deleteIssueItems = db.prepare(`DELETE FROM dashboard_issue_timeline_items WHERE issue_id = ?`);
  const trim = db.transaction((cutoff: string) => {
    const prs = staleRows(stalePrs, cutoff);
    for (const pr of prs) {
      unlistPr.run(pr.repo, pr.number);
      if (pr.id) {
        deleteReviews.run(pr.id);
        deletePrItems.run(pr.id);
      }
    }
    const issueRows = staleRows(staleIssues, cutoff);
    for (const issue of issueRows) {
      unlistIssue.run(issue.repo, issue.number);
      if (issue.id) deleteIssueItems.run(issue.id);
    }
    return { pullRequests: prs.length, issues: issueRows.length };
  });

  const selectSelection = db.prepare(`SELECT repository FROM dashboard_selection WHERE id = 1`);
  const upsertSelection = db.prepare(
    `INSERT INTO dashboard_selection (id, repository) VALUES (1, ?)
     ON CONFLICT (id) DO UPDATE SET repository = excluded.repository`,
  );
  const selectMirrored = db.prepare(`SELECT repository, synced_at FROM dashboard_sync_state ORDER BY repository`);
  // Forgetting a repository: every entry on the Dashboard's list, with its
  // reviews and events, then its releases, teams, and sync state. The shared
  // records go once no page lists them, as for any other row.
  const listedPrIds = db.prepare(
    `SELECT l.repo AS repo, l.number AS number, json_extract(p.core, '$.id') AS id
     FROM pull_request_lists l LEFT JOIN pull_requests p ON p.repo = lower(l.repo) AND p.number = l.number
     WHERE l.list = 'dashboard' AND lower(l.repo) = lower(?)`,
  );
  const listedIssueIds = db.prepare(
    `SELECT l.repo AS repo, l.number AS number, json_extract(i.core, '$.id') AS id
     FROM issue_lists l LEFT JOIN issues i ON i.repo = lower(l.repo) AND i.number = l.number
     WHERE l.list = 'dashboard' AND lower(l.repo) = lower(?)`,
  );
  const deleteReleases = db.prepare(`DELETE FROM dashboard_releases WHERE repository = ?`);
  const deleteState = db.prepare(`DELETE FROM dashboard_sync_state WHERE repository = ?`);
  const forget = db.transaction((repository: string) => {
    const prs = listedPrIds.all(repository) as Array<{ repo: string; number: number; id: string | null }>;
    for (const pr of prs) {
      unlistPr.run(pr.repo, pr.number);
      if (pr.id) {
        deleteReviews.run(pr.id);
        deletePrItems.run(pr.id);
      }
    }
    const issueRows = listedIssueIds.all(repository) as Array<{ repo: string; number: number; id: string | null }>;
    for (const issue of issueRows) {
      unlistIssue.run(issue.repo, issue.number);
      if (issue.id) deleteIssueItems.run(issue.id);
    }
    deleteReleases.run(repository);
    deleteTeams.run(repository);
    deleteState.run(repository);
    return { pullRequests: prs.length, issues: issueRows.length };
  });

  const countUnlabelled = db.prepare(
    `SELECT COUNT(*) AS n FROM issue_lists l JOIN issues i ON i.repo = lower(l.repo) AND i.number = l.number
     WHERE l.list = 'dashboard' AND lower(l.repo) = lower(?)
       AND json_extract(i.core, '$.state') = 'OPEN' AND json_type(i.core, '$.labels') IS NULL`,
  );
  // Only a row without labels: one that has them read them with the row, and
  // is at least as new as this pass.
  const setLabels = db.prepare(
    `UPDATE issues SET core = json_set(core, '$.labels', json(?))
     WHERE repo = lower(?) AND number = ? AND json_type(core, '$.labels') IS NULL`,
  );
  const fillLabels = db.transaction((repository: string, labels: ReadonlyMap<number, readonly string[]>) => {
    for (const [number, names] of labels) setLabels.run(JSON.stringify(names), repository, number);
  });

  const writeIssueItems = (issueId: string, items: readonly IssueTimelineItem[]) => {
    for (const item of items) upsertIssueItem.run(item.id, issueId, JSON.stringify(item));
  };

  const writeReviews = (pullRequestId: string, reviews: readonly PullRequestReview[]) => {
    for (const review of reviews) upsertReview.run(review.id, pullRequestId, JSON.stringify(review));
  };
  const writeTimeline = (pullRequestId: string, items: readonly TimelineItem[]) => {
    for (const item of items) upsertTimelineItem.run(item.id, pullRequestId, JSON.stringify(item));
  };

  return {
    /** One page of pull requests, with the reviews and events that came with it. */
    upsertPullRequests: db.transaction((repository: string, nodes: readonly PullRequestNode[]) => {
      pullRequests.write(
        nodes.map((node) => ({
          repo: repository,
          number: node.number,
          core: withoutConnections(node) as unknown as PullRequestCore,
        })),
        now(),
      );
      pullRequests.addToList(
        "dashboard",
        nodes.map((node) => ({ repo: repository, number: node.number, extra: null })),
      );
      for (const node of nodes) {
        writeReviews(node.id, node.reviews.nodes);
        writeTimeline(node.id, node.timelineItems.nodes);
      }
    }),
    upsertReviews: db.transaction(writeReviews),

    /** One page of issues, with the events that came with them. */
    upsertIssues: db.transaction((repository: string, nodes: readonly IssueNode[]) => {
      issues.write(
        nodes.map((node) => ({
          repo: repository,
          number: node.number,
          core: issueWithoutConnections(node) as unknown as IssueCore,
        })),
        now(),
      );
      issues.addToList(
        "dashboard",
        nodes.map((node) => ({ repo: repository, number: node.number, extra: null })),
      );
      for (const node of nodes) writeIssueItems(node.id, node.timelineItems.nodes);
    }),
    upsertIssueTimelineItems: db.transaction(writeIssueItems),
    upsertTimelineItems: db.transaction(writeTimeline),

    /** Every pull request updated at or after `since`, with its reviews and events. */
    readActivity(repository: string, since: number): PullRequestWithActivity[] {
      const sinceIso = new Date(since).toISOString();
      const prs = new Map<string, PullRequestWithActivity>();
      for (const row of selectPrs.all(repository, sinceIso) as Array<{ id: string; data: string }>) {
        const stored = JSON.parse(row.data) as PullRequest;
        // A row mirrored before assignees were asked for has no such field.
        prs.set(row.id, { ...stored, assignees: stored.assignees ?? [], reviews: [], timelineItems: [] });
      }
      for (const row of selectReviews.all(repository, sinceIso) as Array<{ pr: string; data: string }>) {
        prs.get(row.pr)?.reviews.push(JSON.parse(row.data) as PullRequestReview);
      }
      for (const row of selectTimeline.all(repository, sinceIso) as Array<{ pr: string; data: string }>) {
        prs.get(row.pr)?.timelineItems.push(JSON.parse(row.data) as TimelineItem);
      }
      for (const pr of prs.values()) {
        pr.reviews.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        pr.timelineItems.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      }
      return [...prs.values()];
    },

    /** Every issue updated at or after `since`, with its events. */
    readIssues(repository: string, since: number): IssueWithActivity[] {
      const sinceIso = new Date(since).toISOString();
      const issues = new Map<string, IssueWithActivity>();
      for (const row of selectIssues.all(repository, sinceIso) as Array<{ id: string; data: string }>) {
        issues.set(row.id, { ...(JSON.parse(row.data) as Issue), timelineItems: [] });
      }
      for (const row of selectIssueItems.all(repository, sinceIso) as Array<{ issue: string; data: string }>) {
        issues.get(row.issue)?.timelineItems.push(JSON.parse(row.data) as IssueTimelineItem);
      }
      for (const issue of issues.values()) {
        issue.timelineItems.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      }
      return [...issues.values()];
    },

    /**
     * Takes what GitHub last updated more than `keepMs` ago off the
     * Dashboard's list, with its reviews and events, unless it is still
     * open. The records themselves go a day later, once no list holds them.
     * A `keepMs` of 0 keeps everything.
     */
    trimHistory(keepMs: number): { pullRequests: number; issues: number } {
      if (keepMs <= 0) return { pullRequests: 0, issues: 0 };
      return trim(new Date(now() - keepMs).toISOString());
    },

    /** Gives freed pages back to the disk once there are enough to be worth a VACUUM. Returns the bytes given back. */
    reclaim(): number {
      const pageSize = db.pragma("page_size", { simple: true }) as number;
      const free = (db.pragma("freelist_count", { simple: true }) as number) * pageSize;
      const total = (db.pragma("page_count", { simple: true }) as number) * pageSize;
      if (free < RECLAIM_MIN_BYTES || free < total / 4) return 0;
      db.exec("VACUUM");
      db.pragma("wal_checkpoint(TRUNCATE)");
      return free;
    },

    upsertReleases: db.transaction((repository: string, releases: readonly Release[]) => {
      for (const release of releases) {
        upsertRelease.run(release.id, repository, release.createdAt, JSON.stringify(release));
      }
    }),

    /** Every stored release, newest first. */
    readReleases(repository: string): Release[] {
      return (selectReleases.all(repository) as Array<{ data: string }>).map((row) => JSON.parse(row.data) as Release);
    },

    releaseCount(repository: string): number {
      return (countReleases.get(repository) as { n: number }).n;
    },

    issueCount(repository: string): number {
      return (countIssues.get(repository) as { n: number }).n;
    },

    /** The stored JSON for one pull request, as GitHub returned it. */
    rawPullRequest(id: string): string | null {
      return (selectRawPr.get(id) as { data: string } | undefined)?.data ?? null;
    },

    pullRequestCount(repository: string): number {
      return (countPrs.get(repository) as { n: number }).n;
    },

    syncState(repository: string): SyncState {
      const row = selectState.get(repository) as
        | {
            high_water: string | null;
            backfill_cursor: string | null;
            backfill_done: number;
            issue_high_water: string | null;
            issue_backfill_cursor: string | null;
            issue_backfill_done: number;
            synced_at: number | null;
          }
        | undefined;
      return {
        highWater: row?.high_water ?? null,
        backfillCursor: row?.backfill_cursor ?? null,
        backfillDone: row?.backfill_done === 1,
        issues: {
          highWater: row?.issue_high_water ?? null,
          backfillCursor: row?.issue_backfill_cursor ?? null,
          backfillDone: row?.issue_backfill_done === 1,
        },
        syncedAt: row?.synced_at ?? null,
      };
    },

    /** Replaces the repository's teams with these. */
    replaceTeams: db.transaction((repository: string, teams: ReadonlyMap<string, readonly string[]>) => {
      deleteTeams.run(repository);
      for (const [slug, members] of teams) insertTeam.run(repository, slug, JSON.stringify(members));
    }),

    /** Each team's members by slug; empty until a sync has read them. */
    readTeams(repository: string): Map<string, string[]> {
      const rows = selectTeams.all(repository) as Array<{ slug: string; members: string }>;
      return new Map(rows.map((row) => [row.slug, JSON.parse(row.members) as string[]]));
    },


    /** Stored open issues with no labels field yet, from before the sync asked for them. */
    openIssuesWithoutLabels(repository: string): number {
      return (countUnlabelled.get(repository) as { n: number }).n;
    },

    /** Sets labels on the stored issues that have none yet, by number. */
    fillIssueLabels(repository: string, labels: ReadonlyMap<number, readonly string[]>): void {
      fillLabels(repository, labels);
    },

    /** The repository chosen from the Dashboard's title, or null before one is. */
    selectedRepository(): string | null {
      return (selectSelection.get() as { repository: string } | undefined)?.repository ?? null;
    },

    selectRepository(repository: string): void {
      upsertSelection.run(repository);
    },

    /** Every repository a sync has started on, with when its last sync finished. */
    mirroredRepositories(): Array<{ repository: string; syncedAt: number | null }> {
      return (selectMirrored.all() as Array<{ repository: string; synced_at: number | null }>).map((row) => ({
        repository: row.repository,
        syncedAt: row.synced_at,
      }));
    },

    /** Deletes everything mirrored from the repository, so its next sync starts over. */
    forgetRepository(repository: string): { pullRequests: number; issues: number } {
      return forget(repository);
    },

    saveSyncState(repository: string, state: SyncState): void {
      upsertState.run(
        repository,
        state.highWater,
        state.backfillCursor,
        state.backfillDone ? 1 : 0,
        state.syncedAt,
        state.issues.highWater,
        state.issues.backfillCursor,
        state.issues.backfillDone ? 1 : 0,
      );
    },
  };
}
