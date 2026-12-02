import { describe, expect, it } from "vitest";

import { lineFor, NO_EXTRAS, stateOf, toThreadViews, type SidebarThreadLike } from "./derive";
import { layoutFisheye, nextFocus } from "./layout";
import { ago, rankThreads, RECENT_MS } from "./sort";
import { NO_GESTURE, QUIET_MS, wheelStep } from "./wheel";
import type { LayoutItem, ThreadState, ThreadView } from "./types";

const NOW = 1_800_000_000_000;
const MIN = 60_000;

function view(id: string, state: ThreadState, minutesAgo = 10, extra: Partial<ThreadView> = {}): ThreadView {
  return { id, title: id, project: "widgets", state, since: NOW - minutesAgo * MIN, updatedAt: NOW - minutesAgo * MIN, goal: null, cards: 0, lastLine: null, href: `/t/${id}`, ...extra };
}

const rows = (items: LayoutItem[]) => items.filter((i) => i.kind === "row") as Extract<LayoutItem, { kind: "row" }>[];
const folded = (items: LayoutItem[]) => items.flatMap((i) => (i.kind === "folded" ? i.threads.map((t) => t.id) : []));

describe("rankThreads", () => {
  it("orders by band, then wait", () => {
    const ranked = rankThreads(
      [
        view("idle-old", "idle", 3000),
        view("working", "working", 1),
        view("asked-recently", "needs-you", 3),
        view("unread", "unread", 12),
        view("asked-long-ago", "needs-you", 42),
        view("failed", "failed", 11),
        view("done-recently", "idle", 30),
      ],
      NOW,
    );
    expect(ranked.map((t) => t.id)).toEqual([
      "asked-long-ago",
      "asked-recently",
      "failed",
      "unread",
      "working",
      "done-recently",
      "idle-old",
    ]);
  });

  it("counts a thread as done recently only within six hours", () => {
    const ranked = rankThreads([view("old", "idle", RECENT_MS / MIN + 1), view("recent", "idle", 5)], NOW);
    expect(ranked.map((t) => t.id)).toEqual(["recent", "old"]);
  });
});

describe("layoutFisheye", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => view(`idle-${i}`, "idle", 400 + i));

  it("sizes by distance", () => {
    const ranked = rankThreads([view("focus", "working", 1), ...many(12)], NOW);
    const items = layoutFisheye(ranked, "focus", "cards", NOW);
    const size = (id: string) => rows(items).find((r) => r.thread.id === id)?.size ?? "folded";
    expect(size("focus")).toBe("chat");
    expect(size("idle-0")).toBe("strip");
    expect(size("idle-1")).toBe("strip");
    expect(size("idle-2")).toBe("line");
    expect(size("idle-3")).toBe("line");
    expect(size("idle-4")).toBe("folded");
    expect(folded(items)).toHaveLength(8);
  });

  it("never folds what needs you", () => {
    const urgent = [view("asks", "needs-you", 5), view("broke", "failed", 6), view("read-me", "unread", 7)];
    const ranked = rankThreads([...many(20), ...urgent], NOW);
    for (const zoom of ["overview", "cards", "live"] as const) {
      const items = layoutFisheye(ranked, "idle-19", zoom, NOW);
      for (const t of urgent) expect(folded(items)).not.toContain(t.id);
    }
  });

  it("zoom levels", () => {
    const ranked = rankThreads([view("asks", "needs-you", 5), view("broke", "failed", 6), view("busy", "working", 1), ...many(10)], NOW);
    const overview = layoutFisheye(ranked, "asks", "overview", NOW);
    expect(rows(overview).some((r) => r.size === "chat")).toBe(false);
    expect(rows(overview).find((r) => r.thread.id === "busy")?.size).toBe("line");

    const live = layoutFisheye(ranked, "busy", "live", NOW);
    expect(rows(live).filter((r) => r.size === "chat").map((r) => r.thread.id)).toEqual(["busy"]);
    expect(rows(live).find((r) => r.thread.id === "asks")?.size).toBe("line");
  });

  it("starts each band with a heading", () => {
    const ranked = rankThreads([view("asks", "needs-you"), view("busy", "working")], NOW);
    const bands = layoutFisheye(ranked, "asks", "cards", NOW).flatMap((i) => (i.kind === "band" ? [i.band] : []));
    expect(bands).toEqual(["Waiting on you", "Working"]);
  });

  it("moves focus to the next thread waiting on you", () => {
    const ranked = rankThreads([view("first", "needs-you", 40), view("second", "needs-you", 10), view("busy", "working")], NOW);
    expect(nextFocus(ranked, "first")).toBe("second");
    expect(nextFocus(ranked.filter((t) => t.id !== "second"), "first")).toBe("first");
  });
});

