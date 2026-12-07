/**
 * Test support: writes fixture rows into the shared pull request table the way
 * a sweep would, as records the pages classify on read. Only tests import it.
 */
import { createPullRequestTable, recordFromGh, recordFromSearchHit } from "./pull-request-record.js";
import type { AuthoredExtra, ClassifiedRow as AuthoredRow, RawPullRequest } from "../pull-requests/types.js";
import type { ClassifiedRow as ReviewRow, RawPullRequest as SearchHit, ReviewRequestedExtra } from "../reviews/types.js";

type Db = Parameters<typeof createPullRequestTable>[0];

function checkRuns(checks: { pass?: number; fail?: number; pending?: number } | undefined, failing: string[] = []) {
  const runs: NonNullable<RawPullRequest["statusCheckRollup"]> = [];
  for (let i = 0; i < (checks?.pass ?? 0); i++) {
    runs.push({ __typename: "CheckRun", name: `check-${i}`, status: "COMPLETED", conclusion: "SUCCESS" });
  }
  for (let i = 0; i < (checks?.fail ?? 0); i++) {
    runs.push({ __typename: "CheckRun", name: failing[i] ?? `failing-${i}`, status: "COMPLETED", conclusion: "FAILURE" });
  }
  for (let i = 0; i < (checks?.pending ?? 0); i++) {
    runs.push({ __typename: "CheckRun", name: `pending-${i}`, status: "IN_PROGRESS", conclusion: null });
  }
  return runs;
}

/** A Pull requests fixture row as the `gh pr list` answer that classifies to it. */
export function authoredPullRequest(row: Partial<AuthoredRow> & { number: number }): RawPullRequest {
  return {
    number: row.number,
    title: row.title ?? `Pull request ${row.number}`,
    url: row.url ?? `https://github.com/acme/widgets/pull/${row.number}`,
    author: { login: "octocat" },
    isDraft: row.isDraft ?? false,
    mergeable: row.flags?.includes("conflict") ? "CONFLICTING" : "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewRequests: (row.waitingOn ?? []).map((login) => ({ __typename: "User", login })),
    latestReviews: (row.approvedBy ?? []).map((login) => ({ state: "APPROVED", author: { login } })),
    reviews: (row.approvedBy ?? []).map((login) => ({ state: "APPROVED", author: { login } })),
    reviewDecision: null,
    comments: Array.from({ length: row.commentsCount ?? 0 }, () => ({
      author: { login: "hubber" },
      createdAt: "2026-03-01T00:00:00Z",
    })),
    ...(row.updatedAt ? { updatedAt: new Date(row.updatedAt).toISOString() } : {}),
    additions: row.additions,
    deletions: row.deletions,
    baseRefName: row.baseRefName,
    headRefOid: row.headSha,
    statusCheckRollup: checkRuns(row.checks, row.failingChecks),
  };
}

/** Fixture rows as a Pull requests sweep's records and list entries. */
export function authoredSweep(repo: string, rows: Array<Partial<AuthoredRow> & { number: number }>) {
  return {
    records: rows.map((row) => ({ ...recordFromGh(repo, authoredPullRequest(row)), stack: row.stack ?? null })),
    extras: rows.map((row) => ({
      repo,
      number: row.number,
      extra: {
        unresolvedThreads: row.unresolvedThreads ?? 0,
        outdatedThreads: row.outdatedThreads ?? 0,
        repliedThreads: row.repliedThreads ?? 0,
        unansweredBy: row.unansweredBy ?? [],
        ...(row.unansweredComments ? { unansweredComments: row.unansweredComments } : {}),
        ...(row.answerKey !== undefined ? { answerKey: row.answerKey } : {}),
        repoHasChecks: true,
        reviewerOptional: true,
      } satisfies AuthoredExtra,
    })),
  };
}

/** Puts fixture rows on the Pull requests page's list, replacing what was there. */
export function seedAuthored(db: unknown, repo: string, rows: Array<Partial<AuthoredRow> & { number: number }>, at = 1): void {
  const table = createPullRequestTable(db as Db);
  const { records, extras } = authoredSweep(repo, rows);
  table.write(records, at);
  table.replaceList("authored", extras);
}

