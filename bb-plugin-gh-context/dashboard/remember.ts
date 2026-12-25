// The chosen span, kept across opens. A preset is one click to get back, but
// a range someone picked by hand is not, and the page is remounted every time
// bb navigates away from it.
import { DEFAULT_SELECTION, type Selection } from "./period.js";

const KEY = "gh-context:dashboard:selection";

export function rememberedSelection(): Selection {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw === null) return DEFAULT_SELECTION;
    const value = JSON.parse(raw) as Selection;
    if (value.kind === "preset" && typeof value.id === "string") return value;
    if (value.kind === "custom" && Number.isFinite(value.from) && Number.isFinite(value.to)) return value;
  } catch {
    // A browser with storage switched off, or something else's key. The
    // default is always right enough to carry on with.
  }
  return DEFAULT_SELECTION;
}

export function rememberSelection(selection: Selection): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(selection));
  } catch {
    // Not worth failing a render over.
  }
}

const SCREEN_KEY = "gh-context:dashboard:screen";

/**
 * The screen last shown, as its sub-path ("" for the dashboard itself), so
 * opening the page from the sidebar returns to a person or stage rather than
 * always to the top.
 */
export function rememberedScreen(): string {
  try {
    return window.localStorage.getItem(SCREEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function rememberScreen(subPath: string): void {
  try {
    window.localStorage.setItem(SCREEN_KEY, subPath);
  } catch {
    // Not worth failing a render over.
  }
}

const SORT_KEY = "gh-context:dashboard:sort:";

export interface RememberedSort<S extends string> {
  sort: S;
  direction: "asc" | "desc";
}

/**
 * The sort last picked on one list, such as `list:issue` or `stage:waiting`,
 * so coming back to the page shows the list in the order it was left in.
 * Only the sort is kept: a filter left on hides rows someone may not expect
 * to be missing.
 */
export function rememberedSort<S extends string>(
  list: string,
  allowed: readonly S[],
  fallback: RememberedSort<NoInfer<S>>,
): RememberedSort<S> {
  try {
    const raw = window.localStorage.getItem(SORT_KEY + list);
    if (raw === null) return fallback;
    const value = JSON.parse(raw) as { sort?: unknown; direction?: unknown };
    if (allowed.includes(value.sort as S) && (value.direction === "asc" || value.direction === "desc")) {
      return { sort: value.sort as S, direction: value.direction };
    }
  } catch {
    // Storage switched off, or a value from an older build.
  }
  return fallback;
}

export function rememberSort(list: string, { sort, direction }: RememberedSort<string>): void {
  try {
    window.localStorage.setItem(SORT_KEY + list, JSON.stringify({ sort, direction }));
  } catch {
    // Not worth failing a render over.
  }
}
