import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import type { StoredIssue, StoredMilestone } from "./github.js";
import { createIssueTable } from "../context/issue-record.js";
import { MIGRATIONS } from "../migrations.js";
import { createStore } from "./store.js";

function open() {
  const db = new Database(":memory:");
  for (const statement of MIGRATIONS) db.exec(statement);
  return createStore(db as never);
}

const milestone = (repo: string, number: number): StoredMilestone => ({
  repo,
  number,
  title: `Release ${number}`,
  url: `https://github.com/${repo}/milestone/${number}`,
  due: null,
  createdAt: 0,
  open: 0,
  closed: 0,
  issues: [],
});

describe("store", () => {
  it("replaces a repository's milestones, so a closed one is gone", () => {
    const store = open();
    store.replaceRepo("acme/widgets", [milestone("acme/widgets", 1), milestone("acme/widgets", 2)]);
    store.replaceRepo("acme/widgets", [milestone("acme/widgets", 2)]);
    expect(store.readAll().map((m) => m.number)).toEqual([2]);
    expect(store.readOne("ACME/Widgets", 2)?.title).toBe("Release 2");
  });

  it("drops the milestones of a repository no longer listed", () => {
    const store = open();
    store.replaceRepo("acme/widgets", [milestone("acme/widgets", 1)]);
    store.replaceRepo("acme/gadgets", [milestone("acme/gadgets", 1)]);
    store.finishSync([{ repo: "acme/gadgets", error: null }], 100, null);
    expect(store.readAll().map((m) => m.repo)).toEqual(["acme/gadgets"]);
    expect(store.readRepositories()).toEqual([{ repo: "acme/gadgets", error: null }]);
    expect(store.readMeta()).toEqual({ syncedAt: 100, lastError: null });
  });

  it("keeps the last sync time when a sync fails", () => {
    const store = open();
    store.finishSync([], 100, null);
    store.recordFailure("gh is not authenticated");
    expect(store.readMeta()).toEqual({ syncedAt: 100, lastError: "gh is not authenticated" });
  });
});

describe("a milestone's issues are the shared issue records", () => {
  const issue = (number: number, overrides: Partial<StoredIssue> = {}): StoredIssue => ({
    number,
    title: `Widget task ${number}`,
    url: `https://github.com/acme/widgets/issues/${number}`,
    open: true,
    notDone: false,
    assignees: ["octocat"],
    createdAt: Date.parse("2026-09-01T10:00:00Z"),
    closedAt: null,
    addedAt: Date.parse("2026-09-02T10:00:00Z"),
    standing: "review",
    stateReason: null,
    updatedAt: "2026-09-03T10:00:00Z",
    ...overrides,
  });

  function openDb() {
    const db = new Database(":memory:");
    for (const statement of MIGRATIONS) db.exec(statement);
    return db;
  }

  it("reads back each milestone's issues from the records", () => {
    const db = openDb();
    const store = createStore(db as never, () => 1_000);
    store.replaceRepo("acme/widgets", [{ ...milestone("acme/widgets", 1), issues: [issue(4, { labels: ["bug"], issueType: "Bug" }), issue(3, { open: false, notDone: true, stateReason: "NOT_PLANNED", closedAt: Date.parse("2026-09-04T10:00:00Z"), standing: "nobody" })] }]);
    expect(store.readOne("acme/widgets", 1)?.issues).toEqual([
      issue(3, { open: false, notDone: true, stateReason: "NOT_PLANNED", closedAt: Date.parse("2026-09-04T10:00:00Z"), standing: "nobody" }),
      issue(4, { labels: ["bug"], issueType: "Bug" }),
    ]);
    expect(createIssueTable(db as never).get("acme/widgets", 4)?.core).toMatchObject({ state: "OPEN", milestone: { number: 1 } });
  });

  it("shows another page's newer answer, and leaves out an issue it saw leave the milestone", () => {
    const db = openDb();
    const store = createStore(db as never, () => 1_000);
    store.replaceRepo("acme/widgets", [{ ...milestone("acme/widgets", 1), issues: [issue(4), issue(5)] }]);
    createIssueTable(db as never).write(
      [
        { repo: "acme/widgets", number: 4, core: { number: 4, title: "Closed", url: "u", state: "CLOSED", closedAt: "2026-09-05T10:00:00Z", updatedAt: "2026-09-05T10:00:00Z" } },
        { repo: "acme/widgets", number: 5, core: { number: 5, title: "Moved", url: "u", milestone: { number: 2 }, updatedAt: "2026-09-05T10:00:00Z" } },
      ],
      2_000,
    );
    expect(store.readOne("acme/widgets", 1)?.issues).toEqual([
      issue(4, { title: "Closed", url: "u", open: false, closedAt: Date.parse("2026-09-05T10:00:00Z"), standing: "nobody", updatedAt: "2026-09-05T10:00:00Z" }),
    ]);
  });

  it("still reads the issues a milestone saved before the records existed", () => {
    const db = openDb();
    db.prepare("INSERT INTO milestone_rows (repo, number, payload) VALUES (?, ?, ?)").run(
      "acme/widgets",
      1,
      JSON.stringify({ ...milestone("acme/widgets", 1), issues: [issue(4)] }),
    );
    expect(createStore(db as never).readOne("acme/widgets", 1)?.issues).toEqual([issue(4)]);
  });

  it("takes a repository no longer listed off the milestone list", () => {
    const db = openDb();
    const store = createStore(db as never, () => 1_000);
    store.replaceRepo("acme/gadgets", [{ ...milestone("acme/gadgets", 1), issues: [issue(4)] }]);
    store.finishSync([{ repo: "acme/widgets", error: null }], 1_000, null);
    expect(createIssueTable(db as never).readList("milestone")).toEqual([]);
  });
});
