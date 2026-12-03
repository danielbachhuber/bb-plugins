/**
 * The storage both shared record tables use: one row per GitHub item, keyed
 * by lowercased repository and number, split into groups of fields that each
 * have their own fetch time, plus a table of which items are on each page's
 * list.
 *
 * A group is replaced only by an answer at least as new as the one it holds.
 * The core group is merged instead, field by field, so a writer that asks
 * GitHub for fewer fields keeps the ones another writer saved; see mergeCore.
 */

interface StatementLike {
  run(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
}

export interface DatabaseLike {
  prepare(sql: string): StatementLike;
  transaction<T extends (...args: never[]) => unknown>(fn: T): T;
}

/** An item on one of the pages' lists, with what only that page reads. */
export interface ListMember<Extra> {
  repo: string;
  number: number;
  extra: Extra;
}

/**
 * How long a record on no list is kept: long enough for the banner of a
 * thread on that item to draw from it again.
 */
export const KEEP_UNLISTED_MS = 24 * 60 * 60_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Two answers about an item's core fields, merged: every field `newer` has
 * replaces the one in `older`, and a field only `older` has is kept. An
 * object field, such as the author, is merged the same way, so a writer that
 * does not ask for a bot's `__typename` keeps the one another writer saved. A
 * null is a value, not a deletion.
 */
export function mergeCore<T extends object>(older: T, newer: T): T {
  const merged = { ...older } as { [key: string]: unknown };
  for (const [key, value] of Object.entries(newer)) {
    if (value === undefined) continue;
    const before = merged[key];
    merged[key] = isPlainObject(before) && isPlainObject(value) ? { ...before, ...value } : value;
  }
  return merged as unknown as T;
}

/**
 * Whether an answer about an item's core is newer than the stored one: by
 * GitHub's own update time when both have one and they differ, since a
 * record fetched late can still describe the item as it was earlier, and
 * otherwise by when each was fetched.
 */
export function isNewer(
  incoming: { updatedAt?: string },
  incomingAt: number,
  stored: { updatedAt?: string },
  storedAt: number,
): boolean {
  const a = Date.parse(incoming.updatedAt ?? "");
  const b = Date.parse(stored.updatedAt ?? "");
  if (!Number.isNaN(a) && !Number.isNaN(b) && a !== b) return a > b;
  return incomingAt >= storedAt;
}

export type StoredRecord<Record, Group extends string> = Record & {
  /** When each group was fetched, absent for a group never written. */
  fetchedAt: Partial<{ [G in Group]: number }>;
};

export interface RecordTable<Record extends { repo: string; number: number }, Group extends string, List extends string> {
  /** Writes every group each record carries, as fetched at `at`. */
  write(records: readonly Record[], at: number): void;
  get(repo: string, number: number): StoredRecord<Record, Group> | null;
  /**
   * Replaces a list's members, except those in `keepRepos`, whose fetch
   * failed, so a partial sweep never blanks them.
   */
  replaceList<Extra>(list: List, members: readonly ListMember<Extra>[], keepRepos?: readonly string[]): void;
  /** Replaces one repository's members of a list, leaving the others. */
  replaceListRepo<Extra>(list: List, repo: string, members: readonly ListMember<Extra>[]): void;
  /** Takes every member of the repositories not in `repos` off a list. */
  keepListRepos(list: List, repos: readonly string[]): void;
  /** Adds members to a list, keeping the ones it has. */
  addToList<Extra>(list: List, members: readonly ListMember<Extra>[]): void;
  /** A list's members, each with its record; a member whose record is missing is left out. */
  readList<Extra>(list: List): Array<{ member: ListMember<Extra>; record: StoredRecord<Record, Group> }>;
}

export interface RecordTableNames<Group extends string> {
  /** The records' table, such as `pull_requests`. */
  table: string;
  /** Its lists' table, such as `pull_request_lists`. */
  lists: string;
  /** Every group of fields, the first of them `core`. */
  groups: readonly Group[];
}

export function createRecordTable<
  Record extends { repo: string; number: number },
  Group extends string,
  List extends string,
>(db: DatabaseLike, { table, lists, groups }: RecordTableNames<Group>): RecordTable<Record, Group, List> {
  const columns = (group: string): [string, string] => [group, `${group}_at`];
  const groupColumns = groups.flatMap(columns);
  const upsert = db.prepare(
    `INSERT INTO ${table} (repo, number, ${groupColumns.join(", ")})
     VALUES (?, ?, ${groupColumns.map(() => "?").join(", ")})
     ON CONFLICT (repo, number) DO UPDATE SET
     ${groups
       .map((group) => {
         const [value, at] = columns(group);
         // The core is merged before it is written; see mergeCore.
         if (group === "core") {
           return `core = COALESCE(excluded.core, core), core_at = COALESCE(excluded.core_at, core_at)`;
         }
         const newer = `excluded.${at} >= COALESCE(${at}, 0)`;
         return `${value} = CASE WHEN ${newer} THEN excluded.${value} ELSE ${value} END,
       ${at} = CASE WHEN ${newer} THEN excluded.${at} ELSE ${at} END`;
       })
       .join(",\n")}`,
  );
  const select = db.prepare(`SELECT * FROM ${table} WHERE repo = ? AND number = ?`);
  const selectCore = db.prepare(`SELECT core, core_at FROM ${table} WHERE repo = ? AND number = ?`);
  const latest = groups.map((group) => `COALESCE(${group}_at, 0)`).join(", ");
  const prune = db.prepare(
    `DELETE FROM ${table}
     WHERE MAX(${latest}) < ?
       AND NOT EXISTS (
         SELECT 1 FROM ${lists} AS l
         WHERE lower(l.repo) = ${table}.repo AND l.number = ${table}.number
       )`,
  );
  const deleteList = db.prepare(`DELETE FROM ${lists} WHERE list = ?`);
  const deleteListRepo = db.prepare(`DELETE FROM ${lists} WHERE list = ? AND lower(repo) = ?`);
  const selectListRepos = db.prepare(`SELECT DISTINCT repo FROM ${lists} WHERE list = ?`);
  const addMember = db.prepare(`INSERT OR IGNORE INTO ${lists} (list, repo, number, extra) VALUES (?, ?, ?, ?)`);
  const insertMember = db.prepare(`INSERT OR REPLACE INTO ${lists} (list, repo, number, extra) VALUES (?, ?, ?, ?)`);
  const selectList = db.prepare(
    `SELECT l.repo AS member_repo, l.extra AS extra, r.*
     FROM ${lists} AS l
     JOIN ${table} AS r ON r.repo = lower(l.repo) AND r.number = l.number
     WHERE l.list = ?`,
  );

  type Stored = StoredRecord<Record, Group>;

  function parse(row: { [key: string]: unknown }, repo: string): Stored {
    const stored = { repo, number: row.number as number, fetchedAt: {} } as unknown as Stored;
    const fetchedAt = stored.fetchedAt as { [key: string]: number };
    for (const group of groups) {
      const [value, at] = columns(group);
      if (typeof row[at] !== "number") continue;
      fetchedAt[group] = row[at] as number;
      (stored as unknown as { [key: string]: unknown })[group] = JSON.parse(row[value] as string);
    }
    return stored;
  }

  const writeAll = db.transaction(((records: readonly Record[], at: number) => {
    for (const record of records) {
      const repo = record.repo.toLowerCase();
      const values = groups.flatMap((group) => {
        const value = (record as unknown as { [key: string]: unknown })[group];
        if (value === undefined) return [null, null];
        if (group !== "core") return [JSON.stringify(value), at];
        const stored = selectCore.get(repo, record.number) as { core: string | null; core_at: number | null } | undefined;
        if (!stored?.core) return [JSON.stringify(value), at];
        const before = JSON.parse(stored.core) as { updatedAt?: string };
        const incoming = value as { updatedAt?: string };
        return isNewer(incoming, at, before, stored.core_at ?? 0)
          ? [JSON.stringify(mergeCore(before, incoming)), at]
          : [JSON.stringify(mergeCore(incoming, before)), stored.core_at];
      });
      upsert.run(repo, record.number, ...values);
    }
    prune.run(at - KEEP_UNLISTED_MS);
  }) as (records: readonly Record[], at: number) => void);

  const insertAll = (list: List, members: readonly ListMember<unknown>[]) => {
    for (const member of members) {
      insertMember.run(list, member.repo, member.number, JSON.stringify(member.extra ?? null));
    }
  };

  const replace = db.transaction(((list: List, members: readonly ListMember<unknown>[], keepRepos: readonly string[]) => {
    const keep = new Set(keepRepos.map((repo) => repo.toLowerCase()));
    if (keep.size === 0) deleteList.run(list);
    else {
      for (const { repo } of selectListRepos.all(list) as Array<{ repo: string }>) {
        if (!keep.has(repo.toLowerCase())) deleteListRepo.run(list, repo.toLowerCase());
      }
    }
    insertAll(list, members);
  }) as (list: List, members: readonly ListMember<unknown>[], keepRepos: readonly string[]) => void);

  const replaceRepo = db.transaction(((list: List, repo: string, members: readonly ListMember<unknown>[]) => {
    deleteListRepo.run(list, repo.toLowerCase());
    insertAll(list, members);
  }) as (list: List, repo: string, members: readonly ListMember<unknown>[]) => void);

  const keepRepos = db.transaction(((list: List, repos: readonly string[]) => {
    const keep = new Set(repos.map((repo) => repo.toLowerCase()));
    for (const { repo } of selectListRepos.all(list) as Array<{ repo: string }>) {
      if (!keep.has(repo.toLowerCase())) deleteListRepo.run(list, repo.toLowerCase());
    }
  }) as (list: List, repos: readonly string[]) => void);

  return {
    write(records, at) {
      writeAll(records, at);
    },
    get(repo, number) {
      const row = select.get(repo.toLowerCase(), number) as { [key: string]: unknown } | undefined;
      return row ? parse(row, repo) : null;
    },
    replaceList(list, members, keep = []) {
      replace(list, members, keep);
    },
    replaceListRepo(list, repo, members) {
      replaceRepo(list, repo, members);
    },
    keepListRepos(list, repos) {
      keepRepos(list, repos);
    },
    addToList(list, members) {
      for (const member of members) {
        addMember.run(list, member.repo, member.number, JSON.stringify(member.extra ?? null));
      }
    },
    readList<Extra>(list: List) {
      return (selectList.all(list) as Array<{ [key: string]: unknown }>).map((row) => ({
        member: {
          repo: row.member_repo as string,
          number: row.number as number,
          extra: JSON.parse(row.extra as string) as Extra,
        },
        record: parse(row, row.member_repo as string),
      }));
    },
  };
}
