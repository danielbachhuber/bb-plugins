// The fisheye: given the ranked list, the focused thread, and the zoom,
// decide how much room each row gets. Sizes are data, so the page never
// measures itself to lay out.
import { bandOf, needsAttention } from "./sort";
import type { LayoutItem, RowSize, ThreadView, Zoom } from "./types";

function sizeFor(thread: ThreadView, distance: number, zoom: Zoom, focused: boolean): RowSize | null {
  const urgent = needsAttention(thread);
  if (zoom === "overview") {
    if (focused || urgent) return "strip";
    return thread.state !== "idle" || distance <= 2 ? "line" : null;
  }
  if (zoom === "live") {
    if (focused) return "chat";
    if (distance <= 1) return "strip";
    return urgent ? "line" : null;
  }
  if (focused) return "chat";
  if (distance <= 2 || urgent) return "strip";
  return distance <= 4 || thread.state === "working" ? "line" : null;
}

/**
 * Lay out `ranked` around `focusId`. A heading starts each band. Rows that
 * get no size fold into one count per run; a thread that needs you never
 * folds.
 */
export function layoutFisheye(ranked: readonly ThreadView[], focusId: string | null, zoom: Zoom, now: number): LayoutItem[] {
  const focusIndex = Math.max(0, ranked.findIndex((thread) => thread.id === focusId));
  const items: LayoutItem[] = [];
  let folded: ThreadView[] = [];
  let band: string | null = null;
  const flush = () => {
    if (folded.length > 0) items.push({ kind: "folded", threads: folded });
    folded = [];
  };
  ranked.forEach((thread, index) => {
    const threadBand = bandOf(thread, now);
    if (threadBand !== band) {
      flush();
      band = threadBand;
      items.push({ kind: "band", band: threadBand });
    }
    const distance = Math.abs(index - focusIndex);
    const size = sizeFor(thread, distance, zoom, index === focusIndex);
    if (size === null) {
      folded.push(thread);
      return;
    }
    flush();
    items.push({ kind: "row", size, thread, distance });
  });
  flush();
  return items;
}

/** The next thread to focus after you answer `currentId`: the top thread still waiting on you, else the current one. */
export function nextFocus(ranked: readonly ThreadView[], currentId: string | null): string | null {
  const waiting = ranked.find((thread) => thread.state === "needs-you" && thread.id !== currentId);
  return waiting?.id ?? currentId ?? ranked[0]?.id ?? null;
}
