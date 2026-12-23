// The milestones each sync read, a row per milestone, and when the last sync
// ran. A sync replaces a repository's rows wholesale, so a milestone that
// closed is gone after the next sync, and a repository no longer listed is
// deleted with `finishSync`. The threads started from issue rows are kept
// until the thread is archived or deleted.
//
// A milestone's issues are the shared issue records, on the "milestone"
// list, with what only this page reads: which milestone, when the issue
// joined it, and how far its pull request has got.
import type { IssueStanding } from "@danielbachhuber/bb-plugin-component-library/milestones";
import { createIssueTable, type IssueRecord, type StoredIssue as IssueStoredRecord } from "../context/issue-record.js";
import type { ListMember } from "../context/record-table.js";
import type { StoredIssue, StoredMilestone } from "./github.js";

/** What the Milestones page keeps about an issue beyond its record. */
export interface MilestoneExtra {
  milestone: number;
  addedAt: number;
  standing: IssueStanding;
}

const iso = (epoch: number) => new Date(epoch).toISOString().replace(".000Z", "Z");

function recordOf(repo: string, milestone: number, issue: StoredIssue): IssueRecord {
  return {
    repo,
    number: issue.number,
    core: {
      number: issue.number,
      title: issue.title,
      url: issue.url,
      state: issue.open ? "OPEN" : "CLOSED",
      ...(issue.stateReason !== undefined ? { stateReason: issue.stateReason } : {}),
      createdAt: iso(issue.createdAt),
      ...(issue.updatedAt ? { updatedAt: issue.updatedAt } : {}),
      closedAt: issue.closedAt === null ? null : iso(issue.closedAt),
      assignees: issue.assignees.map((login) => ({ login })),
      ...(issue.labels ? { labels: issue.labels } : {}),
      ...(issue.issueType !== undefined ? { issueType: issue.issueType === null ? null : { name: issue.issueType } } : {}),
      milestone: { number: milestone },
    },
  };
}

/**
 * A record as the milestone's issue, or null when another writer has since
 * seen it leave the milestone.
 */
function issueOf(record: IssueStoredRecord, extra: MilestoneExtra): StoredIssue | null {
  const core = record.core;
  if (!core) return null;
  if (core.milestone !== undefined && core.milestone?.number !== extra.milestone) return null;
  const open = core.state !== "CLOSED";
  const closedAt = core.closedAt ? Date.parse(core.closedAt) : null;
  return {
    number: record.number,
    title: core.title,
    url: core.url,
    open,
    notDone: core.stateReason === "NOT_PLANNED" || core.stateReason === "DUPLICATE",
    assignees: (core.assignees ?? []).map((who) => who.login),
    ...(core.labels ? { labels: core.labels } : {}),
    ...(core.issueType !== undefined ? { issueType: core.issueType?.name ?? null } : {}),
    createdAt: Date.parse(core.createdAt ?? ""),
    closedAt: closedAt === null || Number.isNaN(closedAt) ? null : closedAt,
    addedAt: extra.addedAt,
    standing: open ? extra.standing : "nobody",
    ...(core.stateReason !== undefined ? { stateReason: core.stateReason } : {}),
    ...(core.updatedAt ? { updatedAt: core.updatedAt } : {}),
  };
}


