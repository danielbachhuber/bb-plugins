import type { GhRunner } from "@danielb/gh-shared/gh";
import {
  PULL_REQUEST_FIELDS,
  ghJsonOf,
  recordFromGh,
  toGhStack,
  type PullRequestRecord,
  type PullRequestTable,
} from "./pull-request-record.js";
import type { RawPullRequest as ListedPullRequest } from "../pull-requests/types.js";
import type { CheckEntry } from "@danielb/gh-shared/gh";
import { checkEntries, summarizeChecks, type Checks, type RollupEntry } from "./checks.js";
import type { MyReview } from "./contract.js";
import type { IssueRef } from "./rules.js";
import { ISSUE_FIELDS, recordFromGhIssue, type IssueCore, type IssueJson, type IssueTable } from "./issue-record.js";

/**
 * The only module that runs `gh`.
 *
 * The banner asks for the same issue and pull request every time it renders
 * and every time something in the thread changes, so answers are cached. A
 * failure is cached too, for less time: an unauthenticated or missing `gh`
 * would otherwise be asked again on every render, and the banner is useful
 * without titles.
 */

export interface GhIssue {
  title: string;
  state: "open" | "closed";
  /** Assignee logins, lowercased. */
  assignees: string[];
}

export interface GhPullRequest {
  title: string;
  url: string;
  body: string;
  state: "open" | "draft" | "closed" | "merged";
  closing: IssueRef[];
  /** The author's login, lowercased; null when GitHub does not say. */
  author: string | null;
  /** Each reviewer's standing review, by lowercased login. */
  latestReviews: Record<string, ReviewVerdict>;
  /** Logins, lowercased, of users whose review request is still outstanding. */
  requestedReviewers: string[];
  /** Everyone asked for a review or who gave one, as the banner shows them. */
  reviewers: Reviewer[];
  checks: Checks;
  /** Every check's latest run, for the checks menu. */
  checkList: CheckEntry[];
  /** True when it conflicts with its base branch; false while GitHub is still working that out. */
  conflicted: boolean;
}

/** A stack of pull requests on GitHub, as `gh stack` links them. */
export interface GhStack {
  /** The stack's own number in its repository: "stack #N" on GitHub. */
  number: number;
  /** This pull request's place, 1 for the one closest to the base branch. */
  position: number;
  size: number;
  /** Every pull request in the stack, bottom first. */
  entries: Array<{ number: number; title: string; url: string; state: "open" | "closed" | "merged" }>;
}

export type ReviewVerdict = "approved" | "changes_requested" | "commented" | "dismissed";
export type ReviewerState = ReviewVerdict | "pending";

export interface Reviewer {
  /** A user's login, or a team's `org/team` slug, as GitHub writes it. */
  login: string;
  team: boolean;
  state: ReviewerState;
  avatarUrl: string;
}

export interface Gh {
  issue(ref: IssueRef): Promise<GhIssue | null>;
  /** The login `gh` is signed in as, lowercased; null when it cannot say. */
  viewer(): Promise<string | null>;
  /**
   * From the shared pull request table while its record is fresh, otherwise
   * from `gh pr view`, which is saved there for every other surface. With
   * `refresh`, asks `gh` whatever the record's age.
   */
  pullRequest(ref: IssueRef, options?: { refresh?: boolean }): Promise<GhPullRequest | null>;
  /**
   * `repo#number` keys, lowercased, of open pull requests waiting on the
   * viewer's review, directly or through a team; null when `gh` cannot say.
   */
  reviewRequested(): Promise<string[] | null>;
  /** The stack the pull request belongs to; null when it is in none, or `gh` cannot say. */
  stack(ref: IssueRef): Promise<GhStack | null>;
}

/**
 * How old a shared record can be and still draw the banner: the sweeps'
 * 5-minute default plus the time a sweep takes.
 */
export const RECORD_MAX_AGE_MS = 6 * 60_000;

const ANSWER_TTL_MS = 5 * 60_000;
const FAILURE_TTL_MS = 60_000;

