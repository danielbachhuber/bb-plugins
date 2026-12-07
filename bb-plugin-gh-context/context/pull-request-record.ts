import type { RollupEntry, StackPosition } from "@danielb/gh-shared/gh";
import type { RawPullRequest as ListedPullRequest } from "../pull-requests/types.js";
import type {
  RawPullRequest as SearchHit,
  RawReviewRequestedEvent,
  RawStateCount,
} from "../reviews/types.js";
import type { GhStack } from "./gh.js";
import { createRecordTable, type DatabaseLike, type RecordTable, type StoredRecord } from "./record-table.js";

/**
 * One record per pull request, which every GitHub surface here reads and
 * writes: the Pull requests page, the Reviews page, and the banner.
 *
 * A record is split into groups of fields, each with its own fetch time, so a
 * writer that knows only part of a pull request updates only that part. bb's
 * PR status, for one, knows a thread's mergeability but not its checks by
 * name. A group is replaced only by an answer at least as new as the one it
 * holds.
 *
 * Fields are stored in `gh pr view --json`'s shape, which the Pull requests
 * page and the banner read directly. The Reviews page asks GraphQL for the
 * same fields and converts on the way in and out.
 */
export interface PullRequestCore {
  id?: string;
  title: string;
  url: string;
  body?: string;
  /** OPEN, CLOSED, or MERGED. */
  state?: string;
  isDraft: boolean;
  /** `__typename` is there when the Dashboard's sync wrote it, to tell bots apart. */
  author: { login: string; __typename?: string } | null;
  createdAt?: string;
  updatedAt?: string;
  /** These four come from the Dashboard's sync. */
  closedAt?: string | null;
  mergedAt?: string | null;
  mergeCommit?: { oid: string } | null;
  assignees?: Array<{ login: string }>;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  baseRefName?: string;
  headRefName?: string;
  headRefOid?: string;
  closingIssuesReferences: Array<{ number?: number; repository?: { name?: string; owner?: { login?: string } } }>;
}

export interface PullRequestChecks {
  /** The commit the checks ran on. */
  headRefOid?: string;
  statusCheckRollup: RollupEntry[];
  /** GitHub's own counts by state, which cover checks past the first 100 listed. */
  counts?: { checkRun: RawStateCount[]; statusContext: RawStateCount[] };
}

export interface PullRequestMergeability {
  /** MERGEABLE, CONFLICTING, or UNKNOWN while GitHub works it out. */
  mergeable: string;
  mergeStateStatus?: string;
}

export interface PullRequestReview {
  /** The review's node id, which holds the number its GitHub link uses. */
  id?: string;
  state: string;
  author: { login: string } | null;
  body?: string | null;
  submittedAt?: string | null;
  /** The inline comments the review posted, when the writer counted them. */
  commentsCount?: number;
}

export interface PullRequestReviews {
  reviews: PullRequestReview[];
  latestReviews: PullRequestReview[];
  /** A user as `{ login }`, a team as `{ slug: "org/team" }`. */
  reviewRequests: Array<{ __typename?: string; login?: string; slug?: string; name?: string }>;
  reviewDecision: string | null;
}

export interface PullRequestComments {
  totalCount: number;
  /** Who wrote each general comment and when, oldest first. */
  comments: Array<{ author: { login: string } | null; createdAt?: string }>;
}

export interface PullRequestRecord {
  repo: string;
  number: number;
  core?: PullRequestCore;
  checks?: PullRequestChecks;
  mergeability?: PullRequestMergeability;
  reviews?: PullRequestReviews;
  comments?: PullRequestComments;
  /** The stack it is in, null for none; undefined when the writer did not look. */
  stack?: StackPosition | null;
}

export type StoredPullRequest = StoredRecord<PullRequestRecord, Group>;

const GROUPS = ["core", "checks", "mergeability", "reviews", "comments", "stack"] as const;
type Group = (typeof GROUPS)[number];

/** What `gh pr list` and `gh pr view` are asked for, so either fills every group. */
export const PULL_REQUEST_FIELDS = [
  "id", "number", "title", "url", "body", "state", "isDraft", "author",
  "createdAt", "updatedAt", "additions", "deletions", "changedFiles",
  "baseRefName", "headRefName", "headRefOid", "closingIssuesReferences",
  "statusCheckRollup", "mergeable", "mergeStateStatus",
  "reviews", "latestReviews", "reviewRequests", "reviewDecision", "comments",
].join(",");

// ---------------------------------------------------------------------------
// Converting
// ---------------------------------------------------------------------------

function login(author: { login?: unknown } | null | undefined): { login: string } | null {
  return typeof author?.login === "string" ? { login: author.login } : null;
}

function review(entry: {
  id?: string;
  state?: string;
  author?: { login?: string } | null;
  body?: string | null;
  submittedAt?: string | null;
  comments?: { totalCount?: number } | null;
}): PullRequestReview {
  return {
    ...(entry.id ? { id: entry.id } : {}),
    state: entry.state ?? "",
    author: login(entry.author),
    ...(entry.body !== undefined ? { body: entry.body } : {}),
    ...(entry.submittedAt !== undefined ? { submittedAt: entry.submittedAt } : {}),
    ...(typeof entry.comments?.totalCount === "number" ? { commentsCount: entry.comments.totalCount } : {}),
  };
}

