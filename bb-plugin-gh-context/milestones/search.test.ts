import { describe, expect, it } from "vitest";

import { issueMatches, milestoneMatches, searchWords } from "./search";

describe("searchWords", () => {
  it("lower-cases and splits on whitespace", () => {
    expect(searchWords("  Sprocket   API ")).toEqual(["sprocket", "api"]);
    expect(searchWords("   ")).toEqual([]);
  });
});

describe("milestoneMatches", () => {
  const milestone = { title: "Sprocket API v2" };
  it("matches everything when nothing is typed", () => {
    expect(milestoneMatches(milestone, "acme/gadgets", [])).toBe(true);
  });
  it("needs every word, from the title or the repository", () => {
    expect(milestoneMatches(milestone, "acme/gadgets", searchWords("gadgets api"))).toBe(true);
    expect(milestoneMatches(milestone, "acme/gadgets", searchWords("widgets api"))).toBe(false);
  });
});

describe("issueMatches", () => {
  const issue = { number: 1409, title: "Sprocket export drops the last row", assignees: ["octocat"] };
  it("matches the number with or without #", () => {
    expect(issueMatches(issue, searchWords("1409"))).toBe(true);
    expect(issueMatches(issue, searchWords("#1409"))).toBe(true);
  });
  it("matches an assignee's login alongside title words", () => {
    expect(issueMatches(issue, searchWords("octo export"))).toBe(true);
    expect(issueMatches(issue, searchWords("hubber"))).toBe(false);
  });
});
