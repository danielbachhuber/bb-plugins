import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { MIGRATIONS } from "../migrations.js";
import { createStore } from "./store.js";
import type { ClassifiedRow, SweepResult } from "./types.js";
import { authoredSweep } from "../context/test-seed.js";
import { createPullRequestTable } from "../context/pull-request-record.js";

function freshStore() {
  const db = new Database(":memory:");
  for (const statement of MIGRATIONS) db.exec(statement);
  return { db, store: createStore(db as never) };
}

function row(overrides: Partial<ClassifiedRow> = {}): ClassifiedRow {
  return {
    repo: "acme/widgets",
    number: 1,
    title: "Add the widget endpoint",
    url: "https://github.com/acme/widgets/pull/1",
    isDraft: false,
    flags: ["conflict"],
    group: "needs-action",
    checks: { pass: 1, fail: 0, skip: 0, pending: 0, cancelled: 0, total: 1 },
    approvedBy: [],
    commentedBy: [],
    waitingOn: [],
    awaitingReReview: false,
    ...overrides,
  };
}

function sweep(byRepo: Record<string, ClassifiedRow[]>, overrides: Partial<SweepResult> = {}): SweepResult {
  const records: NonNullable<SweepResult["records"]> = [];
  const extras: NonNullable<SweepResult["extras"]> = [];
  for (const [repo, rows] of Object.entries(byRepo)) {
    const swept = authoredSweep(repo, rows);
    records.push(...swept.records);
    extras.push(...swept.extras);
  }
  return {
    rows: [],
    repos: Object.keys(byRepo),
    failedRepos: [],
    skippedRepos: [],
    truncated: false,
    sweptAt: 1_700_000_000_000,
    records,
    extras,
    ...overrides,
  };
}

