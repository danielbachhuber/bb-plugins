import { describe, expect, it } from "vitest";

import { lineFor, NO_EXTRAS, plainText, stateOf, toThreadViews, type SidebarThreadLike } from "./derive";
import { ago, nextFocus, rankThreads, RECENT_MS } from "./sort";
import type { ThreadState, ThreadView } from "./types";

const NOW = 1_800_000_000_000;
const MIN = 60_000;

function view(id: string, state: ThreadState, minutesAgo = 10, extra: Partial<ThreadView> = {}): ThreadView {
  return { id, title: id, project: "widgets", state, since: NOW - minutesAgo * MIN, updatedAt: NOW - minutesAgo * MIN, goal: null, cards: 0, lastLine: null, href: `/t/${id}`, ...extra };
}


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

describe("nextFocus", () => {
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

  it("shows a markdown line as plain text", () => {
    expect(plainText("- **Justin's screenshot:** see [the PR](https://example.com/1)")).toBe("Justin's screenshot: see the PR");
    expect(plainText("Run `npm test` again")).toBe("Run npm test again");
  });

  it("formats ages", () => {
    expect(ago(NOW, NOW)).toBe("now");
    expect(ago(NOW - 42 * MIN, NOW)).toBe("42m");
    expect(ago(NOW - 3 * 60 * MIN, NOW)).toBe("3h");
    expect(ago(NOW - 49 * 60 * MIN, NOW)).toBe("2d");
  });
});