/** `gh pr view --json`'s shape, which `gh pr list --json` shares. */
export interface PullRequestJson {
  title?: unknown;
  url?: unknown;
  body?: unknown;
  state?: unknown;
  isDraft?: unknown;
  author?: { login?: unknown } | null;
  closingIssuesReferences?: Array<{
    number?: unknown;
    repository?: { name?: unknown; owner?: { login?: unknown } };
  }>;
  reviews?: Array<{ author?: { login?: unknown } | null; state?: unknown; submittedAt?: unknown }>;
  /** A user's `login`, or a team's `org/team` `slug`. */
  reviewRequests?: Array<{ login?: unknown; slug?: unknown }>;
  statusCheckRollup?: RollupEntry[] | null;
  /** MERGEABLE, CONFLICTING, or UNKNOWN. */
  mergeable?: unknown;
}

/** A review that was actually submitted. PENDING reviews are drafts. */
const VERDICTS: Record<string, ReviewVerdict> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
};

/**
 * Each reviewer's newest review, except that a comment does not replace an
 * approval or a request for changes, as on GitHub: commenting after approving
 * leaves the pull request approved.
 */
function latestReviews(reviews: NonNullable<PullRequestJson["reviews"]>): Record<string, ReviewVerdict> {
  const latest: Record<string, ReviewVerdict> = {};
  const ordered = [...reviews].sort((a, b) =>
    String(a.submittedAt ?? "").localeCompare(String(b.submittedAt ?? "")),
  );
  for (const review of ordered) {
    const login = review.author?.login;
    const verdict = VERDICTS[String(review.state ?? "").toUpperCase()];
    if (typeof login !== "string" || !verdict) continue;
    const key = login.toLowerCase();
    if (verdict === "commented" && latest[key] && latest[key] !== "commented") continue;
    latest[key] = verdict;
  }
  return latest;
}

/**
 * Who the pull request's reviewers are and where each stands, in the order
 * they first reviewed, then everyone still waiting to be asked.
 *
 * A reviewer asked again after reviewing is pending, as GitHub shows them.
 * Requests left on a merged or closed pull request are not waiting on anyone,
 * so they drop out. The author is left out: GitHub records their replies to
 * review comments as COMMENTED reviews.
 */
function reviewerList(
  reviews: NonNullable<PullRequestJson["reviews"]>,
  requests: NonNullable<PullRequestJson["reviewRequests"]>,
  author: string | null,
  open: boolean,
): Reviewer[] {
  const latest = latestReviews(reviews);
  const byKey = new Map<string, Reviewer>();
  const ordered = [...reviews].sort((a, b) =>
    String(a.submittedAt ?? "").localeCompare(String(b.submittedAt ?? "")),
  );
  for (const review of ordered) {
    const login = review.author?.login;
    if (typeof login !== "string") continue;
    const key = login.toLowerCase();
    const state = latest[key];
    if (!state || key === author || byKey.has(key)) continue;
    byKey.set(key, { login, team: false, state, avatarUrl: avatarUrl(login) });
  }
  if (open) {
    for (const request of requests) {
      const team = typeof request.slug === "string";
      const login = team ? request.slug : request.login;
      if (typeof login !== "string") continue;
      const key = login.toLowerCase();
      const known = byKey.get(key);
      if (known) known.state = "pending";
      else byKey.set(key, { login, team, state: "pending", avatarUrl: avatarUrl(team ? login.split("/")[0]! : login) });
    }
  }
  return [...byKey.values()];
}

/** GitHub serves any account's avatar here; a team's is its organization's. */
function avatarUrl(account: string): string {
  return `https://github.com/${encodeURIComponent(account)}.png?size=40`;
}

function logins(values: Array<unknown>): string[] {
  return [
    ...new Set(
      values.filter((login): login is string => typeof login === "string").map((login) => login.toLowerCase()),
    ),
  ];
}

/**
 * Where the viewer's review of a pull request stands, or null when they are
 * not a reviewer.
 *
 * GitHub drops a reviewer from `reviewRequests` when they submit a review and
 * adds them back on a re-request, so a login with a review that is also in
 * that list owes another look. A request to a team names the team and not the
 * viewer, so `requestedOfMe` (from a search, which does see team requests)
 * counts only before their first review: after it, their review is the answer.
 * Requests left on a merged or closed pull request are not waiting on anyone.
 *
 * The author is never a reviewer: GitHub records their replies to review
 * comments as COMMENTED reviews.
 */
