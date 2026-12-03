import Database from "better-sqlite3";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MIGRATIONS } from "./migrations.js";
import { MILESTONE_SWEEP_IMPORT, REVIEW_SWEEP_IMPORT, importLegacyDatabase, legacyDatabasePath } from "./legacy-import.js";

/** A plugins directory with gh-context's database and, optionally, Review Sweep's. */
function pluginsDir(withLegacy: boolean) {
  const root = mkdtempSync(join(tmpdir(), "gh-context-import-"));
  mkdirSync(join(root, "gh-context"));
  const db = new Database(join(root, "gh-context", "data.db"));
  for (const statement of MIGRATIONS) db.exec(statement);
  if (withLegacy) {
    mkdirSync(join(root, "review-sweep"));
    const legacy = new Database(join(root, "review-sweep", "data.db"));
    legacy.exec(`CREATE TABLE notes (repo TEXT, number INTEGER, body TEXT, updated_at INTEGER, PRIMARY KEY (repo, number))`);
    legacy.exec(`CREATE TABLE seen (repo TEXT, number INTEGER, comments INTEGER, seen_at INTEGER, PRIMARY KEY (repo, number))`);
    legacy.exec(`CREATE TABLE review_snoozes (repo TEXT, number INTEGER, until TEXT, snoozed_at INTEGER, PRIMARY KEY (repo, number))`);
    legacy.exec(`CREATE TABLE rows (repo TEXT, number INTEGER, payload TEXT)`);
    legacy.prepare(`INSERT INTO notes VALUES ('acme/widgets', 7, 'Ask about the cache', 10)`).run();
    legacy.prepare(`INSERT INTO seen VALUES ('acme/widgets', 7, 3, 11)`).run();
    legacy.prepare(`INSERT INTO seen VALUES ('acme/gadgets', 2, 0, 12)`).run();
    legacy.prepare(`INSERT INTO review_snoozes VALUES ('acme/widgets', 8, '2026-12-09', 13)`).run();
    legacy.prepare(`INSERT INTO rows VALUES ('acme/widgets', 7, '{}')`).run();
    legacy.close();
  }
  return { root, db };
}

describe("legacyDatabasePath", () => {
  it("finds a sibling plugin's database beside this one's directory", () => {
    expect(legacyDatabasePath("/data/plugins/gh-context/data.db", "review-sweep")).toBe(
      "/data/plugins/review-sweep/data.db",
    );
  });
});

describe("importLegacyDatabase", () => {
  it("copies Review Sweep's notes, seen counts, and snoozes, and not its cached rows", () => {
    const { db } = pluginsDir(true);
    expect(importLegacyDatabase(db, REVIEW_SWEEP_IMPORT, 100)).toEqual({ status: "imported", copied: 4 });
    expect(db.prepare(`SELECT repo, number, body FROM item_notes`).all()).toEqual([
      { repo: "acme/widgets", number: 7, body: "Ask about the cache" },
    ]);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM item_seen`).get()).toEqual({ n: 2 });
    expect(db.prepare(`SELECT until FROM review_snoozes`).all()).toEqual([{ until: "2026-12-09" }]);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM pull_request_lists`).get()).toEqual({ n: 0 });
  });

  it("runs once, and keeps a row already written here", () => {
    const { db } = pluginsDir(true);
    db.prepare(`INSERT INTO item_notes (repo, kind, number, body, updated_at) VALUES ('acme/widgets', 'pull', 7, 'Newer note', 50)`).run();
    importLegacyDatabase(db, REVIEW_SWEEP_IMPORT, 100);
    db.prepare(`DELETE FROM item_seen`).run();
    expect(importLegacyDatabase(db, REVIEW_SWEEP_IMPORT, 200)).toEqual({ status: "already-imported" });
    expect(db.prepare(`SELECT body FROM item_notes`).all()).toEqual([{ body: "Newer note" }]);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM item_seen`).get()).toEqual({ n: 0 });
  });

  it("records a machine that never had the plugin, and leaves the database usable", () => {
    const { db } = pluginsDir(false);
    expect(importLegacyDatabase(db, REVIEW_SWEEP_IMPORT, 100)).toEqual({ status: "no-legacy-database" });
    expect(importLegacyDatabase(db, REVIEW_SWEEP_IMPORT, 200)).toEqual({ status: "already-imported" });
    expect(db.prepare(`PRAGMA database_list`).all()).toHaveLength(1);
  });
});

describe("moving the pages' thread records into thread_links", () => {
  it("copies the Dashboard's and Milestones page's records, then drops their tables", () => {
    const db = new Database(":memory:");
    const split = MIGRATIONS.findIndex((statement) => statement.includes("'spawned:contributor-dashboard'"));
    for (const statement of MIGRATIONS.slice(0, split)) db.exec(statement);
    db.prepare(`INSERT INTO dashboard_threads VALUES ('Acme/Widgets', 'pull', 7, 'thr_dash', 50)`).run();
    db.prepare(`INSERT INTO milestone_threads VALUES ('acme/widgets', 12, 'thr_mile')`).run();
    for (const statement of MIGRATIONS.slice(split)) db.exec(statement);
    expect(db.prepare(`SELECT thread_id, repo, kind, number, source, created_at FROM thread_links ORDER BY thread_id`).all()).toEqual([
      { thread_id: "thr_dash", repo: "acme/widgets", kind: "pull", number: 7, source: "spawned:contributor-dashboard", created_at: 50 },
      { thread_id: "thr_mile", repo: "acme/widgets", kind: "issue", number: 12, source: "spawned:milestone-sweep", created_at: 0 },
    ]);
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name IN ('dashboard_threads', 'milestone_threads')`).all()).toEqual([]);
  });

  it("imports Milestone Sweep's threads straight into thread_links", () => {
    const root = mkdtempSync(join(tmpdir(), "gh-context-import-"));
    mkdirSync(join(root, "gh-context"));
    mkdirSync(join(root, "milestone-sweep"));
    const db = new Database(join(root, "gh-context", "data.db"));
    for (const statement of MIGRATIONS) db.exec(statement);
    const legacy = new Database(join(root, "milestone-sweep", "data.db"));
    legacy.exec(`CREATE TABLE threads (repo TEXT, number INTEGER, thread_id TEXT, PRIMARY KEY (repo, number))`);
    legacy.prepare(`INSERT INTO threads VALUES ('Acme/Widgets', 12, 'thr_mile')`).run();
    legacy.close();
    expect(importLegacyDatabase(db, MILESTONE_SWEEP_IMPORT, 100)).toEqual({ status: "imported", copied: 1 });
    expect(db.prepare(`SELECT thread_id, repo, kind, number, source FROM thread_links`).all()).toEqual([
      { thread_id: "thr_mile", repo: "acme/widgets", kind: "issue", number: 12, source: "spawned:milestone-sweep" },
    ]);
  });
});
