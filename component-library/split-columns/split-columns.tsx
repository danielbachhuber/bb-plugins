// Two columns side by side with a handle between them that drags to change
// their widths. Below 72rem of width the right column moves under the left
// one and the handle goes away.
import { useCallback, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { cn } from "../lib/cn";

/** The narrowest share of the width either column can be dragged to. */
const MIN = 0.25;
const clamp = (fraction: number) => Math.min(1 - MIN, Math.max(MIN, fraction));

function store(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

function readFraction(key: string | undefined, fallback: number): number {
  if (!key) return fallback;
  try {
    const value = Number(store()?.getItem(key));
    return Number.isFinite(value) && value > 0 ? clamp(value) : fallback;
  } catch {
    return fallback;
  }
}

function writeFraction(key: string | undefined, fraction: number): void {
  if (!key) return;
  try {
    store()?.setItem(key, String(fraction));
  } catch {
    // Blocked storage: the width lasts until the page closes.
  }
}

export interface SplitColumnsProps {
  left: ReactNode;
  right: ReactNode;
  /**
   * Where the dragged width is kept between opens, such as
   * `bb-plugin-gh-context:reviews:split`. Every plugin shares one
   * `localStorage`, so name the key for the plugin. Left out, the width
   * resets on each open.
   */
  storageKey?: string;
  /** The left column's share of the width before any drag. */
  defaultFraction?: number;
  /** Accessible name for the handle. */
  label?: string;
  className?: string;
}

/**
 * Draws `left` and `right` side by side. Either one left out (null or false)
 * gives the other the whole width, with no handle. Dragging the handle sets
 * the left column's share of the width; double-clicking it puts the default
 * back. The arrow keys move it too.
 */
export function SplitColumns({
  left,
  right,
  storageKey,
  defaultFraction = 0.6,
  label = "Resize columns",
  className,
}: SplitColumnsProps) {
  const [fraction, setFraction] = useState(() => readFraction(storageKey, defaultFraction));
  const [dragging, setDragging] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  // The container's left edge and width, read once when a drag starts.
  const bounds = useRef<{ left: number; width: number } | null>(null);
  const latest = useRef(fraction);

  const set = useCallback((next: number) => {
    latest.current = clamp(next);
    setFraction(latest.current);
  }, []);

  const both = Boolean(left) && Boolean(right);
  if (!both) {
    return <div className={className}>{left || right}</div>;
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !container.current) return;
    event.preventDefault();
    const rect = container.current.getBoundingClientRect();
    bounds.current = { left: rect.left, width: rect.width };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const box = bounds.current;
    if (!box || box.width <= 0) return;
    set((event.clientX - box.left) / box.width);
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!bounds.current) return;
    bounds.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    setDragging(false);
    writeFraction(storageKey, latest.current);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 0.1 : 0.02;
    const next =
      event.key === "ArrowLeft" ? fraction - step
      : event.key === "ArrowRight" ? fraction + step
      : event.key === "Home" ? MIN
      : event.key === "End" ? 1 - MIN
      : null;
    if (next === null) return;
    event.preventDefault();
    set(next);
    writeFraction(storageKey, latest.current);
  };
  const reset = () => {
    set(defaultFraction);
    writeFraction(storageKey, latest.current);
  };

  return (
    <div className={cn("@container", className)}>
      <div
        ref={container}
        className={cn("flex flex-col gap-5 @6xl:flex-row @6xl:items-stretch @6xl:gap-0", dragging && "select-none")}
        style={{ "--split-left": `${fraction * 100}%` } as CSSProperties}
      >
        <div className="min-w-0 @6xl:w-[var(--split-left)] @6xl:flex-none">{left}</div>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={label}
          aria-valuemin={Math.round(MIN * 100)}
          aria-valuemax={Math.round((1 - MIN) * 100)}
          aria-valuenow={Math.round(fraction * 100)}
          tabIndex={0}
          title="Drag to resize. Double-click to reset."
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onDoubleClick={reset}
          onKeyDown={onKeyDown}
          className="group hidden w-5 flex-none cursor-col-resize justify-center outline-none @6xl:flex"
        >
          <div
            className={cn(
              "h-full w-px bg-transparent transition-colors group-hover:bg-border group-focus-visible:bg-ring",
              dragging && "bg-ring group-hover:bg-ring",
            )}
          />
        </div>
        <div className="min-w-0 @6xl:flex-1">{right}</div>
      </div>
    </div>
  );
}
