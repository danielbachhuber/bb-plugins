import Database from "better-sqlite3";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MIGRATIONS } from "./migrations.js";
import { REVIEW_SWEEP_IMPORT, importLegacyDatabase, legacyDatabasePath } from "./legacy-import.js";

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
    expect(db.prepare(`SELECT repo, number, body FROM review_notes`).all()).toEqual([
      { repo: "acme/widgets", number: 7, body: "Ask about the cache" },
    ]);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM review_seen`).get()).toEqual({ n: 2 });
    expect(db.prepare(`SELECT until FROM review_snoozes`).all()).toEqual([{ until: "2026-12-09" }]);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM review_rows`).get()).toEqual({ n: 0 });
  });

  it("runs once, and keeps a row already written here", () => {
    const { db } = pluginsDir(true);
    db.prepare(`INSERT INTO review_notes VALUES ('acme/widgets', 7, 'Newer note', 50)`).run();
    importLegacyDatabase(db, REVIEW_SWEEP_IMPORT, 100);
    db.prepare(`DELETE FROM review_seen`).run();
    expect(importLegacyDatabase(db, REVIEW_SWEEP_IMPORT, 200)).toEqual({ status: "already-imported" });
    expect(db.prepare(`SELECT body FROM review_notes`).all()).toEqual([{ body: "Newer note" }]);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM review_seen`).get()).toEqual({ n: 0 });
  });

  it("records a machine that never had the plugin, and leaves the database usable", () => {
    const { db } = pluginsDir(false);
    expect(importLegacyDatabase(db, REVIEW_SWEEP_IMPORT, 100)).toEqual({ status: "no-legacy-database" });
    expect(importLegacyDatabase(db, REVIEW_SWEEP_IMPORT, 200)).toEqual({ status: "already-imported" });
    expect(db.prepare(`PRAGMA database_list`).all()).toHaveLength(1);
  });
});
