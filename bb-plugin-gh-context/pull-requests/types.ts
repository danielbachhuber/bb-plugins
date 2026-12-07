import type { ListMember, PullRequestRecord } from "../context/pull-request-record.js";
import type { StackPosition } from "@danielb/gh-shared/gh";
import type { CheckEntry, CheckOutcome } from "@danielb/gh-shared/gh";
import type { ChecksSummary } from "sweep-ui/pull-request";

/** Ordered worst-first. Index in this array IS the severity rank. */
export const FLAG_SEVERITY = [
  "conflict",
  "ci-failing",
  "feedback",
  "merge-blocked",
  "mergeable-unknown",
  "ci-cancelled",
  "ci-absent",
  "no-reviewer",
  "ci-pending",
  "merge-ready",
] as const;

export type Flag = (typeof FLAG_SEVERITY)[number];

export type RowGroup = "needs-action" | "ready-to-merge" | "clean";

export function groupForFlags(flags: readonly Flag[]): RowGroup {
  if (flags.includes("merge-ready")) return "ready-to-merge";
  return flags.length > 0 ? "needs-action" : "clean";
}

// Shared with Review Sweep, which draws the same checks badge.
export type { CheckEntry, CheckOutcome, ChecksSummary };

/** An unanswered inline review thread, as the row shows it. */
export interface UnansweredComment {
  /** Who opened the thread, or wrote the reply waiting on you when you opened it. */
  author: string;
  avatarUrl: string;
  path: string;
  /** The line on the current diff, or where it was before the code changed. */
  line: number | null;
  /** The first sentence or two, as plain text. */
  excerpt: string;
  /** The whole comment, as the Markdown it was written in. */
  body?: string;
  url: string;
}

/** A reviewer's written review, as the row shows it. */
export interface ReviewNote {
  author: string;
  avatarUrl: string;
  /** The first sentence or two, as plain text. */
  excerpt: string;
  /** The whole review body, as the Markdown it was written in. */
  body?: string;
  /** The review on GitHub, or the pull request when its id can't be read. */
  url: string;
}

export interface ClassifiedRow {
  repo: string;
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  flags: Flag[];
  group: RowGroup;
  checks: ChecksSummary;
  /** Logins with a standing APPROVED review. */
  approvedBy: string[];
  /** Logins who ever commented, author's own replies dropped, deduplicated. */
  commentedBy: string[];
  /** Requested reviewers still outstanding: user logins and team slugs. */
  waitingOn: string[];
  /**
   * The last person to comment, when that is not the pull request's author.
   * A general comment is invisible to reviewDecision and to latestReviews, so
   * an approved pull request can carry an unanswered question and still read
   * as ready to merge.
   */
  lastCommentBy: string | null;
  /**
   * Unresolved inline review threads. Invisible to every field `gh pr list`
   * can return, and the reason an approved pull request can still have
   * comments to address.
   */
  unresolvedThreads: number;
  /** Of those, how many sit on code that has since changed. */
  outdatedThreads: number;
  /**
   * Of those, how many you answered last, which counts as answered. Absent
   * on a row stored before the sweep read replies.
   */
  repliedThreads?: number;
  /**
   * Who is waiting on a reply: the last commenter on each unanswered thread,
   * most threads first. Absent on a row stored before the sweep read it.
   */
  unansweredBy?: string[];
  /**
   * Inline review comments, resolved threads included. Absent on a row
   * stored before the sweep read it.
   */
  inlineComments?: number;
  /**
   * The unanswered threads, each as a short excerpt, at most ten. Absent on
   * a row stored before the sweep read them.
   */
  unansweredComments?: UnansweredComment[];
  /**
   * The written reviews that still count as notes, one per reviewer in
   * `notedBy`, each as a short excerpt.
   */
  reviewNotes?: ReviewNote[];
  /**
   * Where it sits in its stack on GitHub, or null when it is in none. Absent on a row stored before the sweep read it.
   */
  stack?: StackPosition | null;
  /**
   * Reviewers whose latest review carries a written body.
   *
   * Invisible to every other signal: an approval with three paragraphs of
   * caveats is APPROVED, has no unresolved inline thread, and adds no issue
   * comment, so it reads as unqualified agreement.
   */
  notedBy: string[];
  /** Answered and re-requested: the ball is in the reviewer's court. */
  awaitingReReview: boolean;
  /**
   * When GitHub last saw activity, in milliseconds. Optional because rows
   * stored before the field existed lack it until the next sweep.
   */
  updatedAt?: number;
  /** How many general comments the pull request has, for "N new". Optional for the same reason. */
  commentsCount?: number;
  /**
   * Whether the newest general comment is the author's own. The sweep then
   * marks the comments seen, so your own reply never reads as "1 new".
   */
  newestCommentIsMine?: boolean;
  /** Logins whose latest review requested changes. Optional for the same reason. */
  changesRequestedBy?: string[];
  /** Lines added and removed, and the branch it merges into. Optional for the same reason. */
  additions?: number;
  deletions?: number;
  baseRefName?: string;
  /**
   * The commit at the head of the branch, and the names of the checks failing
   * on it. Together they are what a dismissal of the failing checks is
   * recorded against, so a new push or a different failure brings the flag
   * back. Optional for the same reason.
   */
  headSha?: string;
  failingChecks?: string[];
  /**
   * Every check on the head commit, the latest run of each, for the menu the
   * checks count opens. Optional for the same reason.
   */
  checkList?: CheckEntry[];
  /**
   * The failing checks you dismissed, set when the row is read rather than by
   * the sweep. Their "ci-failing" flag is gone from `flags` while this is set.
   */
  dismissedChecks?: string[];
}

