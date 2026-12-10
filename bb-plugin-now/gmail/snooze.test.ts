import { describe, expect, test } from "vitest";

import type { NowList } from "../now/contract.js";
import type { Item } from "../now/types.js";
import { applySnoozes, canSnoozeTo, dueSnoozes, snoozeChoices, wakeAt, type Snooze } from "./snooze.js";

function email(id: string, activityAt: string, threadIds = [id]): Item {
  return {
    id: `gmail:${id}`,
    source: "gmail",
    title: `Email ${id}`,
    description: "",
    priority: null,
    due: null,
    deadline: null,
    activityAt,
    context: "Octocat",
    tags: [],
    url: `https://mail.google.com/mail/#inbox/${id}`,
    gmail: { threadIds, unread: false },
    github: null,
  };
}

function list(items: Item[], gmailOk = true): NowList {
  return {
    items,
    sources: [
      gmailOk
        ? { id: "gmail", name: "Gmail", state: "ok", query: "in:inbox", count: items.length }
        : { id: "gmail", name: "Gmail", state: "error", query: "in:inbox", message: "offline", kept: 0 },
    ],
    fetchedAt: "2026-09-24T09:30:00.000Z",
  };
}

function snooze(threadId: string, overrides: Partial<Snooze> = {}): Snooze {
  return {
    threadId,
    itemId: `gmail:${threadId}`,
    until: "2026-09-26T08:00:00.000Z",
    snoozedAt: "2026-09-24T09:00:00.000Z",
    wokeAt: null,
    ...overrides,
  };
}

describe("snoozeChoices", () => {
  test("offers tomorrow, Saturday, and next Monday", () => {
    // A Wednesday.
    expect(snoozeChoices(new Date(2026, 8, 23, 10))).toEqual([
      { label: "Tomorrow", day: "2026-09-24" },
      { label: "This weekend", day: "2026-09-26" },
      { label: "Next week", day: "2026-09-28" },
    ]);
  });

  test("offers a day once when two choices land on it", () => {
    // A Friday: the weekend is tomorrow.
    expect(snoozeChoices(new Date(2026, 8, 25, 10)).map((choice) => choice.label)).toEqual(["Tomorrow", "Next week"]);
    // A Saturday: the weekend is a week away.
    expect(snoozeChoices(new Date(2026, 8, 26, 10))).toContainEqual({ label: "This weekend", day: "2026-10-03" });
  });
});

describe("canSnoozeTo and wakeAt", () => {
  test("takes only a day after today, and ends at 8:00 that day", () => {
    const now = new Date(2026, 8, 24, 10);
    expect(canSnoozeTo("2026-09-24", now)).toBe(false);
    expect(canSnoozeTo("2026-09-25", now)).toBe(true);
    expect(new Date(wakeAt("2026-09-25")).getHours()).toBe(8);
    expect(new Date(wakeAt("2026-09-25")).getDate()).toBe(25);
  });
});

describe("dueSnoozes", () => {
  test("is the snoozes still away whose time has come", () => {
    const snoozes = [snooze("a"), snooze("b", { until: "2026-09-30T08:00:00.000Z" }), snooze("c", { wokeAt: "2026-09-26T08:05:00.000Z" })];
    expect(dueSnoozes(snoozes, new Date("2026-09-27T00:00:00Z")).map((each) => each.threadId)).toEqual(["a"]);
  });
});

describe("applySnoozes", () => {
  const now = new Date("2026-09-24T10:00:00Z");

  test("leaves out a row still snoozed, as a search past the inbox would find it, and counts it out", () => {
    const outcome = applySnoozes(list([email("a", "2026-09-24T08:00:00.000Z"), email("b", "2026-09-24T07:00:00.000Z")]), [snooze("a")], now);
    expect(outcome.list.items.map((item) => item.id)).toEqual(["gmail:b"]);
    expect(outcome.list.sources[0]).toMatchObject({ count: 1 });
    expect(outcome.replied).toEqual([]);
  });

  test("ends a snooze when the thread has a message newer than the snooze", () => {
    const outcome = applySnoozes(list([email("a", "2026-09-24T09:45:00.000Z")]), [snooze("a")], now);
    expect(outcome.list.items.map((item) => item.id)).toEqual(["gmail:a"]);
    expect(outcome.replied).toEqual(["a"]);
  });

  test("sorts a row that came back as if it had just arrived", () => {
    const outcome = applySnoozes(
      list([email("b", "2026-09-24T07:00:00.000Z"), email("a", "2026-09-20T08:00:00.000Z")]),
      [snooze("a", { wokeAt: "2026-09-24T08:00:00.000Z" })],
      now,
    );
    expect(outcome.list.items.map((item) => [item.id, item.activityAt])).toEqual([
      ["gmail:a", "2026-09-24T08:00:00.000Z"],
      ["gmail:b", "2026-09-24T07:00:00.000Z"],
    ]);
    expect(outcome.forget).toEqual([]);
  });

  test("forgets a thread that came back once it leaves the list or has led it for days, but not when Gmail failed", () => {
    const snoozes = [snooze("gone", { wokeAt: "2026-09-24T08:00:00.000Z" }), snooze("old", { wokeAt: "2026-09-20T08:00:00.000Z" })];
    const items = [email("old", "2026-09-19T08:00:00.000Z")];
    expect(applySnoozes(list(items), snoozes, now).forget).toEqual(["gone", "old"]);
    expect(applySnoozes(list(items, false), snoozes, now).forget).toEqual([]);
  });
});
