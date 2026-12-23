import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import type { IssueNode, PullRequestNode } from "./github";
import { MIGRATIONS } from "../../migrations.js";
import { createStore } from "./store";
import { createPullRequestTable, recordFromGh } from "../../context/pull-request-record.js";
import { authoredPullRequest } from "../../context/test-seed.js";
import { adoptDashboardPullRequests, adoptIssues } from "./adopt.js";
import { createIssueTable } from "../../context/issue-record.js";

function openDb() {
  const db = new Database(":memory:");
  for (const statement of MIGRATIONS) db.exec(statement);
  return db;
}

function openStore(now = () => 1_000) {
  return createStore(openDb(), now);
}

function node(overrides: Partial<PullRequestNode> = {}): PullRequestNode {
  return {
    id: "PR_1",
    number: 1,
    title: "Add retry to widget sync",
    url: "https://github.com/acme/widgets/pull/1",
    state: "OPEN",
    isDraft: false,
    createdAt: "2026-09-01T10:00:00Z",
    updatedAt: "2026-09-02T10:00:00Z",
    closedAt: null,
    mergedAt: null,
    assignees: { nodes: [] },
    author: { __typename: "User", login: "octocat" },
    reviews: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [
        {
          id: "PRR_1",
          state: "APPROVED",
          submittedAt: "2026-09-02T09:00:00Z",
          createdAt: "2026-09-02T09:00:00Z",
          author: { __typename: "User", login: "hubber" },
        },
      ],
    },
    timelineItems: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [
        {
          __typename: "ReviewRequestedEvent",
          id: "RRE_1",
          createdAt: "2026-09-01T11:00:00Z",
          actor: { login: "octocat" },
          requestedReviewer: { __typename: "User", login: "hubber" },
        },
      ],
    },
    ...overrides,
  };
}

