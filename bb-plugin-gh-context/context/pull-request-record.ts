import type { RollupEntry, StackPosition } from "@danielb/gh-shared/gh";
import type { RawPullRequest as ListedPullRequest } from "../pull-requests/types.js";
import type {
  RawPullRequest as SearchHit,
  RawReviewRequestedEvent,
  RawStateCount,
} from "../reviews/types.js";
import type { GhStack } from "./gh.js";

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

export interface StoredPullRequest extends PullRequestRecord {
  /** When each group was fetched, absent for a group never written. */
  fetchedAt: Partial<Record<Group, number>>;
}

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
  state?: string;
  author?: { login?: string } | null;
  body?: string | null;
  submittedAt?: string | null;
  comments?: { totalCount?: number } | null;
}): PullRequestReview {
  return {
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

export interface DatabaseLike {
  prepare(sql: string): StatementLike;
  transaction<T extends (...args: never[]) => unknown>(fn: T): T;
}

/** A pull request on one of the pages' lists, with what only that page reads. */
export interface ListMember<Extra> {
  repo: string;
  number: number;
  extra: Extra;
}

export type ListName = "authored" | "review-requested" | "dashboard";

export interface PullRequestTable {
  /** Writes every group each record carries, as fetched at `at`. */
  write(records: readonly PullRequestRecord[], at: number): void;
  /** Writes what bb's PR status reports: its mergeability. */
  writeMergeability(repo: string, number: number, mergeability: PullRequestMergeability, at: number): void;
  get(repo: string, number: number): StoredPullRequest | null;
  /**
   * Replaces a list's members, except those in `keepRepos`, whose fetch
   * failed, so a partial sweep never blanks them.
   */
  replaceList<Extra>(list: ListName, members: readonly ListMember<Extra>[], keepRepos?: readonly string[]): void;
  /** Adds members to a list, keeping the ones it has. */
  addToList<Extra>(list: ListName, members: readonly ListMember<Extra>[]): void;
  /** A list's members, each with its record; a member whose record is missing is left out. */
  readList<Extra>(list: ListName): Array<{ member: ListMember<Extra>; record: StoredPullRequest }>;
}

/**
 * How long a record not on any list is kept: long enough for the banner of a
 * thread on that pull request to draw from it again.
 */
export const KEEP_UNLISTED_MS = 24 * 60 * 60_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Two answers about a pull request's core fields, merged: every field
 * `newer` has replaces the one in `older`, and a field only `older` has is
 * kept. An object field, such as the author, is merged the same way, so a
 * writer that does not ask for a bot's `__typename` keeps the one another
 * writer saved. A null is a value, not a deletion.
 */
export function mergeCore(older: PullRequestCore, newer: PullRequestCore): PullRequestCore {
  const merged: Record<string, unknown> = { ...older };
  for (const [key, value] of Object.entries(newer)) {
    if (value === undefined) continue;
    const before = merged[key];
    merged[key] = isPlainObject(before) && isPlainObject(value) ? { ...before, ...value } : value;
  }
  return merged as unknown as PullRequestCore;
}

/**
 * Whether an answer about a pull request's core is newer than the stored one:
 * by GitHub's own update time when both have one and they differ, since a
 * record fetched late can still describe the pull request as it was earlier,
 * and otherwise by when each was fetched.
 */
export function isNewer(incoming: PullRequestCore, incomingAt: number, stored: PullRequestCore, storedAt: number): boolean {
  const a = incoming.updatedAt;
  const b = stored.updatedAt;
  if (a && b && a !== b) return Date.parse(a) > Date.parse(b);
  return incomingAt >= storedAt;
}

function columns(group: Group): [string, string] {
  return [group, `${group}_at`];
}

export function createPullRequestTable(db: DatabaseLike): PullRequestTable {
  const groupColumns = GROUPS.flatMap(columns);
  const upsert = db.prepare(
    `INSERT INTO pull_requests (repo, number, ${groupColumns.join(", ")})
     VALUES (?, ?, ${groupColumns.map(() => "?").join(", ")})
     ON CONFLICT (repo, number) DO UPDATE SET
     ${GROUPS.map((group) => {
       const [value, at] = columns(group);
       // The core is merged before it is written; see mergeCore.
       if (group === "core") {
         return `core = COALESCE(excluded.core, core), core_at = COALESCE(excluded.core_at, core_at)`;
       }
       const newer = `excluded.${at} >= COALESCE(${at}, 0)`;
       return `${value} = CASE WHEN ${newer} THEN excluded.${value} ELSE ${value} END,
       ${at} = CASE WHEN ${newer} THEN excluded.${at} ELSE ${at} END`;
     }).join(",\n")}`,
  );
  const select = db.prepare(`SELECT * FROM pull_requests WHERE repo = ? AND number = ?`);
  const selectCore = db.prepare(`SELECT core, core_at FROM pull_requests WHERE repo = ? AND number = ?`);
  const latest = GROUPS.map((group) => `COALESCE(${group}_at, 0)`).join(", ");
  const prune = db.prepare(
    `DELETE FROM pull_requests
     WHERE MAX(${latest}) < ?
       AND NOT EXISTS (
         SELECT 1 FROM pull_request_lists AS l
         WHERE lower(l.repo) = pull_requests.repo AND l.number = pull_requests.number
       )`,
  );
  const deleteList = db.prepare(`DELETE FROM pull_request_lists WHERE list = ?`);
  const deleteListRepo = db.prepare(`DELETE FROM pull_request_lists WHERE list = ? AND lower(repo) = ?`);
  const selectListRepos = db.prepare(`SELECT DISTINCT repo FROM pull_request_lists WHERE list = ?`);
  const addMember = db.prepare(
    `INSERT OR IGNORE INTO pull_request_lists (list, repo, number, extra) VALUES (?, ?, ?, ?)`,
  );
  const insertMember = db.prepare(
    `INSERT OR REPLACE INTO pull_request_lists (list, repo, number, extra) VALUES (?, ?, ?, ?)`,
  );
  const selectList = db.prepare(
    `SELECT l.repo AS member_repo, l.extra AS extra, p.*
     FROM pull_request_lists AS l
     JOIN pull_requests AS p ON p.repo = lower(l.repo) AND p.number = l.number
     WHERE l.list = ?`,
  );

  function parse(row: Record<string, unknown>, repo: string): StoredPullRequest {
    const stored: StoredPullRequest = { repo, number: row.number as number, fetchedAt: {} };
    for (const group of GROUPS) {
      const [value, at] = columns(group);
      if (typeof row[at] !== "number") continue;
      stored.fetchedAt[group] = row[at] as number;
      (stored as unknown as Record<string, unknown>)[group] = JSON.parse(row[value] as string);
    }
    return stored;
  }

  const writeAll = db.transaction(((records: readonly PullRequestRecord[], at: number) => {
    for (const record of records) {
      const repo = record.repo.toLowerCase();
      const values = GROUPS.flatMap((group) => {
        const value = record[group];
        if (value === undefined) return [null, null];
        if (group !== "core") return [JSON.stringify(value), at];
        const stored = selectCore.get(repo, record.number) as { core: string | null; core_at: number | null } | undefined;
        if (!stored?.core) return [JSON.stringify(value), at];
        const before = JSON.parse(stored.core) as PullRequestCore;
        const newer = isNewer(value as PullRequestCore, at, before, stored.core_at ?? 0);
        return newer
          ? [JSON.stringify(mergeCore(before, value as PullRequestCore)), at]
          : [JSON.stringify(mergeCore(value as PullRequestCore, before)), stored.core_at];
      });
      upsert.run(repo, record.number, ...values);
    }
    prune.run(at - KEEP_UNLISTED_MS);
  }) as (records: readonly PullRequestRecord[], at: number) => void);

  const replace = db.transaction(((
    list: ListName,
    members: readonly ListMember<unknown>[],
    keepRepos: readonly string[],
  ) => {
    const keep = new Set(keepRepos.map((repo) => repo.toLowerCase()));
    if (keep.size === 0) deleteList.run(list);
    else {
      for (const { repo } of selectListRepos.all(list) as Array<{ repo: string }>) {
        if (!keep.has(repo.toLowerCase())) deleteListRepo.run(list, repo.toLowerCase());
      }
    }
    for (const member of members) {
      insertMember.run(list, member.repo, member.number, JSON.stringify(member.extra ?? null));
    }
  }) as (list: ListName, members: readonly ListMember<unknown>[], keepRepos: readonly string[]) => void);

  return {
    write(records, at) {
      writeAll(records, at);
    },
    writeMergeability(repo, number, mergeability, at) {
      writeAll([{ repo, number, mergeability }], at);
    },
    get(repo, number) {
      const row = select.get(repo.toLowerCase(), number) as Record<string, unknown> | undefined;
      return row ? parse(row, repo) : null;
    },
    replaceList(list, members, keepRepos = []) {
      replace(list, members, keepRepos);
    },
    addToList(list, members) {
      for (const member of members) {
        addMember.run(list, member.repo, member.number, JSON.stringify(member.extra ?? null));
      }
    },
    readList<Extra>(list: ListName) {
      return (selectList.all(list) as Array<Record<string, unknown>>).map((row) => ({
        member: {
          repo: row.member_repo as string,
          number: row.number as number,
          extra: JSON.parse(row.extra as string) as Extra,
        },
        record: parse(row, row.member_repo as string),
      }));
    },
  };
}
