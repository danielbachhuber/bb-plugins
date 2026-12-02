// The shapes Thread Commander's pure core works with. No bb imports here, so
// sort and layout can be tested alone.

/** What a thread needs from you, in the order the list ranks them. */
export type ThreadState = "needs-you" | "failed" | "unread" | "working" | "done" | "idle";

export interface Goal {
  /** "Done is" entries reached. */
  done: number;
  /** "Done is" entries in total. */
  total: number;
  /** Tokenomics' own label, such as "1 of 3 · Tests pass". */
  label: string;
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

export type Zoom = "overview" | "cards" | "live";
export const ZOOMS: readonly Zoom[] = ["overview", "cards", "live"];

export type Band =
  | "Waiting on you"
  | "Failed"
  | "Finished, unread"
  | "Working"
  | "Done recently"
  | "Quiet";

export const BANDS: readonly Band[] = ["Waiting on you", "Failed", "Finished, unread", "Working", "Done recently", "Quiet"];

/** How much room a row gets in the fisheye. */
export type RowSize = "chat" | "strip" | "line";

export type LayoutItem =
  | { kind: "band"; band: Band }
  | { kind: "row"; size: RowSize; thread: ThreadView; distance: number }
  | { kind: "folded"; threads: ThreadView[] };