describe("store", () => {
  it("round-trips a pull request with its reviews and timeline, in GitHub's shape", () => {
    const store = openStore();
    store.upsertPullRequests("acme/widgets", [node()]);
    const [pr] = store.readActivity("acme/widgets", Date.parse("2026-09-01T00:00:00Z"));
    expect(pr.number).toBe(1);
    expect(pr.author).toEqual({ __typename: "User", login: "octocat" });
    expect(pr.reviews.map((r) => r.id)).toEqual(["PRR_1"]);
    expect(pr.timelineItems.map((t) => t.id)).toEqual(["RRE_1"]);
    expect("reviews" in JSON.parse(store.rawPullRequest("PR_1") ?? "{}")).toBe(false);
  });

  it("replaces a pull request's fields on a second sync without duplicating children", () => {
    const store = openStore();
    store.upsertPullRequests("acme/widgets", [node()]);
    store.upsertPullRequests("acme/widgets", [node({ state: "MERGED", updatedAt: "2026-09-03T10:00:00Z" })]);
    const prs = store.readActivity("acme/widgets", 0);
    expect(prs).toHaveLength(1);
    expect(prs[0].state).toBe("MERGED");
    expect(prs[0].reviews).toHaveLength(1);
  });

  it("keeps size, merge commit, body, and closing issues, with closing issues as a plain list", () => {
    const store = openStore();
    store.upsertPullRequests("acme/widgets", [
      node({
        state: "MERGED",
        additions: 120,
        deletions: 30,
        changedFiles: 4,
        mergeCommit: { oid: "0123456789abcdef0123456789abcdef01234567" },
        body: "Fixes #7 and #9.",
        closingIssuesReferences: { nodes: [{ number: 7 }, { number: 9 }] },
      }),
    ]);
    const [pr] = store.readActivity("acme/widgets", 0);
    expect(pr).toMatchObject({
      additions: 120,
      deletions: 30,
      changedFiles: 4,
      mergeCommit: { oid: "0123456789abcdef0123456789abcdef01234567" },
      body: "Fixes #7 and #9.",
      closingIssuesReferences: [{ number: 7 }, { number: 9 }],
    });
  });

  it("keeps an unmerged pull request's null merge commit and empty closing list", () => {
    const store = openStore();
    store.upsertPullRequests("acme/widgets", [node({ mergeCommit: null, body: "", closingIssuesReferences: { nodes: [] } })]);
    const [pr] = store.readActivity("acme/widgets", 0);
    expect(pr.mergeCommit).toBeNull();
    expect(pr.body).toBe("");
    expect(pr.closingIssuesReferences).toEqual([]);
  });

  it("leaves the newer fields out of a row mirrored before the sync asked for them", () => {
    const store = openStore();
    store.upsertPullRequests("acme/widgets", [node()]);
    const [pr] = store.readActivity("acme/widgets", 0);
    expect(pr.additions).toBeUndefined();
    expect(pr.mergeCommit).toBeUndefined();
    expect(pr.closingIssuesReferences).toBeUndefined();
    expect("closingIssuesReferences" in JSON.parse(store.rawPullRequest("PR_1") ?? "{}")).toBe(false);
  });

  it("adds reviews fetched separately to the pull request they belong to", () => {
    const store = openStore();
    store.upsertPullRequests("acme/widgets", [node()]);
    store.upsertReviews("PR_1", [
      {
        id: "PRR_2",
        state: "COMMENTED",
        submittedAt: "2026-09-02T12:00:00Z",
        createdAt: "2026-09-02T12:00:00Z",
        author: { __typename: "User", login: "mona" },
      },
    ]);
    expect(store.readActivity("acme/widgets", 0)[0].reviews.map((r) => r.id)).toEqual(["PRR_1", "PRR_2"]);
  });

  it("reads only pull requests updated since the given time, and only for that repository", () => {
    const store = openStore();
    store.upsertPullRequests("acme/widgets", [node()]);
    store.upsertPullRequests("acme/gadgets", [node({ id: "PR_9", number: 9 })]);
    expect(store.readActivity("acme/widgets", Date.parse("2026-09-03T00:00:00Z"))).toHaveLength(0);
    expect(store.readActivity("acme/widgets", 0).map((pr) => pr.number)).toEqual([1]);
  });

  it("keeps sync progress per repository", () => {
    const store = openStore();
    const empty = { highWater: null, backfillCursor: null, backfillDone: false };
    expect(store.syncState("acme/widgets")).toEqual({ ...empty, issues: { ...empty }, syncedAt: null });
    store.saveSyncState("acme/widgets", {
      highWater: "2026-09-02T10:00:00Z",
      backfillCursor: "Y3Vyc29y",
      backfillDone: false,
      issues: { highWater: "2026-09-01T10:00:00Z", backfillCursor: "aXNzdWU", backfillDone: true },
      syncedAt: 123,
    });
    expect(store.syncState("acme/widgets").backfillCursor).toBe("Y3Vyc29y");
    // Issues keep their own marks, so one kind finishing does not move the other.
    expect(store.syncState("acme/widgets").issues).toEqual({
      highWater: "2026-09-01T10:00:00Z",
      backfillCursor: "aXNzdWU",
      backfillDone: true,
    });
    expect(store.syncState("acme/gadgets").highWater).toBeNull();
  });
});

