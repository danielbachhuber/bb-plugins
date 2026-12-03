import { fetchStacks, stackKey } from "@danielb/gh-shared/gh";
import { fetchThreadCounts, threadKey } from "./threads.js";
import {
  GhUnavailableError,
  REPO_SLUG_PATTERN,
  createGhRunner,
  type GhRunner,
} from "@danielb/gh-shared/gh";

// Re-exported so this plugin's own modules keep importing from one place.
export { GhUnavailableError, REPO_SLUG_PATTERN, createGhRunner };
export type { GhRunner };

import { classify } from "./classify.js";
import type { ClassifiedRow, RawPullRequest, SweepResult } from "./types.js";
import { parsePullRequest, type PullRequestJson } from "../context/gh.js";
import { toGhStack, type Snapshot } from "../context/snapshots.js";


export const PR_LIST_FIELDS = [
  "number", "title", "url", "author", "isDraft", "mergeable", "mergeStateStatus",
  "reviewRequests", "latestReviews", "reviews", "reviewDecision", "statusCheckRollup",
  // Who spoke last: an approved PR whose newest comment is not the author's is
  // usually waiting on a reply, and that is invisible in the review states.
  "comments",
  // How long a pull request has sat with its reviewers, for the stale flag.
  "updatedAt",
  // The row's size and the branch a conflict is with.
  "additions", "deletions", "baseRefName",
  // The commit a dismissal of failing checks is recorded against.
  "headRefOid",
  // The rest of what the banner shows, so it reads these pull requests from
  // the sweep instead of asking gh again: the body and closing references it
  // links issues through, and the state.
  "body", "closingIssuesReferences", "state",
  // The node id the review-thread query looks the pull request up by.
  "id",
].join(",");

const SEARCH_LIMIT = 100;




export async function discoverRepos(
  gh: GhRunner,
): Promise<{ repos: string[]; truncated: boolean }> {
  const raw = await gh.run([
    "search", "prs",
    "--author=@me",
    "--state=open",
    "--limit", String(SEARCH_LIMIT),
    "--json", "repository,number",
  ]);
  const hits = JSON.parse(raw) as Array<{ repository?: { nameWithOwner?: string } }>;
  const repos = new Set<string>();
  for (const hit of hits) {
    const slug = hit.repository?.nameWithOwner;
    if (slug && REPO_SLUG_PATTERN.test(slug)) repos.add(slug);
  }
  return { repos: [...repos].sort(), truncated: hits.length >= SEARCH_LIMIT };
}

export async function fetchRepoPullRequests(
  gh: GhRunner,
  repo: string,
): Promise<RawPullRequest[]> {
  if (!REPO_SLUG_PATTERN.test(repo)) {
    throw new Error(`Invalid repository slug: ${repo}`);
  }

  const raw = await gh.run([
    "pr", "list",
    "--repo", repo,
    "--author", "@me",
    "--state", "open",
    "--limit", "100",
    "--json", PR_LIST_FIELDS,
  ]);
  const prs = JSON.parse(raw) as RawPullRequest[];

  // GitHub computes mergeability lazily, so a first query returns UNKNOWN
  // often. Re-query those rows once; an UNKNOWN that survives stays UNKNOWN
  // and is never reported as clean.
  for (const pr of prs) {
    if (pr.mergeable !== "UNKNOWN") continue;
    try {
      const detail = await gh.run([
        "pr", "view", String(pr.number),
        "--repo", repo,
        "--json", "number,mergeable,mergeStateStatus",
      ]);
      const parsed = JSON.parse(detail) as { mergeable?: string; mergeStateStatus?: string };
      if (parsed.mergeable && parsed.mergeable !== "UNKNOWN") {
        pr.mergeable = parsed.mergeable;
        pr.mergeStateStatus = parsed.mergeStateStatus ?? pr.mergeStateStatus;
      }
    } catch {
      // Leave it UNKNOWN. The classifier flags that as mergeable-unknown.
    }
  }

  return prs;
}

