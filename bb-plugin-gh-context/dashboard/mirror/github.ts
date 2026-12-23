// GitHub's GraphQL objects as this plugin asks for them. Field names are
// GitHub's own, so the store mirrors GitHub rather than a model of our own.

export interface Actor {
  __typename?: string;
  login: string;
}

export interface Team {
  __typename: "Team";
  slug: string;
}

/** A requested reviewer: a User, Bot, or Mannequin carries `login`; a Team carries `slug`. */
export type RequestedReviewer = (Actor & { __typename: string }) | Team | null;

export interface PullRequestReview {
  id: string;
  state: "PENDING" | "COMMENTED" | "APPROVED" | "CHANGES_REQUESTED" | "DISMISSED";
  submittedAt: string | null;
  createdAt: string;
  author: Actor | null;
}

export type TimelineItem =
  | {
      __typename: "ReviewRequestedEvent" | "ReviewRequestRemovedEvent";
      id: string;
      createdAt: string;
      actor: Actor | null;
      requestedReviewer: RequestedReviewer;
    }
  | {
      __typename: "ReadyForReviewEvent" | "ConvertToDraftEvent";
      id: string;
      createdAt: string;
      actor: Actor | null;
    };

export interface Connection<T> {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: T[];
}

/** A pull request without its connections: what the pull_requests table holds. */
export interface PullRequest {
  id: string;
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  mergedAt: string | null;
  author: Actor | null;
  /** Who it is assigned to now. Empty for most rows: GitHub assigns nobody by default. */
  assignees: Actor[];
  /**
   * Lines added and removed, and files changed. These and the fields below
   * are optional because rows mirrored before the sync asked for them lack
   * them until the pull request updates again.
   */
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  /** The commit a merged pull request landed as; null until it merges. */
  mergeCommit?: { oid: string } | null;
  /** The description as GitHub's markdown. */
  body?: string;
  /** The issues it will close when it merges, or closed when it did. */
  closingIssuesReferences?: ClosingReference[];
}

/** The repository is there for the banner, which links a thread to the issues its pull request closes. */
export interface ClosingReference {
  number: number;
  repository?: { name: string; owner: { login: string } };
}

/** A pull request as one page of the sync returns it, connections and all. */
export interface PullRequestNode extends Omit<PullRequest, "assignees" | "closingIssuesReferences"> {
  /** Optional, so a fixture or an older page without the field still parses. */
  assignees?: { nodes: Actor[] };
  closingIssuesReferences?: { nodes: ClosingReference[] };
  reviews: Connection<PullRequestReview>;
  timelineItems: Connection<TimelineItem>;
}

/** A pull request with everything the store holds for it. */
export interface PullRequestWithActivity extends PullRequest {
  reviews: PullRequestReview[];
  timelineItems: TimelineItem[];
}

/** GitHub marks apps and bots as `Bot`; their names end in `[bot]` in REST. */
export function isBot(actor: { __typename?: string; login?: string } | null): boolean {
  if (actor === null) return false;
  return actor.__typename === "Bot" || (actor.login ?? "").endsWith("[bot]");
}

const PERSON_FRAGMENT = `__typename ... on User { login } ... on Team { slug } ... on Bot { login } ... on Mannequin { login }`;

/** Which timeline events the sync asks for. */
export const TIMELINE_ITEM_TYPES =
  "[REVIEW_REQUESTED_EVENT, REVIEW_REQUEST_REMOVED_EVENT, READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT]";

const REVIEW_FIELDS = `id state submittedAt createdAt author { __typename login }`;

const TIMELINE_FIELDS = `
  __typename
  ... on ReviewRequestedEvent { id createdAt actor { login } requestedReviewer { ${PERSON_FRAGMENT} } }
  ... on ReviewRequestRemovedEvent { id createdAt actor { login } requestedReviewer { ${PERSON_FRAGMENT} } }
  ... on ReadyForReviewEvent { id createdAt actor { login } }
  ... on ConvertToDraftEvent { id createdAt actor { login } }`;

