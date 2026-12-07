import type { GhRunner } from "@danielb/gh-shared/gh";
import type { UnansweredComment } from "./types.js";

/** Unresolved inline review threads on one pull request. */
export interface ThreadCounts {
  unresolved: number;
  /** Of the unresolved ones, how many sit on code that has since changed. */
  outdated: number;
  /**
   * Of the unresolved ones, how many you answered last. Threads often stay
   * unresolved after a reply, so a reply is read as answering the thread.
   */
  replied: number;
  /**
   * Who wrote the last comment on each thread still unanswered, most threads
   * first, then alphabetical: the people waiting on a reply.
   */
  unansweredBy: string[];
  /**
   * Every inline comment, resolved threads included: there are inline
   * comments to read even when none is still waiting on you.
   */
  inlineComments: number;
  /**
   * The unanswered threads themselves, in the order GitHub lists them, each
   * as the comment that opened it, cut to a short excerpt. At most
   * `UNANSWERED_KEPT`; `unresolved - replied` is the full count.
   */
  unanswered: UnansweredComment[];
  /**
   * The id of the last comment on every unanswered thread, sorted and joined.
   * A new comment on any of them, or a new thread, changes it, which is what
   * clears a "Mark answered".
   */
  answerKey: string;
}

/** How many unanswered threads a row keeps the text of. The row shows two. */
export const UNANSWERED_KEPT = 10;

/** The longest excerpt kept, in characters. The row clips it further with CSS. */
const EXCERPT_LIMIT = 240;

/**
 * The first sentence or two of a comment, as one line of plain text. GitHub's
 * `bodyText` has the markdown already rendered out; a quoted reply or a code
 * block reads as its text.
 */
export function excerptOf(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  // A sentence ends at a stop followed by a space, so "admin.ts" stays whole.
  const sentences = flat.match(/.+?(?:[.!?]+(?=\s|$)|$)/g) ?? [flat];
  let excerpt = sentences.slice(0, 2).join("").trim();
  if (excerpt.length > EXCERPT_LIMIT) excerpt = `${excerpt.slice(0, EXCERPT_LIMIT - 1).trimEnd()}…`;
  return excerpt;
}

/**
 * The swept pull requests by node id, rather than a search for every open pull
 * request you authored. GitHub charges a query for the most nodes it could
 * return, so a `search(first: 100)` around `reviewThreads(first: 100)` costs
 * about 100 points however few pull requests there are. Asking for the rows
 * themselves costs about one point each, and leaves out the repositories the
 * filter skipped.
 */
export const THREADS_QUERY = `
query($ids: [ID!]!) {
  viewer { login }
  nodes(ids: $ids) {
    ... on PullRequest {
      number
      repository { nameWithOwner }
      reviewThreads(first: 100) {
        nodes {
          isResolved
          isOutdated
          path
          line
          originalLine
          first: comments(first: 1) { nodes { author { login avatarUrl } bodyText url } }
          comments(last: 1) { totalCount nodes { id author { login avatarUrl } bodyText url } }
        }
      }
    }
  }
}`;

/** The most ids `nodes` accepts in one call. */
export const THREADS_BATCH = 100;

/** `repo#number`, the key rows are already stored under. */
export function threadKey(repo: string, number: number): string {
  return `${repo}#${number}`;
}

interface RawComment {
  id?: string;
  author?: { login?: string; avatarUrl?: string } | null;
  bodyText?: string;
  url?: string;
}

interface RawNode {
  number?: number;
  repository?: { nameWithOwner?: string };
  reviewThreads?: {
    nodes?: Array<{
      isResolved?: boolean;
      isOutdated?: boolean;
      path?: string;
      line?: number | null;
      originalLine?: number | null;
      first?: { nodes?: Array<RawComment | null> | null };
      comments?: { totalCount?: number; nodes?: Array<RawComment | null> | null };
    } | null> | null;
  };
}

export function parseThreadCounts(raw: string): Map<string, ThreadCounts> {
  const counts = new Map<string, ThreadCounts>();
  const parsed = JSON.parse(raw) as { data?: { viewer?: { login?: string }; nodes?: Array<RawNode | null> } };
  // The swept pull requests are your own, so the viewer is the author.
  const viewer = parsed.data?.viewer?.login;

  for (const node of parsed.data?.nodes ?? []) {
    const repo = node?.repository?.nameWithOwner;
    if (!repo || typeof node.number !== "number") continue;

    let unresolved = 0;
    let outdated = 0;
    let replied = 0;
    let inlineComments = 0;
    const waiting = new Map<string, number>();
    const unanswered: UnansweredComment[] = [];
    const answerIds: string[] = [];
    for (const thread of node.reviewThreads?.nodes ?? []) {
      if (!thread) continue;
      inlineComments += thread.comments?.totalCount ?? 0;
      if (thread.isResolved) continue;
      unresolved += 1;
      if (thread.isOutdated) outdated += 1;
      const lastComment = thread.comments?.nodes?.[0];
      const last = lastComment?.author?.login;
      if (viewer && last === viewer) replied += 1;
      else if (last) {
        waiting.set(last, (waiting.get(last) ?? 0) + 1);
        if (lastComment?.id) answerIds.push(lastComment.id);
        // The comment that opened the thread says what it is about, unless
        // you opened it, when the reply waiting on you is the one to show.
        const first = thread.first?.nodes?.[0];
        const shown = first && first.author?.login !== viewer ? first : lastComment;
        if (unanswered.length < UNANSWERED_KEPT && shown?.url) {
          unanswered.push({
            author: shown.author?.login ?? last,
            avatarUrl: shown.author?.avatarUrl ?? "",
            path: thread.path ?? "",
            line: thread.line ?? thread.originalLine ?? null,
            excerpt: excerptOf(shown.bodyText ?? ""),
            url: shown.url,
          });
        }
      }
    }
    const unansweredBy = [...waiting]
      .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
      .map(([login]) => login);
    counts.set(threadKey(repo, node.number), {
      unresolved,
      outdated,
      replied,
      unansweredBy,
      inlineComments,
      unanswered,
      answerKey: answerIds.sort().join(","),
    });
  }

  return counts;
}

/**
 * Unresolved review threads for the swept pull requests, by node id.
 *
 * One GraphQL call per hundred pull requests, not one per repository: `gh pr list
 * --json` cannot return reviewThreads at all, and an inline comment is
 * invisible to every field it can return. #5801 read "ready to merge,
 * approved" while carrying three unresolved threads.
 *
 * A failure here is not a failed sweep — the rows are still correct, they just
 * lose this one hint — so the caller treats an empty map as "unknown".
 */
export async function fetchThreadCounts(gh: GhRunner, ids: string[]): Promise<Map<string, ThreadCounts>> {
  const counts = new Map<string, ThreadCounts>();
  for (let start = 0; start < ids.length; start += THREADS_BATCH) {
    const args = ["api", "graphql", "-f", `query=${THREADS_QUERY}`];
    for (const id of ids.slice(start, start + THREADS_BATCH)) args.push("-f", `ids[]=${id}`);
    for (const [key, found] of parseThreadCounts(await gh.run(args))) counts.set(key, found);
  }
  return counts;
}
