import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import type { PullRequestNode } from "./github";
import { MIGRATIONS } from "../../migrations.js";
import { createStore } from "./store";
import { createPullRequestTable, recordFromGh } from "../../context/pull-request-record.js";
import { authoredPullRequest } from "../../context/test-seed.js";
import { adoptDashboardPullRequests } from "./adopt.js";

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