export function myReview(pr: GhPullRequest, viewer: string | null, requestedOfMe: boolean): MyReview | null {
  if (viewer === null || pr.author === viewer) return null;
  const open = pr.state === "open" || pr.state === "draft";
  const direct = open && pr.requestedReviewers.includes(viewer);
  const verdict = pr.latestReviews[viewer];
  if (verdict) return direct ? "re-requested" : verdict;
  return direct || (open && requestedOfMe) ? "requested" : null;
}

function issueFromCore(core: IssueCore): GhIssue {
  return {
    title: core.title,
    // `gh issue view` answers for a pull request's number too, as MERGED.
    state: core.state === undefined || core.state === "OPEN" ? "open" : "closed",
    assignees: (core.assignees ?? []).map((assignee) => assignee.login.toLowerCase()),
  };
}

export function parsePullRequest(json: PullRequestJson): GhPullRequest | null {
  if (typeof json.title !== "string" || typeof json.url !== "string") return null;
  const state = typeof json.state === "string" ? json.state.toUpperCase() : "";
  const closing: IssueRef[] = [];
  for (const ref of json.closingIssuesReferences ?? []) {
    const owner = ref.repository?.owner?.login;
    const name = ref.repository?.name;
    if (typeof ref.number !== "number" || typeof owner !== "string" || typeof name !== "string") {
      continue;
    }
    closing.push({ repo: `${owner}/${name}`.toLowerCase(), number: ref.number });
  }
  const author = typeof json.author?.login === "string" ? json.author.login.toLowerCase() : null;
  const open = state !== "MERGED" && state !== "CLOSED";
  return {
    title: json.title,
    url: json.url,
    body: typeof json.body === "string" ? json.body : "",
    state: state === "MERGED" ? "merged" : state === "CLOSED" ? "closed" : json.isDraft === true ? "draft" : "open",
    closing,
    author,
    latestReviews: latestReviews(json.reviews ?? []),
    requestedReviewers: logins((json.reviewRequests ?? []).map((request) => request.login)),
    reviewers: reviewerList(json.reviews ?? [], json.reviewRequests ?? [], author, open),
    checks: summarizeChecks(json.statusCheckRollup),
    checkList: checkEntries(json.statusCheckRollup),
    conflicted: open && json.mergeable === "CONFLICTING",
  };
}

function fromRecord(record: PullRequestRecord): GhPullRequest | null {
  const json = ghJsonOf(record);
  return json ? parsePullRequest(json as unknown as PullRequestJson) : null;
}