/**
 * One page of pull requests, most recently updated first, each with its
 * reviews and review-request timeline. A page of 50 costs two points of
 * GitHub's GraphQL rate limit and takes four to five seconds, most of it
 * GitHub counting the changed lines.
 */
export const PULL_REQUESTS_QUERY = `
query($owner: String!, $name: String!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: $first, after: $after, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id number title url state isDraft createdAt updatedAt closedAt mergedAt
        additions deletions changedFiles mergeCommit { oid } body
        author { __typename login }
        assignees(first: 5) { nodes { login } }
        closingIssuesReferences(first: 10) { nodes { number repository { name owner { login } } } }
        reviews(first: 100) {
          pageInfo { hasNextPage endCursor }
          nodes { ${REVIEW_FIELDS} }
        }
        timelineItems(first: 100, itemTypes: ${TIMELINE_ITEM_TYPES}) {
          pageInfo { hasNextPage endCursor }
          nodes { ${TIMELINE_FIELDS} }
        }
      }
    }
  }
}`;

/** The rest of one pull request's reviews, for the rare one with more than 100. */
export const MORE_REVIEWS_QUERY = `
query($id: ID!, $after: String) {
  node(id: $id) {
    ... on PullRequest {
      reviews(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { ${REVIEW_FIELDS} }
      }
    }
  }
}`;

/** The rest of one pull request's timeline events. */
export const MORE_TIMELINE_QUERY = `
query($id: ID!, $after: String) {
  node(id: $id) {
    ... on PullRequest {
      timelineItems(first: 100, after: $after, itemTypes: ${TIMELINE_ITEM_TYPES}) {
        pageInfo { hasNextPage endCursor }
        nodes { ${TIMELINE_FIELDS} }
      }
    }
  }
}`;

/** An issue without its connections: what the issues table holds. */
export interface Issue {
  id: string;
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "CLOSED";
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  author: Actor | null;
  /** Who it is assigned to now. Empty for most rows: GitHub assigns nobody by default. */
  assignees: Actor[];
  /**
   * Why it closed; null while it is open. This and `issueType` are optional
   * because rows mirrored before the sync asked for them lack them until the
   * re-run backfill reaches them.
   */
  stateReason?: "COMPLETED" | "NOT_PLANNED" | "DUPLICATE" | "REOPENED" | null;
  /** The organization's issue type, such as Bug or Task; null when none is set. */
  issueType?: { name: string } | null;
  /**
   * Its first ten label names. Optional, like `stateReason`: a row mirrored
   * before the sync asked for them lacks them until it changes, or, while it
   * is open, until the one-time label fill reads it.
   */
  labels?: string[];
  /**
   * The milestone it is in now; null when it is in none. Optional, like
   * `stateReason`, for rows mirrored before the sync asked for it.
   */
  milestone?: { number: number } | null;
}

/** The issue events the stages before a change is written are read from. */
export type IssueTimelineItem =
  | {
      __typename: "MilestonedEvent" | "DemilestonedEvent";
      id: string;
      createdAt: string;
      /** The milestone's title when the event happened. Missing on rows mirrored before the sync asked for it. */
      milestoneTitle?: string;
    }
  | {
      __typename: "AddedToProjectV2Event" | "ClosedEvent";
      id: string;
      createdAt: string;
    }
  | {
      __typename: "AssignedEvent" | "UnassignedEvent";
      id: string;
      createdAt: string;
      assignee: Actor | null;
    };

export interface IssueNode extends Omit<Issue, "assignees" | "labels"> {
  /** Optional, so a fixture or an older page without the field still parses. */
  assignees?: { nodes: Actor[] };
  labels?: { nodes: Array<{ name: string }> };
  timelineItems: Connection<IssueTimelineItem>;
}

/** An issue with everything the store holds for it. */
export interface IssueWithActivity extends Issue {
  timelineItems: IssueTimelineItem[];
}

