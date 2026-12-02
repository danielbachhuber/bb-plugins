import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Copies what a retired sweep plugin knew about you into gh-context's own
 * database, once: notes, seen counts, snoozes and the like. The sweep's cached
 * listing is not copied, since the next sweep rebuilds it.
 *
 * bb keeps each plugin's database at `<plugins dir>/<plugin id>/data.db`, and
 * keeps it after the plugin is uninstalled, so the retired plugin's file sits
 * beside this one's directory.
 */
export interface LegacyTable {
  /** The table in the retired plugin's database. */
  from: string;
  /** The table here, already created by a migration. */
  to: string;
  /** Columns written here, and read by the same name there unless `select` says otherwise. */
  columns: readonly string[];
  /**
   * What to read there for each column, in the same order, when a table
   * changed shape on the way here. Constants in this file only, never input.
   */
  select?: readonly string[];
}

export interface LegacyImport {
  pluginId: string;
  tables: readonly LegacyTable[];
}

interface StatementLike {
  run(...params: unknown[]): { changes: number | bigint };
  get(...params: unknown[]): unknown;
}

export interface ImportDatabase {
  readonly name: string;
  prepare(sql: string): StatementLike;
  exec(sql: string): unknown;
}

export type ImportOutcome =
  | { status: "already-imported" }
  | { status: "no-legacy-database" }
  | { status: "imported"; copied: number };

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

function quoted(name: string): string {
  if (!IDENTIFIER.test(name)) throw new Error(`not a table or column name: ${name}`);
  return `"${name}"`;
}

/** Where a sibling plugin's database would be, beside this plugin's. */
export function legacyDatabasePath(ownDatabasePath: string, pluginId: string): string {
  return join(dirname(dirname(ownDatabasePath)), pluginId, "data.db");
}

/**
 * Copies each table's rows across, keeping a row already here, and records the
 * import so it never runs again. A retired plugin with no database, such as on
 * a machine that never installed it, is recorded too.
 */