describe("the shared pull request records", () => {
  it("saves each mirrored pull request as the record the pages and the banner read", () => {
    const db = openDb();
    createStore(db, () => 1_000).upsertPullRequests("acme/widgets", [node()]);
    const record = createPullRequestTable(db as never).get("acme/widgets", 1);
    expect(record?.core).toMatchObject({ id: "PR_1", title: "Add retry to widget sync", mergedAt: null });
    expect(record?.fetchedAt.core).toBe(1_000);
  });

  it("shows a sweep's newer answer, and keeps the fields only the Dashboard asks for", () => {
    const db = openDb();
    const store = createStore(db, () => 1_000);
    store.upsertPullRequests("acme/widgets", [node({ mergeCommit: null })]);
    createPullRequestTable(db as never).write(
      [recordFromGh("acme/widgets", { ...authoredPullRequest({ number: 1, title: "Retry widget sync twice" }), updatedAt: "2026-09-03T10:00:00Z" })],
      2_000,
    );
    const [pr] = store.readActivity("acme/widgets", 0);
    expect(pr).toMatchObject({
      title: "Retry widget sync twice",
      mergedAt: null,
      closedAt: null,
      mergeCommit: null,
      author: { __typename: "User", login: "octocat" },
    });
    expect(pr.reviews).toHaveLength(1);
  });

  it("lists only the pull requests the Dashboard mirrored", () => {
    const db = openDb();
    const store = createStore(db, () => 1_000);
    store.upsertPullRequests("acme/widgets", [node()]);
    createPullRequestTable(db as never).write([recordFromGh("acme/widgets", authoredPullRequest({ number: 2 }))], 1_000);
    expect(store.readActivity("acme/widgets", 0).map((pr) => pr.number)).toEqual([1]);
    expect(store.pullRequestCount("acme/widgets")).toBe(1);
  });
});

