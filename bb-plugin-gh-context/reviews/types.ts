import type { ListMember, PullRequestRecord } from "../context/pull-request-record.js";
import type { CheckEntry, CheckOutcome, RollupEntry } from "@danielb/gh-shared/gh";
import type { ChecksSummary, ReviewState as ReviewerState } from "sweep-ui/pull-request";
import type { StackPosition } from "@danielb/gh-shared/gh";

export type { CheckEntry, CheckOutcome, ChecksSummary, ReviewerState };

/**
 * A review request is not a defect, so this plugin has no equivalent of
 * pr-sweep's severity-ordered flag list. Every row is simply waiting on you;
 * what varies is how long, and whether you have looked at it before.
 */
export type ReviewState = "first-look" | "re-review";

export type RowGroup = "needs-review" | "draft";

export interface ChangeSize {
  additions: number;
  deletions: number;
  changedFiles: number;
}

/**
 * Someone else on the pull request and where their review stands. The viewer
 * is never one: every row is already waiting on them.
 */
export interface RowReviewer {
  /** A user's login, or a team's `org/team` slug. */
  login: string;
  state: ReviewerState;
  team: boolean;
}

/** Coarse buckets, so a glance can find the small one to clear now. */
export type SizeBucket = "xs" | "s" | "m" | "l" | "xl";

export interface ClassifiedRow {
  repo: string;
  number: number;
  title: string;
  url: string;
  /** The PR author. Unlike pr-sweep, this is never you. */
  author: string;
  isDraft: boolean;
  /**
   * True when it conflicts with its base branch. False while GitHub has not
   * worked that out yet. Optional, as `comments` is, for rows stored before
   * the sweep read it.
   */
  conflicted?: boolean;
  state: ReviewState;
  /**
   * When the review landed in your queue, in epoch ms. Resolved from the
   * ReviewRequestedEvent timeline rather than the PR's own timestamps: a PR
   * opened in January and assigned to you today has been yours for a day, and
   * `updatedAt` moves on every unrelated comment.
   */
  requestedAt: number;
  /** Your most recent submitted review, or null if you have never reviewed it. */
  lastReviewedAt: number | null;
  /**
   * Everyone whose review is still outstanding, you included and listed first.
   *
   * Your own entry is the literal "you" rather than your login: every row in
   * this panel is a request of you, so repeating the same login down the whole
   * column carries no information, while "you, platform" versus "platform"
   * answers the question the column exists for — is this mine alone, or could a
   * teammate take it?
   */
  requestedReviewers: string[];
  size: ChangeSize;
  /**
   * How many general comments the pull request has, for "N new". Optional
   * because rows stored before the field existed lack it until the next sweep.
   */
  comments?: number;
  /**
   * How many inline comments the pull request has, resolved threads included.
   * Drawn with `comments` as the row's comment count, but left out of "N new".
   * Optional for the same reason.
   */
  inlineComments?: number;
  /**
   * The head commit's checks. Optional, as `comments` is, for rows stored
   * before the sweep read them; the listing reads a missing one as no checks.
   */
  checks?: ChecksSummary;
  /** Every check on the head commit, the latest run of each, for the checks menu. Optional for the same reason. */
  checkList?: CheckEntry[];
  /** The other reviewers, requested or having reviewed. Optional for the same reason. */
  reviewers?: RowReviewer[];
  /** Where it sits in a stack of pull requests, or null when it is in none. Optional for the same reason. */
  stack?: StackPosition | null;
  /**
   * The branch it merges into, which a thread for it diffs against. Optional
   * for the same reason; a thread for a row without it diffs against bb's
   * default.
   */
  baseRefName?: string;
  /** Its own branch, for bringing a stale local copy up to date. Optional for the same reason. */
  headRefName?: string;
}

export interface SweepResult {
  rows: ClassifiedRow[];
  /** Repositories dropped from the results: no project here matches them. */
  skippedRepos: string[];
  truncated: boolean;
  sweptAt: number;
  /** Every pull request found, for the shared table. */
  records?: PullRequestRecord[];
  /** The review-request timeline of each row, which only this page reads. */
  extras?: Array<ListMember<ReviewRequestedExtra>>;
}