/** The subset of `gh pr list --json` output this plugin reads. */
export interface RawPullRequest {
  /** The GraphQL node id. */
  id?: string;
  number: number;
  title: string;
  url: string;
  author: { login: string } | null;
  isDraft: boolean;
  mergeable: string;
  mergeStateStatus: string;
  reviewRequests: Array<{ __typename?: string; login?: string; slug?: string; name?: string }>;
  latestReviews: Array<{
    state: string;
    author?: { login: string } | null;
    /** An approval can carry paragraphs of caveats here. See `reviewNotes`. */
    body?: string | null;
    submittedAt?: string | null;
  }>;
  reviews: Array<{
    /** The review's node id, which holds the number its GitHub link uses. */
    id?: string;
    state: string;
    author?: { login: string } | null;
    body?: string | null;
    submittedAt?: string | null;
  }>;
  reviewDecision: string | null;
  comments?: Array<{ author?: { login: string } | null; createdAt?: string }> | null;
  updatedAt?: string;
  additions?: number;
  deletions?: number;
  baseRefName?: string;
  headRefOid?: string;
  headRefName?: string;
  createdAt?: string;
  changedFiles?: number;
  body?: string;
  /** OPEN, CLOSED, or MERGED. */
  state?: string;
  closingIssuesReferences?: Array<{ number?: number; repository?: { name?: string; owner?: { login?: string } } }>;
  statusCheckRollup: Array<{
    __typename?: string;
    name?: string;
    /** StatusContext names itself here rather than in `name`. */
    context?: string;
    status?: string;
    conclusion?: string | null;
    state?: string;
    /** Which run of a re-run check this is. See `latestChecks`. */
    startedAt?: string | null;
    /** When it finished, for the checks menu's durations. */
    completedAt?: string | null;
    workflowName?: string;
    /** A CheckRun's details page. */
    detailsUrl?: string;
    /** A StatusContext's details page. */
    targetUrl?: string;
  }> | null;
}

export interface SweepResult {
  rows: ClassifiedRow[];
  repos: string[];
  failedRepos: string[];
  /** Each failed repository's error, as `gh` reported it. */
  failureReasons?: Record<string, string>;
  /** Repositories discovered but not swept, because no project here matches. */
  skippedRepos: string[];
  truncated: boolean;
  sweptAt: number;
  /** Why the stack lookup failed, or null when it worked. */
  stacksError?: string | null;
  /** Every pull request swept, for the shared table. */
  records?: PullRequestRecord[];
  /** What only this page reads about each row, stored on its list. */
  extras?: Array<ListMember<AuthoredExtra>>;
}

/** What the Pull requests page keeps about a row beyond its pull request's record. */
export interface AuthoredExtra {
  unresolvedThreads: number;
  outdatedThreads: number;
  repliedThreads: number;
  unansweredBy: string[];
  inlineComments?: number;
  unansweredComments?: UnansweredComment[];
  /** Whether the row's repository runs checks at all; see repoRunsChecks. */
  repoHasChecks: boolean;
  reviewerOptional: boolean;
}
