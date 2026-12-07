import { describe, expect, it } from "vitest";

import { answerKeyOf, applyAnswered } from "./answered.js";
import type { ClassifiedRow } from "./types.js";

const COMMENT = {
  author: "hubber",
  avatarUrl: "https://avatars.example/hubber",
  path: "src/widget.ts",
  line: 12,
  excerpt: "Should this retry?",
  url: "https://github.com/acme/widgets/pull/7#discussion_c1",
};

function row(overrides: Partial<ClassifiedRow> = {}): ClassifiedRow {
  return {
    repo: "acme/widgets",
    number: 7,
    title: "Update the widget entry",
    url: "https://github.com/acme/widgets/pull/7",
    isDraft: false,
    flags: ["merge-ready"],
    group: "ready-to-merge",
    checks: { pass: 1, fail: 0, skip: 0, pending: 0, cancelled: 0, total: 1 },
    approvedBy: ["hubber"],
    commentedBy: ["hubber"],
    waitingOn: [],
    lastCommentBy: null,
    unresolvedThreads: 1,
    outdatedThreads: 0,
    repliedThreads: 0,
    unansweredBy: ["hubber"],
    unansweredComments: [COMMENT],
    answerKey: "c1",
    notedBy: [],
    awaitingReReview: false,
    ...overrides,
  };
}

describe("answerKeyOf", () => {
  it("is the last comment on each unanswered thread", () => {
    expect(answerKeyOf(row())).toBe("c1");
  });

  it("is null when every thread is answered", () => {
    expect(answerKeyOf(row({ repliedThreads: 1 }))).toBeNull();
  });

  it("is null for a row stored before the sweep read the comments", () => {
    expect(answerKeyOf(row({ answerKey: undefined }))).toBeNull();
  });
});

describe("applyAnswered", () => {
  it("counts the threads as replied while the mark matches", () => {
    expect(applyAnswered(row(), "c1")).toMatchObject({
      repliedThreads: 1,
      unansweredBy: [],
      unansweredComments: [],
      markedAnswered: 1,
    });
  });

  it("leaves the row alone once a new comment changes the key", () => {
    const changed = row({ answerKey: "c1,c9", unresolvedThreads: 2 });
    expect(applyAnswered(changed, "c1")).toBe(changed);
  });

  it("leaves a row with no mark alone", () => {
    const unmarked = row();
    expect(applyAnswered(unmarked, undefined)).toBe(unmarked);
  });
});
