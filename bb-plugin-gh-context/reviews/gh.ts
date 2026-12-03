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
import type { RawPullRequest, RawSearchResponse, SweepResult } from "./types.js";
import { parsePullRequest, type PullRequestJson } from "../context/gh.js";
import { toGhStack, type Snapshot } from "../context/snapshots.js";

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
        number
        title
        url
        isDraft
        mergeable
        createdAt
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
        comments { totalCount }
        reviews(last: 100) {
          nodes { state submittedAt author { login } comments { totalCount } }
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
 * A search hit in the shape `gh pr view --json` gives the banner, so the banner
 * reads it the same way: reviews and requests as flat lists, a team named
 * `org/team`, and the head commit's checks as the rollup's entries.
 */
export function toPullRequestJson(pr: RawPullRequest): PullRequestJson {
  const owner = pr.repository?.nameWithOwner?.split("/")[0] ?? "";
  return {
    title: pr.title,
    url: pr.url,
    body: pr.body,
    state: pr.state,
    isDraft: pr.isDraft,
    author: pr.author ?? null,
    closingIssuesReferences: (pr.closingIssuesReferences?.nodes ?? []).filter((ref) => ref !== null),
    reviews: (pr.reviews?.nodes ?? []).filter((review) => review !== null),
    reviewRequests: (pr.reviewRequests?.nodes ?? []).flatMap((request): Array<{ login?: string; slug?: string }> => {
      const reviewer = request?.requestedReviewer;
      if (!reviewer) return [];
      if (reviewer.combinedSlug) return [{ slug: reviewer.combinedSlug }];
      if (reviewer.slug) return [{ slug: `${owner}/${reviewer.slug}` }];
      return reviewer.login ? [{ login: reviewer.login }] : [];
    }),
    statusCheckRollup:
      (pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? []).filter((entry) => entry !== null),
    mergeable: pr.mergeable,
  };
}

/** The banner's view of each search hit. */
function snapshotsOf(found: readonly (RawPullRequest | null)[]): Snapshot[] {
  const snapshots: Snapshot[] = [];
  for (const pr of found) {
    const repo = pr?.repository?.nameWithOwner;
    if (!pr || !repo || typeof pr.number !== "number") continue;
    const pullRequest = parsePullRequest(toPullRequestJson(pr));
    if (pullRequest) snapshots.push({ repo, number: pr.number, pullRequest });
  }
  return snapshots;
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
  const snapshots = snapshotsOf(found).filter((snapshot) => !scope || scope.allows(snapshot.repo));
  try {
    const stacks = await fetchStacks(gh, [...new Set(rows.map((row) => row.repo))].sort());
    for (const row of rows) row.stack = stacks.get(stackKey(row.repo, row.number)) ?? null;
    for (const snapshot of snapshots) {
      snapshot.stack = toGhStack(stacks.get(stackKey(snapshot.repo, snapshot.number)) ?? null);
    }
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
    snapshots,
  };
}
