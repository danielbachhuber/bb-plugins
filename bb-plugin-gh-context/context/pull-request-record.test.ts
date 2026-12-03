import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { MIGRATIONS } from "../migrations.js";
import { classifyOne as classifyReview } from "../reviews/classify.js";
import { createGh } from "./gh.js";
import {
  KEEP_UNLISTED_MS,
  createPullRequestTable,
  ghJsonOf,
  mergeCore,
  recordFromGh,
  recordFromSearchHit,
  searchHitOf,
} from "./pull-request-record.js";
import { authoredPullRequest, reviewHit, VIEWER } from "./test-seed.js";

function freshTable() {
  const db = new Database(":memory:");
  for (const statement of MIGRATIONS) db.exec(statement);
  return createPullRequestTable(db as never);
}

const pr = (overrides = {}) => ({ ...authoredPullRequest({ number: 7, title: "Add the widget cache" }), ...overrides });

describe("the shared pull request table", () => {
  it("keys a pull request by its repository in any case", () => {
    const table = freshTable();
    table.write([recordFromGh("Acme/Widgets", pr())], 10);
    expect(table.get("acme/widgets", 7)?.core?.title).toBe("Add the widget cache");
  });

  it("replaces a group only with an answer at least as new", () => {
    const table = freshTable();
    table.write([recordFromGh("acme/widgets", pr({ mergeable: "CONFLICTING" }))], 20);
    table.writeMergeability("acme/widgets", 7, { mergeable: "MERGEABLE" }, 10);
    expect(table.get("acme/widgets", 7)?.mergeability?.mergeable).toBe("CONFLICTING");

    table.writeMergeability("acme/widgets", 7, { mergeable: "MERGEABLE" }, 30);
    const stored = table.get("acme/widgets", 7)!;
    expect(stored.mergeability?.mergeable).toBe("MERGEABLE");
    // The other groups are left as the sweep wrote them.
    expect(stored.core?.title).toBe("Add the widget cache");
    expect(stored.fetchedAt).toMatchObject({ core: 20, checks: 20, mergeability: 30 });
  });

  it("keeps a group the writer did not fetch", () => {
    const table = freshTable();
    table.write([{ ...recordFromGh("acme/widgets", pr()), stack: null }], 10);
    table.write([recordFromGh("acme/widgets", pr({ title: "Renamed" }))], 20);
    const stored = table.get("acme/widgets", 7)!;
    expect(stored.core?.title).toBe("Renamed");
    expect(stored.fetchedAt.stack).toBe(10);
    expect(stored.stack).toBeNull();
  });

  it("deletes a record on no list a day after it was last fetched", () => {
    const table = freshTable();
    table.write([recordFromGh("acme/widgets", pr()), recordFromGh("acme/widgets", pr({ number: 8 }))], 10);
    table.replaceList("authored", [{ repo: "acme/widgets", number: 8, extra: null }]);
    table.write([], 10 + KEEP_UNLISTED_MS + 1);
    expect(table.get("acme/widgets", 7)).toBeNull();
    expect(table.get("acme/widgets", 8)).not.toBeNull();
  });

  it("keeps a failed repository's list entries when a list is replaced", () => {
    const table = freshTable();
    table.write([recordFromGh("acme/widgets", pr()), recordFromGh("acme/gadgets", pr({ number: 3 }))], 10);
    table.replaceList("authored", [
      { repo: "acme/widgets", number: 7, extra: 1 },
      { repo: "acme/gadgets", number: 3, extra: 2 },
    ]);
    table.replaceList("authored", [], ["acme/gadgets"]);
    expect(table.readList("authored").map(({ member }) => `${member.repo}#${member.number}`)).toEqual([
      "acme/gadgets#3",
    ]);
  });
});

describe("mergeCore", () => {
  it("replaces what the newer answer has, keeps the rest, and treats null as a value", () => {
    const older = { title: "Old", url: "u", isDraft: false, author: { login: "octocat", __typename: "User" }, closingIssuesReferences: [], mergedAt: null, headRefOid: "abc" };
    const newer = { title: "New", url: "u", isDraft: true, author: { login: "octocat" }, closingIssuesReferences: [{ number: 3 }] };
    expect(mergeCore(older, newer)).toEqual({
      title: "New",
      url: "u",
      isDraft: true,
      author: { login: "octocat", __typename: "User" },
      closingIssuesReferences: [{ number: 3 }],
      mergedAt: null,
      headRefOid: "abc",
    });
  });
});