export function importLegacyDatabase(
  db: ImportDatabase,
  spec: LegacyImport,
  now: number,
  path = legacyDatabasePath(db.name, spec.pluginId),
): ImportOutcome {
  if (db.prepare(`SELECT 1 FROM legacy_imports WHERE plugin_id = ?`).get(spec.pluginId) !== undefined) {
    return { status: "already-imported" };
  }
  const record = db.prepare(
    `INSERT INTO legacy_imports (plugin_id, imported_at, copied) VALUES (?, ?, ?)`,
  );
  if (!existsSync(path)) {
    record.run(spec.pluginId, now, 0);
    return { status: "no-legacy-database" };
  }

  // ATTACH cannot run inside a transaction, so it brackets one.
  db.prepare(`ATTACH DATABASE ? AS legacy`).run(path);
  let copied = 0;
  try {
    db.exec("BEGIN");
    try {
      for (const table of spec.tables) {
        const exists = db
          .prepare(`SELECT 1 FROM legacy.sqlite_master WHERE type = 'table' AND name = ?`)
          .get(table.from);
        if (exists === undefined) continue;
        const columns = table.columns.map(quoted).join(", ");
        const select = table.select?.join(", ") ?? columns;
        const result = db
          .prepare(
            `INSERT OR IGNORE INTO main.${quoted(table.to)} (${columns})
             SELECT ${select} FROM legacy.${quoted(table.from)}`,
          )
          .run();
        copied += Number(result.changes);
      }
      record.run(spec.pluginId, now, copied);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.exec("DETACH DATABASE legacy");
  }
  return { status: "imported", copied };
}

const SEEN_COLUMNS = ["repo", "kind", "number", "comments", "seen_at"] as const;

/** A sweep's notes on pull requests, into the notes every page shares. */
const pullNotes: LegacyTable = {
  from: "notes",
  to: "item_notes",
  columns: ["repo", "kind", "number", "body", "updated_at"],
  select: ["repo", "'pull'", "number", "body", "updated_at"],
};

/** A sweep's seen comment counts on pull requests, likewise. */
const pullSeen: LegacyTable = {
  from: "seen",
  to: "item_seen",
  columns: SEEN_COLUMNS,
  select: ["repo", "'pull'", "number", "comments", "seen_at"],
};

/** Review Sweep's notes, seen counts, and snoozes. */
export const REVIEW_SWEEP_IMPORT: LegacyImport = {
  pluginId: "review-sweep",
  tables: [
    pullNotes,
    pullSeen,
    { from: "review_snoozes", to: "review_snoozes", columns: ["repo", "number", "until", "snoozed_at"] },
  ],
};

/** PR Sweep's notes, seen counts, and dismissed checks. */
export const PR_SWEEP_IMPORT: LegacyImport = {
  pluginId: "pr-sweep",
  tables: [
    pullNotes,
    pullSeen,
    { from: "dismissals", to: "pull_request_dismissals", columns: ["repo", "number", "fingerprint", "dismissed_at"] },
  ],
};

/** Issue Sweep's notes and holds, seen counts, and its record of board moves. */
export const ISSUE_SWEEP_IMPORT: LegacyImport = {
  pluginId: "issue-sweep",
  tables: [
    {
      from: "notes",
      to: "item_notes",
      columns: ["repo", "kind", "number", "body", "updated_at", "on_hold"],
      select: ["repo", "'issue'", "number", "body", "updated_at", "on_hold"],
    },
    { from: "seen", to: "item_seen", columns: SEEN_COLUMNS, select: ["repo", "'issue'", "number", "comments", "seen_at"] },
    { from: "board_auto", to: "issue_board_auto", columns: ["repo", "number", "status", "applied_at"] },
    { from: "status_moves", to: "issue_status_moves", columns: ["repo", "number", "moved_at"] },
  ],
};

const LINK_COLUMNS = ["thread_id", "repo", "kind", "number", "source", "created_at"] as const;

/** Milestone Sweep's record of the threads started from an issue's row, as thread links. */
export const MILESTONE_SWEEP_IMPORT: LegacyImport = {
  pluginId: "milestone-sweep",
  tables: [
    {
      from: "threads",
      to: "thread_links",
      columns: LINK_COLUMNS,
      select: ["thread_id", "lower(repo)", "'issue'", "number", "'spawned:milestone-sweep'", "0"],
    },
  ],
};

/**
 * Contributor Dashboard's whole mirror and how far its sync had got, so the
 * page opens with what it had and only catches up, rather than backfilling
 * two years of history against GitHub's hourly budget again.
 */
export const CONTRIBUTOR_DASHBOARD_IMPORT: LegacyImport = {
  pluginId: "contributor-dashboard",
  tables: [
    { from: "pull_requests", to: "dashboard_pull_requests", columns: ["id", "repository", "number", "updated_at", "data"] },
    { from: "pull_request_reviews", to: "dashboard_pull_request_reviews", columns: ["id", "pull_request_id", "data"] },
    { from: "pull_request_timeline_items", to: "dashboard_pull_request_timeline_items", columns: ["id", "pull_request_id", "data"] },
    {
      from: "sync_state",
      to: "dashboard_sync_state",
      columns: [
        "repository",
        "high_water",
        "backfill_cursor",
        "backfill_done",
        "synced_at",
        "issue_high_water",
        "issue_backfill_cursor",
        "issue_backfill_done",
      ],
    },
    { from: "issues", to: "dashboard_issues", columns: ["id", "repository", "number", "updated_at", "data"] },
    { from: "issue_timeline_items", to: "dashboard_issue_timeline_items", columns: ["id", "issue_id", "data"] },
    {
      from: "threads",
      to: "thread_links",
      columns: LINK_COLUMNS,
      select: ["thread_id", "lower(repository)", "kind", "number", "'spawned:contributor-dashboard'", "started_at"],
    },
    { from: "releases", to: "dashboard_releases", columns: ["id", "repository", "created_at", "data"] },
    { from: "teams", to: "dashboard_teams", columns: ["repository", "slug", "members"] },
    { from: "milestones", to: "dashboard_milestones", columns: ["repository", "number", "data"] },
  ],
};
