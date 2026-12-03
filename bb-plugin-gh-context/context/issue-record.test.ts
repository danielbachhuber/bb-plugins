import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { MIGRATIONS } from "../migrations.js";
import type { IssueRow } from "../issues/types.js";
import { createGh } from "./gh.js";
import { createIssueTable, recordFromGhIssue, recordFromRow, rowOf } from "./issue-record.js";

function freshTable() {
  const db = new Database(":memory:");
  for (const statement of MIGRATIONS) db.exec(statement);
  return createIssueTable(db as never);
}

const row: IssueRow = {
  repo: "acme/widgets",
  number: 12,
  title: "Widget rotation drifts after a resize",
  url: "https://github.com/acme/widgets/issues/12",
  labels: ["bug"],
  createdAt: Date.parse("2026-03-01T00:00:00Z"),
  updatedAt: Date.parse("2026-03-02T00:00:00Z"),
  commentsCount: 3,
  blockedBy: 1,
  closingPr: 40,
  subtasks: { completed: 1, total: 2, source: "sub-issues" },
  parent: null,
  boardStatus: "Ready",
  onBoard: true,
  board: "Acme Board",
};

describe("the shared issue table", () => {
  it("gives the Issues page back the row it saved", () => {
    const table = freshTable();
    table.write([recordFromRow(row)], 10);
    expect(rowOf(table.get("acme/widgets", 12)!)).toEqual(row);
  });

  it("keeps the Issues page's labels when the Dashboard's newer answer has none", () => {
    const table = freshTable();
    table.write([recordFromRow(row)], 10);
    table.write(
      [
        {
          repo: "acme/widgets",
          number: 12,
          core: {
            id: "I_12",
            number: 12,
            title: "Retitled",
            url: row.url,
            state: "OPEN",
            updatedAt: "2026-03-03T00:00:00Z",
            assignees: [{ login: "octocat" }],
          },
        },
      ],
      20,
    );
    expect(rowOf(table.get("acme/widgets", 12)!)).toMatchObject({ title: "Retitled", labels: ["bug"], boardStatus: "Ready" });
  });
});

describe("recordFromGhIssue", () => {
  it("reads gh's empty state reason as none, and its labels as names", () => {
    const record = recordFromGhIssue("acme/widgets", 12, {
      title: "t",
      url: "u",
      state: "OPEN",
      stateReason: "",
      closedAt: null,
      labels: [{ name: "bug" }],
      assignees: [{ login: "octocat" }],
      milestone: null,
    });
    expect(record?.core).toMatchObject({ stateReason: null, closedAt: null, labels: ["bug"], milestone: null });
  });
});

describe("the banner reads issues from the shared table", () => {
  const runner = (answer: () => string) => {
    const calls: string[][] = [];
    return { calls, run: async (args: string[]) => (calls.push(args), answer()) };
  };

  it("draws from a fresh record without asking gh", async () => {
    const table = freshTable();
    table.write([recordFromRow(row)], 1_000);
    const fake = runner(() => "{}");
    const issue = await createGh(fake, () => 2_000, undefined, table).issue({ repo: "acme/widgets", number: 12 });
    expect(issue).toEqual({ title: row.title, state: "open", assignees: [] });
    expect(fake.calls).toEqual([]);
  });

  it("asks gh for a stale record and saves the whole answer for the pages", async () => {
    const table = freshTable();
    table.write([recordFromRow(row)], 1_000);
    const fake = runner(() =>
      JSON.stringify({ title: "Closed now", state: "CLOSED", stateReason: "COMPLETED", updatedAt: "2026-03-05T00:00:00Z", assignees: [{ login: "Hubber" }] }),
    );
    const issue = await createGh(fake, () => 1_000 + 7 * 60_000, undefined, table).issue({ repo: "acme/widgets", number: 12 });
    expect(issue).toEqual({ title: "Closed now", state: "closed", assignees: ["hubber"] });
    expect(table.get("acme/widgets", 12)?.core).toMatchObject({ state: "CLOSED", stateReason: "COMPLETED", labels: ["bug"] });
  });

  it("falls back to an older record when gh fails", async () => {
    const table = freshTable();
    table.write([recordFromRow(row)], 1_000);
    const fake = runner(() => {
      throw new Error("HTTP 502");
    });
    const issue = await createGh(fake, () => 1_000 + 7 * 60_000, undefined, table).issue({ repo: "acme/widgets", number: 12 });
    expect(issue?.title).toBe(row.title);
  });
});

describe("the banner and a pull request's number", () => {
  it("reads a merged pull request as closed, and does not save it as an issue", async () => {
    const table = freshTable();
    const fake = { run: async () => JSON.stringify({ title: "t", url: "https://github.com/acme/widgets/pull/9", state: "MERGED" }) };
    const issue = await createGh(fake, () => 1_000, undefined, table).issue({ repo: "acme/widgets", number: 9 });
    expect(issue?.state).toBe("closed");
    expect(table.get("acme/widgets", 9)).toBeNull();
  });
});
