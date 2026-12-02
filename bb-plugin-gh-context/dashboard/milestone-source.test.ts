import { describe, expect, it } from "vitest";
import { toDashboardMilestone } from "./register.js";

describe("toDashboardMilestone", () => {
  it("reads the Milestones page's stored milestone in the shape the charts expect", () => {
    expect(
      toDashboardMilestone({
        repo: "acme/widgets",
        number: 3,
        title: "Sprocket export",
        url: "https://github.com/acme/widgets/milestone/3",
        due: Date.parse("2026-12-20T08:00:00Z"),
        createdAt: Date.parse("2026-10-01T00:00:00Z"),
        open: 4,
        closed: 1,
        issues: [],
      }),
    ).toEqual({
      number: 3,
      title: "Sprocket export",
      url: "https://github.com/acme/widgets/milestone/3",
      dueOn: "2026-12-20T08:00:00.000Z",
      createdAt: "2026-10-01T00:00:00.000Z",
      openIssues: { totalCount: 4 },
      closedIssues: { totalCount: 1 },
    });
  });

  it("keeps a milestone with no due date undated", () => {
    const milestone = { repo: "acme/widgets", number: 4, title: "Later", url: "", due: null, createdAt: 0, open: 0, closed: 0, issues: [] };
    expect(toDashboardMilestone(milestone).dueOn).toBeNull();
  });
});