export interface ReviewRequestedExtra {
  viewer: string;
  timeline: RawReviewRequestedEvent[];
}

// ---------------------------------------------------------------------------
// The subset of the GraphQL response this plugin reads.
// ---------------------------------------------------------------------------

export interface RawReviewRequestedEvent {
  createdAt?: string;
  requestedReviewer?: { login?: string; slug?: string } | null;
}

export interface RawReviewRequest {
  /** A team's `combinedSlug` is `org/team`, as the banner names it. */
  requestedReviewer?: { login?: string; slug?: string; combinedSlug?: string } | null;
}

export interface RawReview {
  state?: string;
  body?: string | null;
  submittedAt?: string | null;
  author?: { login?: string } | null;
  /** The inline comments the review posted, replies included. */
  comments?: { totalCount?: number } | null;
}

export interface RawStateCount {
  state?: string;
  count?: number;
}

/**
 * The head commit's checks. The counts come from GitHub and cover every check
 * whatever the page size; `nodes` lists the first 100, for the checks menu.
 */
export interface RawStatusCheckRollup {
  state?: string;
  contexts?: {
    checkRunCountsByState?: Array<RawStateCount | null> | null;
    statusContextCountsByState?: Array<RawStateCount | null> | null;
    nodes?: Array<RollupEntry | null> | null;
  } | null;
}

export interface RawPullRequest {
  /** The GraphQL node id. */
  id?: string;
  number?: number;
  title?: string;
  url?: string;
  isDraft?: boolean;
  /** MERGEABLE, CONFLICTING, or UNKNOWN while GitHub is still working it out. */
  mergeable?: string;
  mergeStateStatus?: string;
  createdAt?: string;
  updatedAt?: string;
  headRefOid?: string;
  reviewDecision?: string | null;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  baseRefName?: string;
  headRefName?: string;
  repository?: { nameWithOwner?: string } | null;
  author?: { login?: string } | null;
  /** OPEN for every search hit; asked for so the banner can read the row. */
  state?: string;
  body?: string;
  closingIssuesReferences?: {
    nodes?: Array<{ number?: number; repository?: { name?: string; owner?: { login?: string } } } | null> | null;
  } | null;
  comments?: {
    totalCount?: number;
    nodes?: Array<{ author?: { login?: string } | null; createdAt?: string } | null> | null;
  } | null;
  reviews?: { nodes?: Array<RawReview | null> | null } | null;
  /** Each reviewer's newest review, as GitHub settles it. */
  latestReviews?: { nodes?: Array<RawReview | null> | null } | null;
  reviewRequests?: { nodes?: Array<RawReviewRequest | null> | null } | null;
  timelineItems?: { nodes?: Array<RawReviewRequestedEvent | null> | null } | null;
  commits?: {
    nodes?: Array<{ commit?: { statusCheckRollup?: RawStatusCheckRollup | null } | null } | null> | null;
  } | null;
}

export interface RawSearchResponse {
  data?: {
    viewer?: { login?: string } | null;
    search?: { nodes?: Array<RawPullRequest | null> | null } | null;
  } | null;
}

/**
 * Change-size thresholds, measured on lines touched rather than files, because
 * a one-line edit across nine files is still a one-line review.
 */
export function sizeBucket(size: ChangeSize): SizeBucket {
  const lines = size.additions + size.deletions;
  if (lines < 10) return "xs";
  if (lines < 50) return "s";
  if (lines < 250) return "m";
  if (lines < 1000) return "l";
  return "xl";
}

/** Whole days since the review was requested, floored. Same-day reads as 0. */
export function ageInDays(requestedAt: number, now: number): number {
  return Math.max(0, Math.floor((now - requestedAt) / 86_400_000));
}

export function groupForRow(row: Pick<ClassifiedRow, "isDraft">): RowGroup {
  return row.isDraft ? "draft" : "needs-review";
}