/** A `gh pr list` or `gh pr view` answer, asked for PULL_REQUEST_FIELDS. */
export function recordFromGh(repo: string, pr: ListedPullRequest): PullRequestRecord {
  return {
    repo,
    number: pr.number,
    core: {
      ...(pr.id ? { id: pr.id } : {}),
      title: pr.title,
      url: pr.url,
      body: pr.body ?? "",
      ...(pr.state ? { state: pr.state } : {}),
      isDraft: pr.isDraft === true,
      author: login(pr.author),
      createdAt: pr.createdAt,
      updatedAt: pr.updatedAt,
      additions: pr.additions,
      deletions: pr.deletions,
      changedFiles: pr.changedFiles,
      baseRefName: pr.baseRefName,
      headRefName: pr.headRefName,
      headRefOid: pr.headRefOid,
      closingIssuesReferences: pr.closingIssuesReferences ?? [],
    },
    checks: { headRefOid: pr.headRefOid, statusCheckRollup: pr.statusCheckRollup ?? [] },
    mergeability: { mergeable: pr.mergeable ?? "UNKNOWN", mergeStateStatus: pr.mergeStateStatus },
    reviews: {
      reviews: (pr.reviews ?? []).map(review),
      latestReviews: (pr.latestReviews ?? []).map(review),
      reviewRequests: pr.reviewRequests ?? [],
      reviewDecision: pr.reviewDecision ?? null,
    },
    comments: {
      totalCount: pr.comments?.length ?? 0,
      comments: (pr.comments ?? []).map((comment) => ({ author: login(comment.author), createdAt: comment.createdAt })),
    },
  };
}

/** The record in `gh pr list --json`'s shape, which the Pull requests page and the banner read. Null without its core. */
export function ghJsonOf(record: PullRequestRecord): ListedPullRequest | null {
  const { core } = record;
  if (!core) return null;
  return {
    ...(core.id ? { id: core.id } : {}),
    number: record.number,
    title: core.title,
    url: core.url,
    body: core.body,
    state: core.state,
    author: core.author,
    isDraft: core.isDraft,
    createdAt: core.createdAt,
    updatedAt: core.updatedAt,
    additions: core.additions,
    deletions: core.deletions,
    changedFiles: core.changedFiles,
    baseRefName: core.baseRefName,
    headRefName: core.headRefName,
    headRefOid: core.headRefOid,
    closingIssuesReferences: core.closingIssuesReferences,
    mergeable: record.mergeability?.mergeable ?? "UNKNOWN",
    mergeStateStatus: record.mergeability?.mergeStateStatus ?? "UNKNOWN",
    statusCheckRollup: (record.checks?.statusCheckRollup ?? []) as ListedPullRequest["statusCheckRollup"],
    reviews: record.reviews?.reviews ?? [],
    latestReviews: record.reviews?.latestReviews ?? [],
    reviewRequests: record.reviews?.reviewRequests ?? [],
    reviewDecision: record.reviews?.reviewDecision ?? null,
    comments: record.comments?.comments ?? [],
  };
}

function present<T>(nodes: ReadonlyArray<T | null | undefined> | null | undefined): T[] {
  return (nodes ?? []).filter((node): node is T => node !== null && node !== undefined);
}

/** A Reviews search hit. Null for a hit too incomplete to store. */
export function recordFromSearchHit(hit: SearchHit): PullRequestRecord | null {
  const repo = hit.repository?.nameWithOwner;
  if (!repo || typeof hit.number !== "number" || typeof hit.url !== "string") return null;
  const owner = repo.split("/")[0] ?? "";
  const contexts = hit.commits?.nodes?.at(-1)?.commit?.statusCheckRollup?.contexts;
  return {
    repo,
    number: hit.number,
    core: {
      ...(hit.id ? { id: hit.id } : {}),
      title: hit.title ?? "",
      url: hit.url,
      body: hit.body ?? "",
      ...(hit.state ? { state: hit.state } : {}),
      isDraft: hit.isDraft === true,
      author: login(hit.author),
      createdAt: hit.createdAt,
      updatedAt: hit.updatedAt,
      additions: hit.additions,
      deletions: hit.deletions,
      changedFiles: hit.changedFiles,
      baseRefName: hit.baseRefName,
      headRefName: hit.headRefName,
      headRefOid: hit.headRefOid,
      closingIssuesReferences: present(hit.closingIssuesReferences?.nodes),
    },
    checks: {
      headRefOid: hit.headRefOid,
      statusCheckRollup: present(contexts?.nodes),
      counts: {
        checkRun: present(contexts?.checkRunCountsByState),
        statusContext: present(contexts?.statusContextCountsByState),
      },
    },
    mergeability: { mergeable: hit.mergeable ?? "UNKNOWN", mergeStateStatus: hit.mergeStateStatus },
    reviews: {
      reviews: present(hit.reviews?.nodes).map(review),
      latestReviews: present(hit.latestReviews?.nodes).map(review),
      reviewRequests: present(hit.reviewRequests?.nodes).flatMap((request): PullRequestReviews["reviewRequests"] => {
        const reviewer = request.requestedReviewer;
        if (!reviewer) return [];
        if (reviewer.login) return [{ __typename: "User", login: reviewer.login }];
        const slug = reviewer.combinedSlug ?? (reviewer.slug ? `${owner}/${reviewer.slug}` : null);
        return slug ? [{ __typename: "Team", slug }] : [];
      }),
      reviewDecision: hit.reviewDecision ?? null,
    },
    comments: {
      totalCount: hit.comments?.totalCount ?? 0,
      comments: present(hit.comments?.nodes).map((comment) => ({
        author: login(comment.author),
        createdAt: comment.createdAt,
      })),
    },
  };
}

