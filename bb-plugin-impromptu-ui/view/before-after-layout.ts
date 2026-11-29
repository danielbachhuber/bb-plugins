/**
 * How a before and after shows its two screenshots: one at a time in the same
 * place, flipped with the tabs or the arrow keys, or both side by side. The
 * user's last choice is kept in localStorage, so every before and after opens
 * the way they last looked at one.
 */
export type BeforeAfterLayout = "flip" | "side";

const KEY = "impromptu-ui:before-after-layout";

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function beforeAfterLayout(): BeforeAfterLayout {
  try {
    return storage()?.getItem(KEY) === "side" ? "side" : "flip";
  } catch {
    return "flip";
  }
}

export function rememberBeforeAfterLayout(layout: BeforeAfterLayout): void {
  try {
    storage()?.setItem(KEY, layout);
  } catch {
    // Private mode or a full quota: the choice lasts until the panel remounts.
  }
}