interface Statement {
  run(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
}

export interface Database {
  prepare(sql: string): Statement;
  transaction<T extends (...args: never[]) => unknown>(fn: T): T;
}

export interface RepositoryState {
  repo: string;
  /** Why the last sync could not read it; its milestones are the ones read before. */
  error: string | null;
}

export function createStore(db: Database, now: () => number = Date.now) {
  const issues = createIssueTable(db);

  const replaceRepo = db.transaction((repo: string, milestones: readonly StoredMilestone[]) => {
    db.prepare("DELETE FROM milestone_rows WHERE lower(repo) = lower(?)").run(repo);
    const insert = db.prepare("INSERT INTO milestone_rows (repo, number, payload) VALUES (?, ?, ?)");
    for (const milestone of milestones) {
      insert.run(milestone.repo, milestone.number, JSON.stringify({ ...milestone, issues: [] }));
    }
    issues.write(
      milestones.flatMap((milestone) => milestone.issues.map((issue) => recordOf(milestone.repo, milestone.number, issue))),
      now(),
    );
    issues.replaceListRepo(
      "milestone",
      repo,
      milestones.flatMap((milestone) =>
        milestone.issues.map(
          (issue): ListMember<MilestoneExtra> => ({
            repo: milestone.repo,
            number: issue.number,
            extra: { milestone: milestone.number, addedAt: issue.addedAt, standing: issue.standing },
          }),
        ),
      ),
    );
  });

  /**
   * Fills in each milestone's issues from the records. A row saved before the
   * records existed still carries its own until the next sync.
   */
  function withIssues(rows: Array<{ payload: string }>): StoredMilestone[] {
    const milestones = rows.map((row) => JSON.parse(row.payload) as StoredMilestone);
    if (milestones.every((milestone) => milestone.issues.length > 0)) return milestones;
    const byMilestone = new Map<string, StoredIssue[]>();
    for (const { member, record } of issues.readList<MilestoneExtra>("milestone")) {
      const issue = issueOf(record, member.extra);
      if (!issue) continue;
      const key = `${member.repo.toLowerCase()}#${member.extra.milestone}`;
      byMilestone.set(key, [...(byMilestone.get(key) ?? []), issue]);
    }
    return milestones.map((milestone) =>
      milestone.issues.length > 0
        ? milestone
        : {
            ...milestone,
            issues: (byMilestone.get(`${milestone.repo.toLowerCase()}#${milestone.number}`) ?? []).sort(
              (a, b) => a.number - b.number,
            ),
          },
    );
  }

  const finishSync = db.transaction((repositories: readonly RepositoryState[], at: number, error: string | null) => {
    db.prepare("DELETE FROM milestone_repositories").run();
    const insert = db.prepare("INSERT INTO milestone_repositories (repo, error) VALUES (?, ?)");
    for (const repository of repositories) insert.run(repository.repo, repository.error);
    // A repository that is no longer listed takes its milestones with it.
    const keep = new Set(repositories.map((repository) => repository.repo.toLowerCase()));
    const rows = db.prepare("SELECT DISTINCT repo FROM milestone_rows").all() as Array<{ repo: string }>;
    for (const { repo } of rows) {
      if (!keep.has(repo.toLowerCase())) db.prepare("DELETE FROM milestone_rows WHERE repo = ?").run(repo);
    }
    issues.keepListRepos(
      "milestone",
      repositories.map((repository) => repository.repo),
    );
    db.prepare(
      `INSERT INTO milestone_meta (id, synced_at, last_error) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET synced_at = excluded.synced_at, last_error = excluded.last_error`,
    ).run(at, error);
  });

  return {
    /** Replaces one repository's milestones with the ones just read. */
    replaceRepo(repo: string, milestones: readonly StoredMilestone[]): void {
      replaceRepo(repo, milestones);
    },

    /** Records which repositories the sync covered, and drops the rest. */
    finishSync(repositories: readonly RepositoryState[], at: number, error: string | null): void {
      finishSync(repositories, at, error);
    },

    /** A sync that failed before reading anything keeps the last good rows. */
    recordFailure(error: string): void {
      db.prepare(
        `INSERT INTO milestone_meta (id, synced_at, last_error) VALUES (1, NULL, ?)
         ON CONFLICT(id) DO UPDATE SET last_error = excluded.last_error`,
      ).run(error);
    },

    readAll(): StoredMilestone[] {
      return withIssues(db.prepare("SELECT payload FROM milestone_rows").all() as Array<{ payload: string }>);
    },

    /** One repository's open milestones, by number, whatever its spelling. */
    readRepository(repo: string): StoredMilestone[] {
      return withIssues(
        db.prepare("SELECT payload FROM milestone_rows WHERE lower(repo) = lower(?) ORDER BY number").all(repo) as Array<{
          payload: string;
        }>,
      );
    },

    readOne(repo: string, number: number): StoredMilestone | null {
      const row = db.prepare("SELECT payload FROM milestone_rows WHERE lower(repo) = lower(?) AND number = ?").get(repo, number) as
        | { payload: string }
        | undefined;
      return row === undefined ? null : withIssues([row])[0]!;
    },

    readRepositories(): RepositoryState[] {
      return db.prepare("SELECT repo, error FROM milestone_repositories ORDER BY lower(repo)").all() as RepositoryState[];
    },

    readMeta(): { syncedAt: number | null; lastError: string | null } {
      const row = db.prepare("SELECT synced_at, last_error FROM milestone_meta WHERE id = 1").get() as
        | { synced_at: number | null; last_error: string | null }
        | undefined;
      return { syncedAt: row?.synced_at ?? null, lastError: row?.last_error ?? null };
    },
  };
}

export type MilestoneStore = ReturnType<typeof createStore>;
