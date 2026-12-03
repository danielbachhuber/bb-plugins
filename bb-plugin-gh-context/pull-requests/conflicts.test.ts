import { describe, expect, it } from "vitest";
import { conflictRows, conflictsPrompt, conflictsThreadTitle, homeRepo, type ConflictRow } from "./conflicts.js";

function row(overrides: Partial<ConflictRow> & Pick<ConflictRow, "number">): ConflictRow {
  return {
    repo: "acme/widgets",
    title: `Pull request ${overrides.number}`,
    url: `https://github.com/acme/widgets/pull/${overrides.number}`,
    flags: ["conflict"],
    baseRefName: "main",
    threadId: null,
    isDraft: false,
    group: "needs-action",
    waitingOn: [],
    approvedBy: [],
    awaitingReReview: false,
    unresolvedThreads: 0,
    lastCommentBy: null,
    commentedBy: [],
    notedBy: [],
    ...overrides,
  };
}

describe("conflictRows", () => {
  it("keeps Need you rows that conflict, and leaves out drafts, rows with a thread, and other flags", () => {
    const rows = [
      row({ number: 3 }),
      row({ number: 1, repo: "acme/gadgets" }),
      row({ number: 2, isDraft: true }),
      row({ number: 4, threadId: "thr_1" }),
      row({ number: 5, flags: ["ci-failing"] }),
    ];
    expect(conflictRows(rows).map((r) => `${r.repo}#${r.number}`)).toEqual(["acme/widgets#3", "acme/gadgets#1"]);
  });
});

describe("homeRepo", () => {
  it("picks the repository with the most rows, alphabetically on a tie", () => {
    expect(homeRepo([{ repo: "acme/widgets" }, { repo: "acme/gadgets" }, { repo: "acme/widgets" }])).toBe("acme/widgets");
    expect(homeRepo([{ repo: "acme/widgets" }, { repo: "acme/gadgets" }])).toBe("acme/gadgets");
    expect(homeRepo([])).toBeNull();
  });
});

describe("conflictsPrompt", () => {
  it("names the skill, each pull request with its base and stack, and each checkout", () => {
    const prompt = conflictsPrompt(
      [
        row({ number: 7 }),
        row({
          number: 9,
          baseRefName: "theme-colours",
          stack: {
            number: 20,
            position: 2,
            size: 2,
            entries: [
              { number: 8, title: "Base", url: "https://github.com/acme/widgets/pull/8", state: "open" },
              { number: 9, title: "Top", url: "https://github.com/acme/widgets/pull/9", state: "open" },
            ],
          },
        }),
        row({ number: 3, repo: "acme/gadgets" }),
      ],
      new Map([["acme/gadgets", "/src/gadgets"]]),
      "acme/widgets",
    );
    expect(prompt).toContain("Use the `resolve-pr-conflicts` skill");
    expect(prompt).toContain('- acme/widgets#7 "Pull request 7" (https://github.com/acme/widgets/pull/7): conflicts with `main`');
    expect(prompt).toContain("conflicts with `theme-colours`; in stack #20, position 2 of 2 from the bottom (#8, #9)");
    expect(prompt).toContain("- acme/widgets: this thread's own checkout");
    expect(prompt).toContain("- acme/gadgets: /src/gadgets");
  });
});

describe("conflictsThreadTitle", () => {
  it("counts the pull requests", () => {
    expect(conflictsThreadTitle(1)).toBe("Resolve conflicts on 1 pull request");
    expect(conflictsThreadTitle(4)).toBe("Resolve conflicts on 4 pull requests");
  });
});