export const ISSUE_TIMELINE_ITEM_TYPES =
  "[MILESTONED_EVENT, DEMILESTONED_EVENT, ADDED_TO_PROJECT_V2_EVENT, ASSIGNED_EVENT, UNASSIGNED_EVENT, CLOSED_EVENT]";

const ISSUE_TIMELINE_FIELDS = `
  __typename
  ... on MilestonedEvent { id createdAt milestoneTitle }
  ... on DemilestonedEvent { id createdAt milestoneTitle }
  ... on AddedToProjectV2Event { id createdAt }
  ... on AssignedEvent { id createdAt assignee { ... on User { login } ... on Bot { login } } }
  ... on UnassignedEvent { id createdAt assignee { ... on User { login } ... on Bot { login } } }
  ... on ClosedEvent { id createdAt }`;

/**
 * One page of issues, most recently updated first, each with the events the
 * stages read, and their labels for the lists. A page of 50 costs two points
 * of GitHub's GraphQL rate limit, one of them for the labels.
 */
export const ISSUES_QUERY = `
query($owner: String!, $name: String!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(first: $first, after: $after, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id number title url state stateReason createdAt updatedAt closedAt
        issueType { name }
        labels(first: 10) { nodes { name } }
        milestone { number }
        author { __typename login }
        assignees(first: 5) { nodes { login } }
        timelineItems(first: 100, itemTypes: ${ISSUE_TIMELINE_ITEM_TYPES}) {
          pageInfo { hasNextPage endCursor }
          nodes { ${ISSUE_TIMELINE_FIELDS} }
        }
      }
    }
  }
}`;

/**
 * Every open issue's labels, 100 a call, for the one-time fill of rows
 * mirrored before the sync asked for labels.
 */
export const OPEN_ISSUE_LABELS_QUERY = `
query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(first: 100, after: $after, states: OPEN) {
      pageInfo { hasNextPage endCursor }
      nodes { number labels(first: 10) { nodes { name } } }
    }
  }
}`;

/** The rest of one issue's events, for the rare one with more than 100. */
export const MORE_ISSUE_TIMELINE_QUERY = `
query($id: ID!, $after: String) {
  node(id: $id) {
    ... on Issue {
      timelineItems(first: 100, after: $after, itemTypes: ${ISSUE_TIMELINE_ITEM_TYPES}) {
        pageInfo { hasNextPage endCursor }
        nodes { ${ISSUE_TIMELINE_FIELDS} }
      }
    }
  }
}`;

/** A published release, its notes in `description` as GitHub's markdown. */
export interface Release {
  id: string;
  tagName: string;
  name: string | null;
  url: string;
  isDraft: boolean;
  isPrerelease: boolean;
  createdAt: string;
  publishedAt: string | null;
  description: string | null;
}

/**
 * One page of releases, newest first. A repository publishes a few a week at
 * most, so a page of 100 covers months and costs one point of the rate limit.
 */
export const RELEASES_QUERY = `
query($owner: String!, $name: String!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    releases(first: $first, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes { id tagName name url isDraft isPrerelease createdAt publishedAt description }
    }
  }
}`;

/** An open milestone, with GitHub's own count of the issues in it. */
/**
 * An open milestone as the Dashboard reads it, from the Milestones page's
 * stored rows.
 */
export interface Milestone {
  number: number;
  title: string;
  url: string;
  /** Null when it has no due date. */
  dueOn: string | null;
  createdAt: string;
  /** Pull requests count too on GitHub's side; these count issues only. */
  openIssues: { totalCount: number };
  closedIssues: { totalCount: number };
}

/** A team in the repository's organization, and everyone on it. */
export interface OrganizationTeam {
  slug: string;
  members: { nodes: Actor[] };
}

/**
 * One page of the organization's teams, each with its members, including the
 * members of its child teams, since a review request to a parent team reaches
 * them too. One call covers 100 teams of up to 100 people each; a member past
 * the hundredth is left out.
 */
export const TEAMS_QUERY = `
query($owner: String!, $after: String) {
  organization(login: $owner) {
    teams(first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { slug members(first: 100, membership: ALL) { nodes { login } } }
    }
  }
}`;
