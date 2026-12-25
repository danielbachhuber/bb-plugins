// The shapes Thread Commander's pure core works with. No bb imports here, so
// sort and derive can be tested alone.

/** What a thread needs from you, in the order the list ranks them. */
export type ThreadState = "needs-you" | "failed" | "unread" | "working" | "done" | "idle";

/** One "Done is" entry of a thread's goal: a stop on its lane. */
export interface Stop {
  label: string;
  state: "todo" | "current" | "done" | "dropped";
  /** How far a grouped entry has come, such as 2 of 9 findings. */
  count: { done: number; total: number } | null;
}

export interface Goal {
  /** What the thread is for, such as "Export the widget list to CSV". */
  text: string;
  /** Entries finished (done or dropped). */
  done: number;
  total: number;
  stops: Stop[];
  /** What is left on the estimate, such as "~2 turns left", or null. */
  left: string | null;
}

/** One thread, flattened from bb's sidebar view plus what other plugins know about it. */
export interface ThreadView {
  id: string;
  title: string;
  /** The project's short name, such as "widgets" for acme/widgets. */
  project: string;
  state: ThreadState;
  /** Epoch ms the thread entered its current state, or last changed. */
  since: number;
  /** Epoch ms of the thread's last change. */
  updatedAt: number;
  goal: Goal | null;
  /** Open Impromptu UI items above the thread's composer. */
  cards: number;
  /** The thread's last assistant text, or its error when it failed. */
  lastLine: string | null;
  href: string;
}

export type Band =
  | "Waiting on you"
  | "Failed"
  | "Finished, unread"
  | "Working"
  | "Done recently"
  | "Quiet";

export const BANDS: readonly Band[] = ["Waiting on you", "Failed", "Finished, unread", "Working", "Done recently", "Quiet"];
