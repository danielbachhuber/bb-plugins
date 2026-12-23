// What every issue row draws after its title: the issue type, then labels.
import type { Issue } from "../mirror/github.js";

export interface IssueTags {
  labels: string[];
  issueType: string | null;
}

export function tagsOf(issue: Pick<Issue, "labels" | "issueType">): IssueTags {
  return { labels: issue.labels ?? [], issueType: issue.issueType?.name ?? null };
}
