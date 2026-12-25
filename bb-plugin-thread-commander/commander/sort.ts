// The automatic order: what needs you first, longest wait on top; then
// failures, unread results, running threads, recently finished, and the rest
// by last activity.
import { BANDS, type Band, type ThreadView } from "./types";

/** Threads that finished within this window count as "Done recently". */
export const RECENT_MS = 6 * 60 * 60 * 1000;

export function bandOf(thread: ThreadView, now: number): Band {
  switch (thread.state) {
    case "needs-you":
      return "Waiting on you";
    case "failed":
      return "Failed";
    case "unread":
      return "Finished, unread";
    case "working":
      return "Working";
    default:
      return now - thread.updatedAt < RECENT_MS ? "Done recently" : "Quiet";
  }
}

/** Needs you: the longest wait first. Everything else: the most recent first. */
export function rankThreads(threads: readonly ThreadView[], now: number): ThreadView[] {
  return [...threads].sort((a, b) => {
    const band = BANDS.indexOf(bandOf(a, now)) - BANDS.indexOf(bandOf(b, now));
    if (band !== 0) return band;
    if (a.state === "needs-you") return a.since - b.since || a.id.localeCompare(b.id);
    return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
  });
}

/** "now", "42m", "3h", "2d": how long ago `at` was. */
export function ago(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** The lanes' order: the most recent activity first. */
export function byActivity(threads: readonly ThreadView[]): ThreadView[] {
  return [...threads].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}

/** After you answer `currentId`, the thread to open next: the next one waiting on you, else stay. */
export function nextFocus(ranked: readonly ThreadView[], currentId: string | null): string | null {
  const waiting = ranked.find((thread) => thread.state === "needs-you" && thread.id !== currentId);
  return waiting?.id ?? currentId ?? ranked[0]?.id ?? null;
}
