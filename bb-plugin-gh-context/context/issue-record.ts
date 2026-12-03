import type { IssueParent } from "../issues/graph.js";
import type { SubtaskProgress } from "../issues/subtasks.js";
import type { IssueRow } from "../issues/types.js";
import { createRecordTable, type DatabaseLike, type RecordTable, type StoredRecord } from "./record-table.js";

/**
 * One record per issue, which every GitHub surface here reads and writes: the
 * Issues page, the Dashboard, the Milestones page, and the banner.
 *
 * Like a pull request's, a record is split into groups of fields with their
 * own fetch times. The core holds what GitHub says about the issue itself, in
 * the shape its GraphQL API names it, and is merged field by field, so the
 * Dashboard's sync, which asks for no labels, keeps the ones the Issues page
 * saved. The other groups are what only the Issues page asks for.
 */
export interface IssueCore {
  id?: string;
  number: number;
  title: string;
  url: string;
  /** OPEN or CLOSED. */
  state?: string;
  stateReason?: string | null;
  createdAt?: string;
  updatedAt?: string;
  closedAt?: string | null;
  author?: { login: string; __typename?: string } | null;
  assignees?: Array<{ login: string; __typename?: string }>;
  labels?: string[];
  issueType?: { name: string } | null;
  milestone?: { number: number } | null;
  commentsCount?: number;
}

/** Where the issue sits on the configured boards. */
export interface IssueBoard {
  onBoard: boolean;
  status: string | null;
  board: string | null;
}

/** What GitHub's issue dependencies and sub-issues say about it. */
export interface IssueRelations {
  blockedBy: number;
  closingPr: number | null;
  subtasks: SubtaskProgress | null;
  parent: IssueParent | null;
}

export interface IssueRecord {
  repo: string;
  number: number;
  core?: IssueCore;
  board?: IssueBoard;
  relations?: IssueRelations;
}

const GROUPS = ["core", "board", "relations"] as const;
type Group = (typeof GROUPS)[number];

export type StoredIssue = StoredRecord<IssueRecord, Group>;

/** The Issues page's own list, the Dashboard's, and the issues in open milestones. */
export type IssueListName = "assigned" | "dashboard" | "milestone";

export type IssueTable = RecordTable<IssueRecord, Group, IssueListName>;

export function createIssueTable(db: DatabaseLike): IssueTable {
  return createRecordTable<IssueRecord, Group, IssueListName>(db, {
    table: "issues",
    lists: "issue_lists",
    groups: GROUPS,
  });
}

/** An epoch time as GitHub writes it, without the milliseconds it never has. */
export function isoOf(epoch: number): string {
  return new Date(epoch).toISOString().replace(".000Z", "Z");
}

// ---------------------------------------------------------------------------
// The Issues page
// ---------------------------------------------------------------------------

/**
 * An Issues page row as a record. The relations are left out when the sweep
 * could not fetch them, so the record keeps the ones it has.
 */
export function recordFromRow(row: IssueRow, options: { relations: boolean } = { relations: true }): IssueRecord {
  return {
    repo: row.repo,
    number: row.number,
    core: {
      number: row.number,
      title: row.title,
      url: row.url,
      // The sweep lists open issues only.
      state: "OPEN",
      labels: row.labels,
      createdAt: isoOf(row.createdAt),
      updatedAt: isoOf(row.updatedAt),
      commentsCount: row.commentsCount,
    },
    board: { onBoard: row.onBoard, status: row.boardStatus, board: row.board ?? null },
    ...(options.relations
      ? {
          relations: {
            blockedBy: row.blockedBy,
            closingPr: row.closingPr,
            subtasks: row.subtasks,
            parent: row.parent ?? null,
          },
        }
      : {}),
  };
}

/** A record as the Issues page's row, or null when it has no core. */
export function rowOf(record: StoredIssue): IssueRow | null {
  const core = record.core;
  if (!core) return null;
  const createdAt = Date.parse(core.createdAt ?? "");
  const updatedAt = Date.parse(core.updatedAt ?? "");
  const updated = Number.isNaN(updatedAt) ? createdAt : updatedAt;
  return {
    repo: record.repo,
    number: record.number,
    title: core.title,
    url: core.url,
    labels: core.labels ?? [],
    createdAt: Number.isNaN(createdAt) ? updated : createdAt,
    updatedAt: updated,
    commentsCount: core.commentsCount ?? 0,
    blockedBy: record.relations?.blockedBy ?? 0,
    closingPr: record.relations?.closingPr ?? null,
    subtasks: record.relations?.subtasks ?? null,
    parent: record.relations?.parent ?? null,
    boardStatus: record.board?.status ?? null,
    onBoard: record.board?.onBoard ?? false,
    board: record.board?.board ?? null,
  };
}

// ---------------------------------------------------------------------------
// The banner
// ---------------------------------------------------------------------------

/** What `gh issue view` is asked for, which fills the whole core. */
export const ISSUE_FIELDS = [
  "id", "number", "title", "url", "state", "stateReason", "createdAt", "updatedAt",
  "closedAt", "author", "assignees", "labels", "milestone",
].join(",");

/** `gh issue view --json`'s shape, for the fields above. */
export interface IssueJson {
  id?: unknown;
  number?: unknown;
  title?: unknown;
  url?: unknown;
  state?: unknown;
  stateReason?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  closedAt?: unknown;
  author?: { login?: unknown } | null;
  assignees?: Array<{ login?: unknown }>;
  labels?: Array<{ name?: unknown }>;
  milestone?: { number?: unknown } | null;
}

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const logins = (people: Array<{ login?: unknown }> | undefined) =>
  (people ?? []).flatMap((person) => (typeof person.login === "string" ? [{ login: person.login }] : []));

/** A `gh issue view` answer as a record, or null when it lacks a title. */
export function recordFromGhIssue(repo: string, number: number, json: IssueJson): IssueRecord | null {
  if (typeof json.title !== "string") return null;
  const core: IssueCore = {
    number,
    title: json.title,
    url: text(json.url) ?? `https://github.com/${repo}/issues/${number}`,
    ...(text(json.id) ? { id: text(json.id) } : {}),
    ...(text(json.state) ? { state: text(json.state)!.toUpperCase() } : {}),
    // gh writes an empty reason as "".
    ...("stateReason" in json ? { stateReason: text(json.stateReason) || null } : {}),
    ...(text(json.createdAt) ? { createdAt: text(json.createdAt) } : {}),
    ...(text(json.updatedAt) ? { updatedAt: text(json.updatedAt) } : {}),
    ...("closedAt" in json ? { closedAt: text(json.closedAt) ?? null } : {}),
    ...("author" in json ? { author: typeof json.author?.login === "string" ? { login: json.author.login } : null } : {}),
    ...("assignees" in json ? { assignees: logins(json.assignees) } : {}),
    ...("labels" in json
      ? { labels: (json.labels ?? []).flatMap((label) => (typeof label.name === "string" ? [label.name] : [])) }
      : {}),
    ...("milestone" in json
      ? { milestone: typeof json.milestone?.number === "number" ? { number: json.milestone.number } : null }
      : {}),
  };
  return { repo, number, core };
}
