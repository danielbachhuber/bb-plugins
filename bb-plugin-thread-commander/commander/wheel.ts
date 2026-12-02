// Turn Ctrl or Cmd + wheel events, and trackpad pinches (which browsers send
// as wheel events with ctrlKey set), into one zoom step per gesture. A
// gesture is a run of events with less than `QUIET_MS` between them.

/** A pause this long ends a gesture. */
export const QUIET_MS = 250;
/** How far a gesture has to move before it steps. A wheel notch is about 100; a pinch starts with a few. */
export const STEP_DELTA = 8;

export interface WheelGesture {
  lastAt: number;
  sum: number;
  stepped: boolean;
}

export const NO_GESTURE: WheelGesture = { lastAt: -Infinity, sum: 0, stepped: false };

/**
 * Feed one wheel event. Returns the next gesture state, and -1 (zoom out),
 * 1 (zoom in), or 0. Scrolling up, or pinching apart, zooms in.
 */
export function wheelStep(gesture: WheelGesture, deltaY: number, at: number): { gesture: WheelGesture; step: -1 | 0 | 1 } {
  const current = at - gesture.lastAt > QUIET_MS ? { ...NO_GESTURE } : { ...gesture };
  current.lastAt = at;
  if (current.stepped) return { gesture: current, step: 0 };
  current.sum += deltaY;
  if (Math.abs(current.sum) < STEP_DELTA) return { gesture: current, step: 0 };
  current.stepped = true;
  return { gesture: current, step: current.sum < 0 ? 1 : -1 };
}
