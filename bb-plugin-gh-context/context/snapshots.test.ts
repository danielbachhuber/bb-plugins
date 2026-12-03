import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import type { GhRunner } from "@danielb/gh-shared/gh";
import { MIGRATIONS } from "../migrations.js";
import { toPullRequestJson } from "../reviews/gh.js";
import { createGh, parsePullRequest, type GhPullRequest } from "./gh.js";
import { createSnapshots, SNAPSHOT_MAX_AGE_MS } from "./snapshots.js";

const ref = { repo: "acme/widgets", number: 12 };

function migrated() {
  const db = new Database(":memory:");
  for (const statement of MIGRATIONS) db.exec(statement);
  return db;
}

function pullRequest(title: string): GhPullRequest {
  return parsePullRequest({ title, url: `https://github.com/acme/widgets/pull/12`, state: "OPEN" })!;
}

function counting(): GhRunner & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    async run(args) {
      calls.push(args);
      if (args[0] === "pr") return JSON.stringify({ title: "From gh", url: "u", state: "OPEN" });
      return JSON.stringify({ data: { repository: { pullRequest: { stackEntry: null } } } });
    },
  };
}

describe("pull request snapshots", () => {
  it("answers for a pull request a sweep saved, until it is too old", () => {
    const snapshots = createSnapshots(migrated() as never);
    snapshots.save([{ repo: "Acme/Widgets", number: 12, pullRequest: pullRequest("Cache widget thumbnails"), stack: null }], 1_000);
    expect(snapshots.pullRequest(ref, 1_000 + SNAPSHOT_MAX_AGE_MS)?.title).toBe("Cache widget thumbnails");
    expect(snapshots.stack(ref, 1_000)).toEqual({ stack: null });
    expect(snapshots.pullRequest(ref, 1_001 + SNAPSHOT_MAX_AGE_MS)).toBeNull();
  });

  it("has no stack answer when the sweep's stack lookup failed", () => {
    const snapshots = createSnapshots(migrated() as never);
    snapshots.save([{ ...ref, pullRequest: pullRequest("Widget top"), stack: { number: 9, position: 2, size: 2, entries: [] } }], 1_000);
    snapshots.save([{ ...ref, pullRequest: pullRequest("Widget top") }], 2_000);
    expect(snapshots.stack(ref, 2_000)).toBeNull();
  });

  it("deletes a snapshot a day after the sweep that last wrote it", () => {
    const db = migrated();
    const snapshots = createSnapshots(db as never);
    snapshots.save([{ ...ref, pullRequest: pullRequest("Old") }], 0);
    snapshots.save([{ repo: "acme/gadgets", number: 3, pullRequest: pullRequest("New") }], 24 * 60 * 60_000 + 1);
    expect(db.prepare("SELECT repo FROM pull_request_snapshots").all()).toEqual([{ repo: "acme/gadgets" }]);
  });
});

describe("the banner's gh with snapshots", () => {
  it("reads a swept pull request and its stack without running gh", async () => {
    const snapshots = createSnapshots(migrated() as never);
    snapshots.save([{ ...ref, pullRequest: pullRequest("From the sweep"), stack: null }], 1_000);
    const fake = counting();
    const gh = createGh(fake, () => 2_000, snapshots);
    expect((await gh.pullRequest(ref))?.title).toBe("From the sweep");
    expect(await gh.stack(ref)).toBeNull();
    expect(fake.calls).toHaveLength(0);
  });

  it("runs gh for a pull request no sweep listed", async () => {
    const fake = counting();
    const gh = createGh(fake, () => 2_000, createSnapshots(migrated() as never));
    expect((await gh.pullRequest(ref))?.title).toBe("From gh");
    await gh.stack(ref);
    expect(fake.calls.map((args) => args[0])).toEqual(["pr", "api"]);
  });
});

describe("a Reviews search hit as the banner reads it", () => {
  it("gives the same reviewers, checks, conflict, and closing issues as gh pr view", () => {
    const pr = parsePullRequest(
      toPullRequestJson({
        number: 12,
        title: "Cache widget thumbnails",
        url: "https://github.com/acme/widgets/pull/12",
        state: "OPEN",
        isDraft: false,
        mergeable: "CONFLICTING",
        body: "Part of the thumbnail work",
        repository: { nameWithOwner: "acme/widgets" },
        author: { login: "octocat" },
        closingIssuesReferences: { nodes: [{ number: 4, repository: { name: "widgets", owner: { login: "acme" } } }] },
        reviews: { nodes: [{ state: "APPROVED", submittedAt: "2026-11-30T10:00:00Z", author: { login: "hubber" } }] },
        reviewRequests: {
          nodes: [
            { requestedReviewer: { slug: "widgets-team", combinedSlug: "acme/widgets-team" } },
            { requestedReviewer: { login: "monalisa" } },
          ],
        },
        commits: {
          nodes: [
            {
              commit: {
                statusCheckRollup: {
                  contexts: {
                    nodes: [
                      { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" },
                      { __typename: "StatusContext", context: "lint", state: "SUCCESS" },
                    ],
                  },
                },
              },
            },
          ],
        },
      }),
    )!;
    expect(pr.state).toBe("open");
    expect(pr.author).toBe("octocat");
    expect(pr.conflicted).toBe(true);
    expect(pr.closing).toEqual([{ repo: "acme/widgets", number: 4 }]);
    expect(pr.reviewers.map((reviewer) => [reviewer.login, reviewer.team, reviewer.state])).toEqual([
      ["hubber", false, "approved"],
      ["acme/widgets-team", true, "pending"],
      ["monalisa", false, "pending"],
    ]);
    expect(pr.requestedReviewers).toEqual(["monalisa"]);
    expect(pr.checks).toMatchObject({ state: "failing", totalCount: 2, failedCount: 1, passedCount: 1 });
  });
});
