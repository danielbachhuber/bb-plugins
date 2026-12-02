import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { MIGRATIONS } from "../migrations.js";
import { createStore as createIssuesStore } from "../issues/store.js";
import { createStore as createPullRequestsStore } from "../pull-requests/store.js";
import { createStore as createReviewsStore } from "../reviews/store.js";

function migrated() {
  const db = new Database(":memory:");
  for (const statement of MIGRATIONS) db.exec(statement);
  return db;
}

describe("shared notes and seen counts", () => {
  it("shows a pull request's note on both the Reviews and Pull requests pages, and keeps issues apart", () => {
    const db = migrated();
    const reviews = createReviewsStore(db as never);
    const pullRequests = createPullRequestsStore(db as never);
    const issues = createIssuesStore(db as never);
    reviews.setNote("acme/widgets", 7, "Ask about the cache", 10);
    issues.setNote("acme/widgets", 7, "Not this one", 11, false);
    expect([...pullRequests.notes().values()]).toEqual(["Ask about the cache"]);
    pullRequests.setNote("acme/widgets", 7, "", 12);
    expect(reviews.notes().size).toBe(0);
    expect([...issues.notes().values()]).toEqual(["Not this one"]);
  });
});

describe("the migration into item_notes and item_seen", () => {
  it("merges each page's tables, the newer note and count winning, then drops them", () => {
    const db = new Database(":memory:");
    const split = MIGRATIONS.findIndex((statement) => statement.includes("CREATE TABLE IF NOT EXISTS item_notes"));
    for (const statement of MIGRATIONS.slice(0, split)) db.exec(statement);
    db.exec(`INSERT INTO review_notes VALUES ('acme/widgets', 7, 'Older', 10)`);
    db.exec(`INSERT INTO pull_request_notes VALUES ('acme/widgets', 7, 'Newer', 20)`);
    db.exec(`INSERT INTO issue_notes VALUES ('acme/widgets', 7, '', 30, 1)`);
    db.exec(`INSERT INTO review_seen VALUES ('acme/widgets', 7, 5, 40)`);
    db.exec(`INSERT INTO pull_request_seen VALUES ('acme/widgets', 7, 3, 30)`);
    for (const statement of MIGRATIONS.slice(split)) db.exec(statement);
    expect(db.prepare(`SELECT kind, body, on_hold FROM item_notes ORDER BY kind`).all()).toEqual([
      { kind: "issue", body: "", on_hold: 1 },
      { kind: "pull", body: "Newer", on_hold: 0 },
    ]);
    expect(db.prepare(`SELECT kind, comments FROM item_seen`).all()).toEqual([{ kind: "pull", comments: 5 }]);
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE '%_notes' OR name LIKE '%_seen'`).all()).toEqual([
      { name: "item_notes" },
      { name: "item_seen" },
    ]);
  });
});