const STACK_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      stackEntry {
        position
        stack {
          number
          size
          entries(first: 100) { nodes { position pullRequest { number title url state } } }
        }
      }
    }
  }
}`;

interface StackJson {
  data?: {
    repository?: {
      pullRequest?: {
        stackEntry?: {
          position?: unknown;
          stack?: {
            number?: unknown;
            size?: unknown;
            entries?: {
              nodes?: Array<{
                position?: unknown;
                pullRequest?: { number?: unknown; title?: unknown; url?: unknown; state?: unknown } | null;
              } | null> | null;
            } | null;
          } | null;
        } | null;
      } | null;
    } | null;
  };
}

export function parseStack(json: StackJson): GhStack | null {
  const entry = json.data?.repository?.pullRequest?.stackEntry;
  const stack = entry?.stack;
  if (
    !stack ||
    typeof entry.position !== "number" ||
    typeof stack.number !== "number" ||
    typeof stack.size !== "number"
  ) {
    return null;
  }
  const entries = (stack.entries?.nodes ?? [])
    .flatMap((node) => {
      const pr = node?.pullRequest;
      if (typeof node?.position !== "number" || typeof pr?.number !== "number" || typeof pr.url !== "string") {
        return [];
      }
      const state = String(pr.state ?? "").toUpperCase();
      return [
        {
          position: node.position,
          number: pr.number,
          title: typeof pr.title === "string" ? pr.title : "",
          url: pr.url,
          state: state === "MERGED" ? ("merged" as const) : state === "CLOSED" ? ("closed" as const) : ("open" as const),
        },
      ];
    })
    .sort((a, b) => a.position - b.position)
    .map(({ number, title, url, state }) => ({ number, title, url, state }));
  return { number: stack.number, position: entry.position, size: stack.size, entries };
}

/**
 * `snapshots` answers for pull requests a sweep fetched in the last few
 * minutes, before the cache and before `gh`.
 */
export function createGh(
  runner: GhRunner,
  now: () => number = Date.now,
  table?: PullRequestTable,
  issues?: IssueTable,
): Gh {
  const cache = new Map<string, { value: unknown; expiresAt: number }>();

  async function cached<T>(key: string, load: () => Promise<T | null>): Promise<T | null> {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > now()) return hit.value as T | null;
    let value: T | null = null;
    try {
      value = await load();
    } catch {
      value = null;
    }
    cache.set(key, { value, expiresAt: now() + (value === null ? FAILURE_TTL_MS : ANSWER_TTL_MS) });
    return value;
  }

  return {
    async issue(ref) {
      const stored = issues?.get(ref.repo, ref.number) ?? null;
      const fresh = stored?.core !== undefined && now() - (stored.fetchedAt.core ?? 0) <= RECORD_MAX_AGE_MS;
      if (stored?.core && fresh) return issueFromCore(stored.core);
      const fetched = await cached(`issue:${ref.repo}#${ref.number}`, async () => {
        const record = recordFromGhIssue(
          ref.repo,
          ref.number,
          JSON.parse(
            await runner.run(["issue", "view", String(ref.number), "--repo", ref.repo, "--json", ISSUE_FIELDS]),
          ) as IssueJson,
        );
        // A pull request's number answers too; it is not saved as an issue.
        if (record && !record.core?.url.includes("/pull/")) issues?.write([record], now());
        return record;
      });
      const core = issues?.get(ref.repo, ref.number)?.core ?? fetched?.core ?? stored?.core;
      return core ? issueFromCore(core) : null;
    },
    viewer() {
      return cached("viewer", async () => {
        const login = (await runner.run(["api", "user", "--jq", ".login"])).trim();
        return login === "" ? null : login.toLowerCase();
      });
    },
    async pullRequest(ref, options = {}) {
      const stored = table?.get(ref.repo, ref.number) ?? null;
      const fresh = stored?.core !== undefined && now() - (stored.fetchedAt.core ?? 0) <= RECORD_MAX_AGE_MS;
      if (stored && fresh && !options.refresh) return fromRecord(stored);
      const key = `pull:${ref.repo}#${ref.number}`;
      // A refresh skips a saved answer, but not a recent failure.
      if (options.refresh && cache.get(key)?.value !== null) cache.delete(key);
      const fetched = await cached(key, async () => {
        const record = recordFromGh(
          ref.repo,
          JSON.parse(
            await runner.run(["pr", "view", String(ref.number), "--repo", ref.repo, "--json", PULL_REQUEST_FIELDS]),
          ) as ListedPullRequest,
        );
        table?.write([record], now());
        return record;
      });
      if (fetched) return fromRecord(table?.get(ref.repo, ref.number) ?? fetched);
      // An older record beats none when `gh` fails.
      return stored ? fromRecord(stored) : null;
    },
    reviewRequested() {
      return cached("review-requested", async () => {
        const found = JSON.parse(
          await runner.run([
            "search",
            "prs",
            "--review-requested=@me",
            "--state=open",
            "--limit",
            "100",
            "--json",
            "number,repository",
          ]),
        ) as Array<{ number?: unknown; repository?: { nameWithOwner?: unknown } }>;
        return found
          .filter((pr) => typeof pr.number === "number" && typeof pr.repository?.nameWithOwner === "string")
          .map((pr) => `${String(pr.repository!.nameWithOwner).toLowerCase()}#${String(pr.number)}`);
      });
    },
    async stack(ref) {
      const [owner, name] = ref.repo.split("/");
      if (!owner || !name) return null;
      const stored = table?.get(ref.repo, ref.number);
      const at = stored?.fetchedAt.stack;
      if (stored && at !== undefined && now() - at <= RECORD_MAX_AGE_MS) return toGhStack(stored.stack ?? null);
      // Not being in a stack is an answer too, cached as long as one.
      const hit = await cached<{ stack: GhStack | null }>(`stack:${ref.repo}#${ref.number}`, async () => ({
        stack: parseStack(
          JSON.parse(
            await runner.run([
              "api",
              "graphql",
              "-f",
              `query=${STACK_QUERY}`,
              "-f",
              `owner=${owner}`,
              "-f",
              `name=${name}`,
              "-F",
              `number=${String(ref.number)}`,
            ]),
          ) as StackJson,
        ),
      }));
      return hit?.stack ?? null;
    },
  };
}