/**
 * Narrows the sweep to the repositories checked out on this machine.
 *
 * Applied before the per-repository fan-out rather than to the finished rows,
 * because the fan-out is the expensive part: one `gh pr list` per repository,
 * plus a `gh pr view` for every pull request whose mergeability came back
 * UNKNOWN. An excluded repository costs nothing.
 */
export interface RepoScope {
  allows(repo: string): boolean;
}

export async function runSweep(
  gh: GhRunner,
  now: () => number,
  scope?: RepoScope,
  /**
   * Whether a repository waives the reviewer requirement. A predicate rather
   * than a list, so the sweep stays ignorant of how the setting is written.
   */
  reviewerOptional?: (repo: string) => boolean,
): Promise<SweepResult> {
  const { repos: discovered, truncated } = await discoverRepos(gh);
  const repos: string[] = [];
  const skippedRepos: string[] = [];
  for (const repo of discovered) {
    (scope && !scope.allows(repo) ? skippedRepos : repos).push(repo);
  }
  const rows: ClassifiedRow[] = [];
  const failedRepos: string[] = [];
  const failureReasons: Record<string, string> = {};
  const ids: string[] = [];
  const snapshots: Snapshot[] = [];

  for (const repo of repos) {
    try {
      const prs = await fetchRepoPullRequests(gh, repo);
      for (const pr of prs) if (pr.id) ids.push(pr.id);
      for (const pr of prs) {
        const pullRequest = parsePullRequest(pr as unknown as PullRequestJson);
        if (pullRequest) snapshots.push({ repo, number: pr.number, pullRequest });
      }
      rows.push(
        ...classify(prs, repo, {
          reviewerOptional: reviewerOptional?.(repo) ?? false,
        }),
      );
    } catch (error) {
      if (error instanceof GhUnavailableError) throw error;
      failedRepos.push(repo);
      failureReasons[repo] = ghFailure(error);
    }
  }

  // One extra call for every hundred rows. A failure here loses a hint, not
  // the sweep, so the rows are returned either way.
  try {
    const counts = await fetchThreadCounts(gh, ids);
    for (const row of rows) {
      const found = counts.get(threadKey(row.repo, row.number));
      if (!found) continue;
      row.unresolvedThreads = found.unresolved;
      row.outdatedThreads = found.outdated;
      row.repliedThreads = found.replied;
      row.unansweredBy = found.unansweredBy;
      row.inlineComments = found.inlineComments;
    }
  } catch {
    // Leave the counts at zero.
  }

  // And one for the stacks: a pull request's base is often not yours, so this
  // reads every open pull request in the swept repositories. A failure costs
  // the stacks, not the sweep, and is reported so the caller can keep the
  // stacks it already had.
  let stacksError: string | null = null;
  try {
    const stacks = await fetchStacks(gh, repos);
    for (const row of rows) row.stack = stacks.get(stackKey(row.repo, row.number)) ?? null;
    for (const snapshot of snapshots) {
      snapshot.stack = toGhStack(stacks.get(stackKey(snapshot.repo, snapshot.number)) ?? null);
    }
  } catch (error) {
    stacksError = ghFailure(error);
  }

  return { rows, repos, failedRepos, failureReasons, skippedRepos, truncated, sweptAt: now(), stacksError, snapshots };
}

/**
 * Gives each row the stack it had in the last stored sweep, for a sweep whose
 * stack lookup failed. A stale stack draws the group as it was a few minutes
 * ago, which is closer to right than drawing every pull request on its own.
 */
export function keepStacks(rows: ClassifiedRow[], previous: readonly ClassifiedRow[]): void {
  const before = new Map(previous.map((row) => [stackKey(row.repo, row.number), row.stack ?? null]));
  for (const row of rows) row.stack = before.get(stackKey(row.repo, row.number)) ?? null;
}

/** A failed gh call in one line: its stderr when it has one, else the message. */
function ghFailure(error: unknown): string {
  const stderr = (error as { stderr?: unknown })?.stderr;
  const text = typeof stderr === "string" && stderr.trim() ? stderr : error instanceof Error ? error.message : String(error);
  return text.trim().split("\n")[0]!.slice(0, 300);
}