export const VIEWER = "you";

/** A Reviews fixture row as the search hit that classifies to it. */
export function reviewHit(row: Partial<ReviewRow> & { repo: string; number: number }): SearchHit {
  const requested = row.requestedAt ?? Date.parse("2026-03-06T12:00:00Z");
  const requestedAt = new Date(requested).toISOString();
  // A re-review is a request after your last review.
  const reviewedAt = row.lastReviewedAt ?? (row.state === "re-review" ? requested - 86_400_000 : null);
  const verdicts: Record<string, string> = { approved: "APPROVED", changes_requested: "CHANGES_REQUESTED", commented: "COMMENTED", dismissed: "DISMISSED" };
  const others = (row.reviewers ?? []).filter((reviewer) => reviewer.login !== VIEWER && reviewer.state !== "pending");
  const runs = checkRuns(row.checks);
  return {
    number: row.number,
    title: row.title ?? `Pull request ${row.number}`,
    url: row.url ?? `https://github.com/${row.repo}/pull/${row.number}`,
    isDraft: row.isDraft ?? false,
    mergeable: row.conflicted ? "CONFLICTING" : "MERGEABLE",
    createdAt: "2026-03-01T00:00:00Z",
    additions: row.size?.additions ?? 0,
    deletions: row.size?.deletions ?? 0,
    changedFiles: row.size?.changedFiles ?? 0,
    ...(row.baseRefName ? { baseRefName: row.baseRefName } : {}),
    ...(row.headRefName ? { headRefName: row.headRefName } : {}),
    repository: { nameWithOwner: row.repo },
    author: { login: row.author ?? "octocat" },
    state: "OPEN",
    comments: { totalCount: row.comments ?? 0, nodes: [] },
    reviews: {
      nodes: [
        ...(reviewedAt !== null
          ? [{ state: "COMMENTED", submittedAt: new Date(reviewedAt).toISOString(), author: { login: VIEWER } }]
          : []),
        ...others.map((reviewer) => ({
          state: verdicts[reviewer.state] ?? "COMMENTED",
          submittedAt: "2026-03-02T00:00:00Z",
          author: { login: reviewer.login },
        })),
      ],
    },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              contexts: {
                checkRunCountsByState: [
                  { state: "SUCCESS", count: row.checks?.pass ?? 0 },
                  { state: "FAILURE", count: row.checks?.fail ?? 0 },
                  { state: "IN_PROGRESS", count: row.checks?.pending ?? 0 },
                ],
                statusContextCountsByState: [],
                nodes: runs,
              },
            },
          },
        },
      ],
    },
    reviewRequests: { nodes: [{ requestedReviewer: { login: VIEWER } }] },
    timelineItems: { nodes: [{ createdAt: requestedAt, requestedReviewer: { login: VIEWER } }] },
  };
}

/** Fixture rows as a Reviews sweep's records and list entries. */
export function reviewSweep(rows: Array<Partial<ReviewRow> & { repo: string; number: number }>) {
  const hits = rows.map((row) => ({ row, hit: reviewHit(row) }));
  return {
    records: hits.flatMap(({ row, hit }) => {
      const record = recordFromSearchHit(hit);
      return record ? [{ ...record, stack: row.stack ?? null }] : [];
    }),
    extras: hits.map(({ row, hit }) => ({
      repo: row.repo,
      number: row.number,
      extra: {
        viewer: VIEWER,
        timeline: (hit.timelineItems?.nodes ?? []).filter((node) => node !== null),
      } satisfies ReviewRequestedExtra,
    })),
  };
}

/** Puts fixture rows on the Reviews page's list, replacing what was there. */
export function seedReviews(db: unknown, rows: Array<Partial<ReviewRow> & { repo: string; number: number }>, at = 1): void {
  const table = createPullRequestTable(db as Db);
  const { records, extras } = reviewSweep(rows);
  table.write(records, at);
  table.replaceList("review-requested", extras);
}