describe("adoptDashboardPullRequests", () => {
  const mirrored = (db: Database.Database, number: number, fields: Record<string, unknown>) =>
    db
      .prepare(`INSERT INTO dashboard_pull_requests (id, repository, number, updated_at, data) VALUES (?, 'Acme/Widgets', ?, ?, ?)`)
      .run(`PR_${number}`, number, fields.updatedAt, JSON.stringify({ id: `PR_${number}`, number, closedAt: null, ...fields }));

  // The migrations create the table; adoption drops it.
  const withMirrorTable = openDb;

  it("moves each mirrored pull request onto the Dashboard's list, and drops the table", () => {
    const db = withMirrorTable();
    mirrored(db, 2, { title: "Mirrored", state: "OPEN", updatedAt: "2026-09-02T10:00:00Z" });
    expect(adoptDashboardPullRequests(db)).toBe(1);
    expect(createPullRequestTable(db as never).get("acme/widgets", 2)?.core).toMatchObject({ title: "Mirrored", closedAt: null });
    expect(createStore(db).pullRequestCount("acme/widgets")).toBe(1);
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name = 'dashboard_pull_requests'`).get()).toBeUndefined();
    expect(adoptDashboardPullRequests(db)).toBe(0);
  });

  it("keeps the newer of a sweep's record and the mirror's, by GitHub's update time, with both sets of fields", () => {
    const db = withMirrorTable();
    const table = createPullRequestTable(db as never);
    const swept = (number: number, updatedAt: string) =>
      recordFromGh("acme/widgets", { ...authoredPullRequest({ number, title: "From the sweep" }), headRefOid: "abc", updatedAt });
    // Merged after the sweep saw it open.
    table.write([swept(1, "2026-09-02T10:00:00Z")], 5_000);
    mirrored(db, 1, { title: "Mirrored", state: "MERGED", mergedAt: "2026-09-03T10:00:00Z", updatedAt: "2026-09-03T10:00:00Z" });
    // Retitled after the mirror last saw it.
    table.write([swept(2, "2026-09-05T10:00:00Z")], 5_000);
    mirrored(db, 2, { title: "Mirrored", state: "OPEN", mergedAt: null, updatedAt: "2026-09-04T10:00:00Z" });
    adoptDashboardPullRequests(db);

    expect(table.get("acme/widgets", 1)?.core).toMatchObject({ title: "Mirrored", state: "MERGED", headRefOid: "abc" });
    expect(table.get("acme/widgets", 2)?.core).toMatchObject({ title: "From the sweep", state: "OPEN", mergedAt: null });
    expect(table.get("acme/widgets", 2)?.fetchedAt.core).toBe(5_000);
  });
});

function issueNode(number: number, overrides: Partial<IssueNode> = {}): IssueNode {
  return {
    id: `I_${number}`,
    number,
    title: `Widget problem ${number}`,
    url: `https://github.com/acme/widgets/issues/${number}`,
    state: "OPEN",
    createdAt: "2026-09-01T10:00:00Z",
    updatedAt: "2026-09-02T10:00:00Z",
    closedAt: null,
    assignees: { nodes: [{ login: "octocat" }] },
    author: { __typename: "User", login: "hubber" },
    timelineItems: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [{ __typename: "ClosedEvent", id: `CE_${number}`, createdAt: "2026-09-02T10:00:00Z" }],
    },
    ...overrides,
  };
}

describe("the shared issue records", () => {
  it("saves each mirrored issue as the record every page reads, with its events", () => {
    const db = openDb();
    const store = createStore(db, () => 1_000);
    store.upsertIssues("acme/widgets", [issueNode(5)]);
    expect(createIssueTable(db as never).get("acme/widgets", 5)?.core).toMatchObject({ id: "I_5", closedAt: null });
    const [issue] = store.readIssues("acme/widgets", 0);
    expect(issue).toMatchObject({ number: 5, assignees: [{ login: "octocat" }] });
    expect(issue.timelineItems).toHaveLength(1);
    expect(store.issueCount("acme/widgets")).toBe(1);
  });

  it("lists only the issues the Dashboard mirrored", () => {
    const db = openDb();
    const store = createStore(db, () => 1_000);
    store.upsertIssues("acme/widgets", [issueNode(5)]);
    createIssueTable(db as never).write([{ repo: "acme/widgets", number: 6, core: { number: 6, title: "t", url: "u", updatedAt: "2026-09-03T10:00:00Z" } }], 1_000);
    expect(store.readIssues("acme/widgets", 0).map((issue) => issue.number)).toEqual([5]);
  });
});

describe("adoptIssues", () => {
  it("moves the Issues page's rows and the Dashboard's issues onto their lists, and drops both tables", () => {
    const db = openDb();
    db.prepare(`INSERT INTO issue_rows (repo, number, payload) VALUES ('acme/widgets', 5, ?)`).run(
      JSON.stringify({
        repo: "acme/widgets",
        number: 5,
        title: "From the Issues page",
        url: "https://github.com/acme/widgets/issues/5",
        labels: ["bug"],
        createdAt: Date.parse("2026-09-01T10:00:00Z"),
        updatedAt: Date.parse("2026-09-01T12:00:00Z"),
        commentsCount: 2,
        blockedBy: 0,
        closingPr: null,
        subtasks: null,
        boardStatus: "Ready",
        onBoard: true,
      }),
    );
    // The Dashboard saw it closed later.
    db.prepare(`INSERT INTO dashboard_issues (id, repository, number, updated_at, data) VALUES ('I_5', 'Acme/Widgets', 5, ?, ?)`).run(
      "2026-09-02T10:00:00Z",
      JSON.stringify({ id: "I_5", number: 5, title: "From the Dashboard", url: "u", state: "CLOSED", closedAt: "2026-09-02T10:00:00Z", updatedAt: "2026-09-02T10:00:00Z", assignees: [] }),
    );
    expect(adoptIssues(db)).toEqual({ issuesPage: 1, dashboard: 1 });
    const record = createIssueTable(db as never).get("acme/widgets", 5);
    expect(record?.core).toMatchObject({ title: "From the Dashboard", state: "CLOSED", labels: ["bug"], commentsCount: 2 });
    expect(record?.board).toEqual({ onBoard: true, status: "Ready", board: null });
    expect(createStore(db).issueCount("acme/widgets")).toBe(1);
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name IN ('issue_rows', 'dashboard_issues')`).all()).toEqual([]);
    expect(adoptIssues(db)).toEqual({ issuesPage: 0, dashboard: 0 });
  });
});

describe("trimHistory", () => {
  const YEAR = 366 * 24 * 3_600_000;
  const now = Date.parse("2026-09-10T00:00:00Z");

  it("drops closed items GitHub last updated before the cutoff, with their reviews and events, and keeps open ones", () => {
    const db = openDb();
    const store = createStore(db, () => now);
    store.upsertPullRequests("acme/widgets", [
      node({ id: "PR_1", number: 1, state: "MERGED", updatedAt: "2023-01-01T00:00:00Z" }),
      node({ id: "PR_2", number: 2, state: "OPEN", updatedAt: "2023-01-01T00:00:00Z", reviews: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }, timelineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } }),
    ]);
    store.upsertIssues("acme/widgets", [
      issueNode(5, { state: "CLOSED", updatedAt: "2023-01-01T00:00:00Z" }),
      issueNode(6, { state: "CLOSED", updatedAt: "2026-01-01T00:00:00Z" }),
    ]);

    expect(store.trimHistory(2 * YEAR)).toEqual({ pullRequests: 1, issues: 1 });
    expect(store.readActivity("acme/widgets", 0).map((pr) => pr.number)).toEqual([2]);
    expect(store.readIssues("acme/widgets", 0).map((issue) => issue.number)).toEqual([6]);
    const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    expect(count("dashboard_pull_request_reviews")).toBe(0);
    expect(count("dashboard_pull_request_timeline_items")).toBe(0);
    expect(count("dashboard_issue_timeline_items")).toBe(1);
  });

  it("keeps everything at 0", () => {
    const store = createStore(openDb(), () => now);
    store.upsertIssues("acme/widgets", [issueNode(5, { state: "CLOSED", updatedAt: "2020-01-01T00:00:00Z" })]);
    expect(store.trimHistory(0)).toEqual({ pullRequests: 0, issues: 0 });
    expect(store.issueCount("acme/widgets")).toBe(1);
  });

  it("leaves the file alone while little of it is free", () => {
    expect(createStore(openDb()).reclaim()).toBe(0);
  });
});

describe("the repository the Dashboard shows", () => {
  const state = (syncedAt: number | null) => ({
    highWater: null,
    backfillCursor: null,
    backfillDone: true,
    issues: { highWater: null, backfillCursor: null, backfillDone: true },
    syncedAt,
  });

  it("remembers the one picked, and has none before", () => {
    const store = openStore();
    expect(store.selectedRepository()).toBeNull();
    store.selectRepository("acme/widgets");
    store.selectRepository("acme/gadgets");
    expect(store.selectedRepository()).toBe("acme/gadgets");
  });

  it("lists each repository a sync has started on, with when it last finished", () => {
    const store = openStore();
    store.saveSyncState("acme/widgets", state(500));
    store.saveSyncState("acme/gadgets", state(null));
    expect(store.mirroredRepositories()).toEqual([
      { repository: "acme/gadgets", syncedAt: null },
      { repository: "acme/widgets", syncedAt: 500 },
    ]);
  });

  it("forgets one repository's mirror and leaves the others", () => {
    const db = openDb();
    const store = createStore(db, () => 1_000);
    store.upsertPullRequests("acme/widgets", [node()]);
    store.upsertPullRequests("acme/gadgets", [node({ id: "PR_9", number: 9, reviews: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }, timelineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } })]);
    store.upsertIssues("acme/widgets", [issueNode(5)]);
    store.replaceTeams("acme/widgets", new Map([["core", ["octocat"]]]));
    store.saveSyncState("acme/widgets", state(500));
    store.saveSyncState("acme/gadgets", state(600));

    expect(store.forgetRepository("acme/widgets")).toEqual({ pullRequests: 1, issues: 1 });
    expect(store.readActivity("acme/widgets", 0)).toEqual([]);
    expect(store.readIssues("acme/widgets", 0)).toEqual([]);
    expect(store.readTeams("acme/widgets").size).toBe(0);
    expect(store.mirroredRepositories().map((m) => m.repository)).toEqual(["acme/gadgets"]);
    expect(store.readActivity("acme/gadgets", 0).map((pr) => pr.number)).toEqual([9]);
    const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    expect(count("dashboard_pull_request_reviews")).toBe(0);
    expect(count("dashboard_pull_request_timeline_items")).toBe(0);
  });
});