describe("store", () => {
  it("classifies each row from its shared record when read", () => {
    const { store } = freshStore();
    store.replaceAll(sweep({ "acme/widgets": [row({ approvedBy: ["hubber"], flags: [] })] }));
    expect(store.readRows()[0]).toMatchObject({
      repo: "acme/widgets",
      approvedBy: ["hubber"],
      flags: ["merge-ready"],
      checks: { pass: 1, total: 1 },
    });
  });

  it("shows a newer answer about the pull request without waiting for the next sweep", () => {
    const { db, store } = freshStore();
    store.replaceAll(sweep({ "acme/widgets": [row()] }));
    expect(store.readRows()[0]!.flags).toContain("conflict");

    // The banner saves bb's PR status after a push resolves the conflict.
    createPullRequestTable(db as never).writeMergeability(
      "acme/widgets",
      1,
      { mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" },
      1_700_000_000_001,
    );
    expect(store.readRows()[0]!.flags).not.toContain("conflict");
  });

  it("drops repositories that no longer have open pull requests", () => {
    const { store } = freshStore();
    store.replaceAll(sweep({ "acme/gone": [row({ repo: "acme/gone", number: 9 })] }));
    store.replaceAll(sweep({ "acme/widgets": [row({ number: 1 })] }));
    expect(store.readRows().map((entry) => entry.repo)).toEqual(["acme/widgets"]);
  });

  it("keeps a failed repository's previous rows", () => {
    const { store } = freshStore();
    store.replaceAll(sweep({ "acme/flaky": [row({ repo: "acme/flaky", number: 5 })] }));
    store.replaceAll(sweep({ "acme/widgets": [row({ number: 1 })] }, { failedRepos: ["acme/flaky"] }));
    expect(store.readRows().map((entry) => entry.repo).sort()).toEqual(["acme/flaky", "acme/widgets"]);
  });

  it("keeps the last stacks when a sweep's stack lookup failed", () => {
    const { store } = freshStore();
    const stack = {
      number: 3,
      position: 1,
      size: 2,
      entries: [{ number: 1, title: "One", url: "https://github.com/acme/widgets/pull/1", state: "open" as const, approved: false }],
    };
    store.replaceAll(sweep({ "acme/widgets": [row({ stack })] }));
    const failed = sweep({ "acme/widgets": [row()] });
    for (const record of failed.records!) delete record.stack;
    store.replaceAll({ ...failed, sweptAt: 1_700_000_000_500 });
    expect(store.readRows()[0]!.stack).toEqual(stack);
  });

  it("records sweep metadata and clears the previous error on success", () => {
    const { store } = freshStore();
    store.recordFailure("network down");
    expect(store.readMeta().lastError).toBe("network down");

    store.replaceAll(
      sweep({}, { failedRepos: ["acme/flaky"], failureReasons: { "acme/flaky": "HTTP 502: Bad Gateway" }, truncated: true }),
    );
    expect(store.readMeta()).toMatchObject({
      sweptAt: 1_700_000_000_000,
      failedRepos: ["acme/flaky"],
      failureReasons: { "acme/flaky": "HTTP 502: Bad Gateway" },
      skippedRepos: [],
      truncated: true,
      lastError: null,
    });
  });

  it("reports an empty meta before the first sweep", () => {
    expect(freshStore().store.readMeta()).toMatchObject({ sweptAt: null, lastError: null });
  });
});

describe("notes", () => {
  it("saves a note and reads it back by pull request", () => {
    const { store } = freshStore();
    store.setNote("acme/widgets", 12, "Ask octocat about the retry", 1);
    expect(store.notes().get("acme/widgets#12")).toBe("Ask octocat about the retry");
  });

  it("replaces a note rather than keeping two", () => {
    const { store } = freshStore();
    store.setNote("acme/widgets", 12, "First", 1);
    store.setNote("acme/widgets", 12, "Second", 2);
    expect([...store.notes().values()]).toEqual(["Second"]);
  });

  it("deletes the note when the new text is empty, rather than saving blank text", () => {
    const { store } = freshStore();
    store.setNote("acme/widgets", 12, "First", 1);
    store.setNote("acme/widgets", 12, "   ", 2);
    expect(store.notes().has("acme/widgets#12")).toBe(false);
  });

  it("keys by repository as well as number", () => {
    const { store } = freshStore();
    store.setNote("acme/widgets", 12, "Widgets", 1);
    store.setNote("acme/gadgets", 12, "Gadgets", 1);
    expect(store.notes().get("acme/gadgets#12")).toBe("Gadgets");
  });
});

describe("seen comment counts", () => {
  it("records the count on first sight, so a first sync shows nothing new", () => {
    const { store } = freshStore();
    store.recordSeen([row({ number: 12, commentsCount: 5 })], 1);
    expect(store.seenCounts().get("acme/widgets#12")).toBe(5);
  });

  it("never moves a count it already has on a later sweep", () => {
    const { store } = freshStore();
    store.recordSeen([row({ number: 12, commentsCount: 5 })], 1);
    store.recordSeen([row({ number: 12, commentsCount: 8 })], 2);
    expect(store.seenCounts().get("acme/widgets#12")).toBe(5);
  });

  it("moves the count up on a sweep when the newest comment is the author's own", () => {
    const { store } = freshStore();
    store.recordSeen([row({ number: 12, commentsCount: 1 })], 1);
    store.recordSeen([row({ number: 12, commentsCount: 2, newestCommentIsMine: true })], 2);
    expect(store.seenCounts().get("acme/widgets#12")).toBe(2);
  });

  it("moves the count up to the current one when the pull request is opened", () => {
    const { store } = freshStore();
    store.recordSeen([row({ number: 12, commentsCount: 5 })], 1);
    store.markSeen("acme/widgets", 12, 8, 2);
    expect(store.seenCounts().get("acme/widgets#12")).toBe(8);
  });

  it("marks a pull request seen that no sweep has recorded yet", () => {
    const { store } = freshStore();
    store.markSeen("acme/widgets", 12, 3, 1);
    expect(store.seenCounts().get("acme/widgets#12")).toBe(3);
  });

  it("records a dismissal of failing checks and clears it again", () => {
    const { store } = freshStore();
    store.setDismissal("acme/widgets", 7, "abc123:validate", 1);
    expect(store.dismissals().get("acme/widgets#7")).toBe("abc123:validate");
    store.setDismissal("acme/widgets", 7, "def456:validate", 2);
    expect(store.dismissals().get("acme/widgets#7")).toBe("def456:validate");
    store.setDismissal("acme/widgets", 7, null, 3);
    expect(store.dismissals().has("acme/widgets#7")).toBe(false);
  });

  it("records a Mark answered, and prunes it once the threads change or the pull request leaves", () => {
    const { store } = freshStore();
    store.setAnswered("acme/widgets", 7, "c1", 1);
    store.setAnswered("acme/widgets", 8, "c2", 1);
    store.setAnswered("acme/widgets", 9, "c3", 1);
    store.setAnswered("acme/gadgets", 1, "c4", 1);
    expect(store.answered().get("acme/widgets#7")).toBe("c1");

    store.pruneAnswered(
      [row({ number: 7, answerKey: "c1" }), row({ number: 8, answerKey: "c2,c5" })],
      ["acme/gadgets"],
    );
    // 7 still matches; 8 has a new comment; 9 left the list; gadgets failed to sweep, so it stays.
    expect([...store.answered().keys()].sort()).toEqual(["acme/gadgets#1", "acme/widgets#7"]);

    store.setAnswered("acme/widgets", 7, null, 2);
    expect(store.answered().has("acme/widgets#7")).toBe(false);
  });
});