describe("converting", () => {
  it("gives the Pull requests page back the gh answer it stored", () => {
    const raw = pr({ comments: [{ author: { login: "hubber" }, createdAt: "2026-03-01T00:00:00Z" }] });
    expect(ghJsonOf(recordFromGh("acme/widgets", raw))).toMatchObject({
      number: 7,
      title: raw.title,
      mergeable: raw.mergeable,
      statusCheckRollup: raw.statusCheckRollup,
      comments: raw.comments,
    });
  });

  it("classifies a Reviews row the same after the round trip through the table", () => {
    const hit = reviewHit({
      repo: "acme/widgets",
      number: 9,
      lastReviewedAt: Date.parse("2026-03-01T00:00:00Z"),
      checks: { pass: 2, fail: 1, skip: 0, pending: 0, cancelled: 0, total: 3 },
      reviewers: [{ login: "hubber", state: "approved", team: false }],
    });
    const record = recordFromSearchHit(hit)!;
    const timeline = (hit.timelineItems?.nodes ?? []).filter((node) => node !== null);
    expect(classifyReview(searchHitOf(record, timeline)!, VIEWER)).toEqual(classifyReview(hit, VIEWER));
  });

  it("names a requested team org/team for the banner, and by its slug for the Reviews page", () => {
    const hit = {
      ...reviewHit({ repo: "acme/widgets", number: 9 }),
      reviewRequests: { nodes: [{ requestedReviewer: { slug: "core", combinedSlug: "acme/core" } }] },
    };
    const record = recordFromSearchHit(hit)!;
    expect(record.reviews?.reviewRequests).toEqual([{ __typename: "Team", slug: "acme/core" }]);
    expect(searchHitOf(record, [])?.reviewRequests?.nodes).toEqual([
      { requestedReviewer: { slug: "core", combinedSlug: "acme/core" } },
    ]);
  });
});

describe("the banner reads the shared table", () => {
  const runner = (answer: () => string) => {
    const calls: string[][] = [];
    return { calls, run: async (args: string[]) => (calls.push(args), answer()) };
  };

  it("draws from a fresh record without asking gh", async () => {
    const table = freshTable();
    table.write([recordFromGh("acme/widgets", pr())], 1_000);
    const fake = runner(() => "{}");
    const found = await createGh(fake, () => 2_000, table).pullRequest({ repo: "acme/widgets", number: 7 });
    expect(found?.title).toBe("Add the widget cache");
    expect(fake.calls).toEqual([]);
  });

  it("asks gh for a stale record and saves the answer for the pages", async () => {
    const table = freshTable();
    table.write([recordFromGh("acme/widgets", pr())], 1_000);
    const fake = runner(() => JSON.stringify(pr({ title: "Fresh title", mergeable: "CONFLICTING" })));
    const found = await createGh(fake, () => 1_000 + 7 * 60_000, table).pullRequest({ repo: "acme/widgets", number: 7 });
    expect(found).toMatchObject({ title: "Fresh title", conflicted: true });
    expect(fake.calls).toHaveLength(1);
    expect(table.get("acme/widgets", 7)?.mergeability?.mergeable).toBe("CONFLICTING");
  });

  it("asks gh again on refresh, however fresh the record", async () => {
    const table = freshTable();
    table.write([recordFromGh("acme/widgets", pr())], 1_000);
    const fake = runner(() => JSON.stringify(pr({ title: "After the push" })));
    const gh = createGh(fake, () => 2_000, table);
    expect((await gh.pullRequest({ repo: "acme/widgets", number: 7 }, { refresh: true }))?.title).toBe("After the push");
    expect(table.get("acme/widgets", 7)?.core?.title).toBe("After the push");
  });

  it("falls back to an older record when gh fails", async () => {
    const table = freshTable();
    table.write([recordFromGh("acme/widgets", pr())], 1_000);
    const fake = runner(() => {
      throw new Error("HTTP 502");
    });
    const found = await createGh(fake, () => 1_000 + 7 * 60_000, table).pullRequest({ repo: "acme/widgets", number: 7 });
    expect(found?.title).toBe("Add the widget cache");
  });
});
