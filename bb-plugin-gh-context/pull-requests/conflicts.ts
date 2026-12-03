import type { StackPosition } from "@danielb/gh-shared/gh";
import { runOf } from "./tiers.js";

/**
 * The Need you rows that conflict with their base, which Resolve conflicts
 * hands to one thread. Pure: it reads only the listing, so the button's count
 * and the thread's list always agree.
 */

/** The skill packaged with this plugin that the thread follows. */
export const CONFLICTS_SKILL = "resolve-pr-conflicts";

export interface ConflictRow {
  repo: string;
  number: number;
  title: string;
  url: string;
  flags: string[];
  baseRefName?: string;
  stack?: StackPosition | null;
  /** Left out on the server, whose rows carry no thread; the caller checks the links. */
  threadId?: string | null;
  isDraft: boolean;
  group: "needs-action" | "ready-to-merge" | "clean";
  waitingOn: string[];
  approvedBy: string[];
  awaitingReReview: boolean;
  unresolvedThreads: number;
  repliedThreads?: number;
  lastCommentBy: string | null;
  commentedBy: string[];
  notedBy: string[];
}

/** Rows in Need you with a merge conflict, in the order given. */
export function conflictRows<T extends ConflictRow>(rows: readonly T[]): T[] {
  return rows.filter((row) => row.flags.includes("conflict") && !row.threadId && runOf(row as never) === "needs-you");
}

/** The repository most of the rows are in, which the thread starts in. Ties go to the first alphabetically. */
export function homeRepo(rows: readonly { repo: string }[]): string | null {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.repo, (counts.get(row.repo) ?? 0) + 1);
  let best: string | null = null;
  for (const [repo, count] of [...counts].sort(([a], [b]) => a.localeCompare(b))) {
    if (best === null || count > counts.get(best)!) best = repo;
  }
  return best;
}

export function conflictsThreadTitle(count: number): string {
  return `Resolve conflicts on ${count} pull ${count === 1 ? "request" : "requests"}`;
}

function stackLine(stack: StackPosition): string {
  const others = stack.entries.map((entry) => `#${entry.number}`).join(", ");
  return `in stack #${stack.number}, position ${stack.position} of ${stack.size} from the bottom (${others})`;
}

/**
 * The thread's prompt: the skill to follow, then each pull request as fact,
 * then where each repository is checked out. The method lives in the skill.
 */
export function conflictsPrompt(
  rows: readonly ConflictRow[],
  checkouts: ReadonlyMap<string, string>,
  home: string,
): string {
  const lines = rows.map((row) => {
    const facts = [
      row.baseRefName ? `conflicts with \`${row.baseRefName}\`` : "conflicts with its base branch",
      row.stack ? stackLine(row.stack) : null,
      row.isDraft ? "draft" : null,
    ].filter(Boolean);
    return `- ${row.repo}#${row.number} "${row.title}" (${row.url}): ${facts.join("; ")}`;
  });
  const repos = [...new Set(rows.map((row) => row.repo))];
  const where = repos.map((repo) =>
    repo === home
      ? `- ${repo}: this thread's own checkout`
      : `- ${repo}: ${checkouts.get(repo) ?? "not checked out on this machine; skip its pull requests and say so"}`,
  );
  return [
    `Use the \`${CONFLICTS_SKILL}\` skill to bring these pull requests up to date with their base branches. They all conflict with it:`,
    "",
    ...lines,
    "",
    "Where each repository is checked out:",
    ...where,
    "",
    "Resolve every one before asking me anything, then ask me once about all of them. Do not push anything until I have decided on it.",
  ].join("\n");
}