describe("derive", () => {
  const base: SidebarThreadLike = {
    id: "thr_a", projectId: "p1", displayTitle: "Fix the slider", status: "idle", hasPendingInteraction: false,
    indicator: "none", isUnread: false, isHidden: false, isArchived: false, href: "/t/a", updatedAt: NOW, latestAttentionAt: NOW,
  };

  it("treats recent open cards as needing you", () => {
    const cards = { ...NO_EXTRAS, cards: { thr_a: 2 } };
    expect(stateOf(base, cards, NOW)).toBe("needs-you");
    expect(stateOf({ ...base, updatedAt: NOW - 3 * 24 * 60 * MIN }, cards, NOW)).toBe("idle");
    expect(stateOf({ ...base, status: "active" }, cards, NOW)).toBe("working");
    expect(stateOf({ ...base, hasPendingInteraction: true, status: "active" }, NO_EXTRAS, NOW)).toBe("needs-you");
  });

  it("reads failure, work, and unread", () => {
    expect(stateOf({ ...base, indicator: "unread-error" }, NO_EXTRAS, NOW)).toBe("failed");
    expect(stateOf(base, { ...NO_EXTRAS, failed: ["thr_a"] }, NOW)).toBe("failed");
    expect(stateOf({ ...base, status: "active" }, NO_EXTRAS, NOW)).toBe("working");
    expect(stateOf({ ...base, isUnread: true }, NO_EXTRAS, NOW)).toBe("unread");
    expect(stateOf(base, NO_EXTRAS, NOW)).toBe("idle");
  });

  it("drops hidden and archived threads and shortens project names", () => {
    const views = toThreadViews([base, { ...base, id: "h", isHidden: true }, { ...base, id: "x", isArchived: true }], { p1: "acme/widgets" }, NO_EXTRAS, NOW);
    expect(views.map((v) => [v.id, v.project])).toEqual([["thr_a", "widgets"]]);
  });

  it("falls back to status", () => {
    expect(lineFor(view("a", "working"))).toBe("Working…");
    expect(lineFor(view("a", "needs-you", 1, { cards: 3 }))).toBe("3 cards waiting for you");
    expect(lineFor(view("a", "idle", 1, { lastLine: "Merged" }))).toBe("Merged");
  });

  it("formats ages", () => {
    expect(ago(NOW, NOW)).toBe("now");
    expect(ago(NOW - 42 * MIN, NOW)).toBe("42m");
    expect(ago(NOW - 3 * 60 * MIN, NOW)).toBe("3h");
    expect(ago(NOW - 49 * 60 * MIN, NOW)).toBe("2d");
  });
});

describe("wheelStep", () => {
  const feed = (events: [number, number][]) => {
    let gesture = NO_GESTURE;
    const steps: number[] = [];
    for (const [delta, at] of events) {
      const result = wheelStep(gesture, delta, at);
      gesture = result.gesture;
      if (result.step) steps.push(result.step);
    }
    return steps;
  };

  it("steps once per gesture", () => {
    // A pinch apart: many small negative deltas, close together.
    expect(feed(Array.from({ length: 30 }, (_, i) => [-2, i * 16] as [number, number]))).toEqual([1]);
    // A wheel notch down zooms out.
    expect(feed([[100, 0]])).toEqual([-1]);
  });

  it("starts a new gesture after a pause", () => {
    expect(feed([[100, 0], [100, 50], [-100, 50 + QUIET_MS + 1]])).toEqual([-1, 1]);
  });

  it("ignores a nudge too small to mean anything", () => {
    expect(feed([[-3, 0], [2, 10]])).toEqual([]);
  });
});
