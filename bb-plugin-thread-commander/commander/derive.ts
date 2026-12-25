// Turn bb's sidebar thread, plus what the server gathered from other plugins,
// into a ThreadView. Takes a structural copy of the fields it reads, so it
// stays free of the SDK and testable alone.
import type { Goal, ThreadState, ThreadView } from "./types";

export interface SidebarThreadLike {
  id: string;
  projectId: string;
  displayTitle: string;
  status: string;
  hasPendingInteraction: boolean;
  indicator: string;
  isUnread: boolean;
  isHidden: boolean;
  isArchived: boolean;
  href: string;
  updatedAt: number;
  latestAttentionAt: number;
}

export interface Extras {
  goals: Record<string, Goal>;
  cards: Record<string, number>;
  lastLines: Record<string, string>;
  /** Threads whose last turn failed, from Tokenomics, which sees provider errors bb is still retrying. */
  failed: string[];
}

export const NO_EXTRAS: Extras = { goals: {}, cards: {}, lastLines: {}, failed: [] };

const BUSY = new Set(["starting", "active", "stopping"]);

/** Open cards count as waiting on you only on a thread active this recently; older ones keep their badge and sort by activity. */
export const CARD_WINDOW_MS = 48 * 60 * 60 * 1000;

export function stateOf(thread: SidebarThreadLike, extras: Extras, now: number): ThreadState {
  if (thread.hasPendingInteraction) return "needs-you";
  if (BUSY.has(thread.status)) return "working";
  if ((extras.cards[thread.id] ?? 0) > 0 && now - thread.updatedAt < CARD_WINDOW_MS) return "needs-you";
  if (thread.indicator === "unread-error" || extras.failed.includes(thread.id)) return "failed";
  if (thread.isUnread) return "unread";
  return thread.indicator === "unread-success" ? "unread" : "idle";
}

/** "acme/widgets" → "widgets"; a name without a slash is kept whole. */
export function shortProject(name: string): string {
  const slash = name.lastIndexOf("/");
  return slash === -1 ? name : name.slice(slash + 1);
}

export function toThreadViews(
  threads: readonly SidebarThreadLike[],
  projectNames: Record<string, string>,
  extras: Extras,
  now: number,
): ThreadView[] {
  return threads
    .filter((thread) => !thread.isHidden && !thread.isArchived)
    .map((thread) => {
      const state = stateOf(thread, extras, now);
      return {
        id: thread.id,
        title: thread.displayTitle,
        project: shortProject(projectNames[thread.projectId] ?? ""),
        state,
        // A blocked question is timed from when bb flagged it; open cards from the turn that left them.
        since: thread.hasPendingInteraction ? thread.latestAttentionAt || thread.updatedAt : thread.updatedAt,
        updatedAt: thread.updatedAt,
        goal: extras.goals[thread.id] ?? null,
        cards: extras.cards[thread.id] ?? 0,
        lastLine: extras.lastLines[thread.id] ?? null,
        href: thread.href,
      };
    });
}

/** A line of markdown as plain text: links keep their words, and emphasis, code marks, and leading bullets or headings go. */
export function plainText(line: string): string {
  return line
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|`)/g, "")
    .replace(/^\s*(?:[-*+]\s+|#+\s+|>\s*|\d+\.\s+)/, "")
    .trim();
}

/** What a row shows under its lane: the last line, else a word for its state. */
export function lineFor(thread: ThreadView): string {
  if (thread.lastLine) return plainText(thread.lastLine);
  switch (thread.state) {
    case "needs-you":
      return thread.cards > 0 ? `${thread.cards} card${thread.cards === 1 ? "" : "s"} waiting for you` : "Waiting for your answer";
    case "failed":
      return "The last turn failed";
    case "working":
      return "Working…";
    case "unread":
      return "Finished, not read yet";
    default:
      return "Idle";
  }
}
