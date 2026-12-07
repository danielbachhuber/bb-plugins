import {
  GhUnavailableError,
  createGhRunner,
  type GhRunner,
} from "@danielb/gh-shared/gh";

// Re-exported so this plugin's own modules keep importing from one place.
export { GhUnavailableError, createGhRunner };
export type { GhRunner };

import { fetchStacks, stackKey } from "@danielb/gh-shared/gh";

import { classify } from "./classify.js";
import type { RawSearchResponse, ReviewRequestedExtra, SweepResult } from "./types.js";
import { recordFromSearchHit, type ListMember, type PullRequestRecord } from "../context/pull-request-record.js";

/**
 * `review-requested:@me`, not `user-review-requested:@me`. The two are not
 * synonyms: the former also matches a request that reached you through a team
 * you belong to, which is how most requests arrive in an org. The narrower
 * qualifier silently drops those.
 */
export const SEARCH_QUERY = "is:pr is:open review-requested:@me archived:false";

/** GitHub's search ceiling for one page. Hitting it is reported, not hidden. */
export const SEARCH_LIMIT = 50;

/**
 * One call for the whole sweep.
 *
 * pr-sweep discovers repositories and then fans out one `gh pr list` per repo,
 * because it needs every check run by name. This plugin needs the head
 * commit's checks and `mergeable`, which the search can return, and the
 * field it needs most — when the review was
 * requested of you — has no `gh pr list --json` equivalent at all. So it asks
 * GraphQL directly and gets an exact timestamp instead of guessing from
 * `updatedAt`, which every unrelated comment bumps.
 */
export const SEARCH_GRAPHQL = `
query($q: String!, $limit: Int!) {
  viewer { login }
  search(query: $q, type: ISSUE, first: $limit) {
    nodes {
      ... on PullRequest {
        id
        number
        title
        url
        isDraft
        mergeable
        mergeStateStatus
        createdAt
        updatedAt
        headRefOid
        reviewDecision
        additions
        deletions
        changedFiles
        baseRefName
        headRefName
        repository { nameWithOwner }
        author { login }
        state
        body
        closingIssuesReferences(first: 10) { nodes { number repository { name owner { login } } } }
        comments(last: 100) { totalCount nodes { author { login } createdAt } }
        reviews(last: 100) {
          nodes { id state submittedAt body author { login } comments { totalCount } }
        }
        latestReviews(first: 100) {
          nodes { state submittedAt body author { login } }
        }
        reviewRequests(first: 20) {
          nodes {
            requestedReviewer {
              ... on User { login }
              ... on Team { slug combinedSlug }
            }
          }
        }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup {
                state
                contexts(first: 100) {
                  checkRunCountsByState { state count }
                  statusContextCountsByState { state count }
                  nodes {
                    __typename
                    ... on CheckRun {
                      name
                      status
                      conclusion
                      startedAt
                      completedAt
                      detailsUrl
                      checkSuite { workflowRun { databaseId workflow { name } } }
                    }
                    ... on StatusContext { context state targetUrl }
                  }
                }
              }
            }
          }
        }
        timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 20) {
          nodes {
            ... on ReviewRequestedEvent {
              createdAt
              requestedReviewer {
                ... on User { login }
                ... on Team { slug }
              }
            }
          }
        }
      }
    }
  }
}`;



/**
 * A GraphQL 200 can still carry errors alongside partial data. A response with
 * no viewer login is unusable — every classification compares against it — so
 * that is the one condition treated as a hard failure.
 */
export function parseSearch(raw: string): { viewer: string; nodes: RawSearchResponse } {
  const parsed = JSON.parse(raw) as RawSearchResponse & { errors?: Array<{ message?: string }> };
  const viewer = parsed.data?.viewer?.login;
  if (!viewer) {
    const detail = parsed.errors?.map((error) => error.message).filter(Boolean).join("; ");
    throw new Error(
      detail ? `GitHub rejected the query: ${detail}` : "GitHub returned no viewer login.",
    );
  }
  return { viewer, nodes: parsed };
}

/**
 * Narrows the sweep to the repositories checked out on this machine.
 *
 * Applied to the finished rows rather than the query: GitHub's search syntax
 * takes `repo:` qualifiers, but one per repository against a 50-result ceiling
 * would trade an honest "there are more" for a silent one.
 */
export interface RepoScope {
  allows(repo: string): boolean;
}

export async function runSweep(
  gh: GhRunner,
  now: () => number,
  scope?: RepoScope,
): Promise<SweepResult> {
  const raw = await gh.run([
    "api",
    "graphql",
    "-f",
    `query=${SEARCH_GRAPHQL}`,
    // -f keeps the query a raw string; -F would type-coerce it. The limit is
    // the one parameter that genuinely has to arrive as an Int.
    "-f",
    `q=${SEARCH_QUERY}`,
    "-F",
    `limit=${SEARCH_LIMIT}`,
  ]);

  const { viewer, nodes } = parseSearch(raw);
  const found = nodes.data?.search?.nodes ?? [];
  const classified = classify(found, viewer);

  const rows = scope ? classified.filter((row) => scope.allows(row.repo)) : classified;
  const skipped = new Set(
    scope ? classified.filter((row) => !scope.allows(row.repo)).map((row) => row.repo) : [],
  );

  // One more call for the whole sweep: a stack's other layers are rarely in
  // this list, so it reads every open pull request in the rows' repositories.
  // A failure loses the chips, not the sweep.
  // Every pull request the search found is saved, and the ones listed get the
  // timeline only this page reads.
  const listed = new Set(rows.map((row) => stackKey(row.repo, row.number)));
  const records: PullRequestRecord[] = [];
  const extras: Array<ListMember<ReviewRequestedExtra>> = [];
  for (const hit of found) {
    const record = hit ? recordFromSearchHit(hit) : null;
    if (!hit || !record || (scope && !scope.allows(record.repo))) continue;
    records.push(record);
    if (!listed.has(stackKey(record.repo, record.number))) continue;
    extras.push({
      repo: record.repo,
      number: record.number,
      extra: { viewer, timeline: (hit.timelineItems?.nodes ?? []).filter((node) => node !== null) },
    });
  }
  try {
    const stacks = await fetchStacks(gh, [...new Set(rows.map((row) => row.repo))].sort());
    for (const row of rows) row.stack = stacks.get(stackKey(row.repo, row.number)) ?? null;
    for (const record of records) record.stack = stacks.get(stackKey(record.repo, record.number)) ?? null;
  } catch {
    // Leave every row out of a stack.
  }

  return {
    rows,
    skippedRepos: [...skipped].sort(),
    // Measured before the filter: the ceiling is GitHub's, and whether this
    // machine holds the checkout has nothing to do with whether it was hit.
    truncated: found.length >= SEARCH_LIMIT,
    sweptAt: now(),
    records,
    extras,
  };
}