/** Counts by state from the listed checks, for a record written without GitHub's own counts. */
function countsOf(rollup: readonly RollupEntry[]): { checkRun: RawStateCount[]; statusContext: RawStateCount[] } {
  const tally = (entries: string[]) => {
    const counts = new Map<string, number>();
    for (const state of entries) counts.set(state, (counts.get(state) ?? 0) + 1);
    return [...counts].map(([state, count]) => ({ state, count }));
  };
  const runs: string[] = [];
  const contexts: string[] = [];
  for (const entry of rollup) {
    if (entry.__typename === "StatusContext" || (entry.context && !entry.name)) {
      contexts.push((entry.state ?? "PENDING").toUpperCase());
    } else {
      runs.push(((entry.status ?? "").toUpperCase() === "COMPLETED" ? entry.conclusion : entry.status)?.toUpperCase() ?? "PENDING");
    }
  }
  return { checkRun: tally(runs), statusContext: tally(contexts) };
}

/** The record as a Reviews search hit, with the timeline only that page reads. Null without its core. */
export function searchHitOf(
  record: PullRequestRecord,
  timeline: RawReviewRequestedEvent[],
): SearchHit | null {
  const { core } = record;
  if (!core) return null;
  const rollup = record.checks?.statusCheckRollup ?? [];
  const counts = record.checks?.counts ?? countsOf(rollup);
  return {
    ...(core.id ? { id: core.id } : {}),
    number: record.number,
    title: core.title,
    url: core.url,
    isDraft: core.isDraft,
    mergeable: record.mergeability?.mergeable ?? "UNKNOWN",
    mergeStateStatus: record.mergeability?.mergeStateStatus,
    createdAt: core.createdAt,
    updatedAt: core.updatedAt,
    additions: core.additions,
    deletions: core.deletions,
    changedFiles: core.changedFiles,
    baseRefName: core.baseRefName,
    headRefName: core.headRefName,
    headRefOid: core.headRefOid,
    repository: { nameWithOwner: record.repo },
    author: core.author,
    state: core.state,
    body: core.body,
    closingIssuesReferences: { nodes: core.closingIssuesReferences },
    reviewDecision: record.reviews?.reviewDecision ?? null,
    comments: { totalCount: record.comments?.totalCount ?? 0, nodes: record.comments?.comments ?? [] },
    reviews: {
      nodes: (record.reviews?.reviews ?? []).map((entry) => ({
        ...(entry.id ? { id: entry.id } : {}),
        state: entry.state,
        submittedAt: entry.submittedAt ?? null,
        author: entry.author,
        body: entry.body ?? null,
        comments: { totalCount: entry.commentsCount ?? 0 },
      })),
    },
    latestReviews: { nodes: record.reviews?.latestReviews ?? [] },
    reviewRequests: {
      nodes: (record.reviews?.reviewRequests ?? []).map((request) =>
        request.login
          ? { requestedReviewer: { login: request.login } }
          : {
              requestedReviewer: {
                slug: (request.slug ?? request.name ?? "").split("/").at(-1),
                combinedSlug: request.slug,
              },
            },
      ),
    },
    timelineItems: { nodes: timeline },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              contexts: {
                checkRunCountsByState: counts.checkRun,
                statusContextCountsByState: counts.statusContext,
                nodes: rollup,
              },
            },
          },
        },
      ],
    },
  };
}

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

// ---------------------------------------------------------------------------
// Storing
// ---------------------------------------------------------------------------

interface StatementLike {
  run(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
}

export { KEEP_UNLISTED_MS, isNewer, mergeCore, type DatabaseLike, type ListMember } from "./record-table.js";

export type ListName = "authored" | "review-requested" | "dashboard";

export interface PullRequestTable extends RecordTable<PullRequestRecord, Group, ListName> {
  /** Writes what bb's PR status reports: its mergeability. */
  writeMergeability(repo: string, number: number, mergeability: PullRequestMergeability, at: number): void;
}

export function createPullRequestTable(db: DatabaseLike): PullRequestTable {
  const table = createRecordTable<PullRequestRecord, Group, ListName>(db, {
    table: "pull_requests",
    lists: "pull_request_lists",
    groups: GROUPS,
  });
  return {
    ...table,
    writeMergeability(repo, number, mergeability, at) {
      table.write([{ repo, number, mergeability }], at);
    },
  };
}
