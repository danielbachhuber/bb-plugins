// The RPC contract between server.ts and app.tsx.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { REPOSITORY_PATTERN } from "./repository-pattern.js";

/** Published while a sync stores pages and when it finishes; the open dashboard re-reads. */
export const DASHBOARD_CHANNEL = "dashboard-changed";

/** The most rows one Batch starts subthreads for. */
export const BATCH_LIMIT = 50;

/** The span a page is reading: inclusive start, exclusive end, epoch ms. */
export const rangeSchema = z.object({ from: z.number(), to: z.number() });

export const activityDaySchema = z.object({
  start: z.number(),
  opened: z.number(),
  merged: z.number(),
  reviewed: z.number(),
  issuesOpened: z.number(),
  issuesClosed: z.number(),
});

/**
 * Whose page it is: a person, or a team, whose page adds up its members'.
 * A login or slug is GitHub's own, so it is bounded and has no path separators.
 */
export const subjectSchema = z.union([
  z.object({ login: z.string().min(1).max(100) }),
  z.object({ team: z.string().min(1).max(100) }),
]);

export const bucketSchema = z.object({ start: z.number(), end: z.number(), label: z.string() });

export const personActivitySchema = z.object({
  login: z.string(),
  requested: z.array(z.number()),
  /** The part of `requested` made of a team they then reviewed for. */
  pickedUp: z.array(z.number()),
  given: z.array(z.number()),
  requestedTotal: z.number(),
  pickedUpTotal: z.number(),
  givenTotal: z.number(),
});

export const authorActivitySchema = z.object({
  login: z.string(),
  opened: z.array(z.number()),
  merged: z.array(z.number()),
  openedTotal: z.number(),
  mergedTotal: z.number(),
});

/** Who a row is assigned to now, and the thread this plugin started for it. */
export const rowOwnershipSchema = {
  assignees: z.array(z.string()),
  threadId: z.string().nullable(),
};

export const awaitingReviewSchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  author: z.string().nullable(),
  ...rowOwnershipSchema,
  /** Who of them it waits on; on a team's page, the members asked by name. */
  reviewers: z.array(z.string()).optional(),
  requestedAt: z.string(),
  waitingDays: z.number(),
});

/** An open pull request waiting on a team the person is in, nobody started. See review/teams.ts. */
export const teamAwaitingSchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  author: z.string().nullable(),
  ...rowOwnershipSchema,
  teams: z.array(z.string()),
  /** People asked by name who have not reviewed yet. */
  named: z.array(z.string()),
  requestedAt: z.string(),
  waitingDays: z.number(),
});

/** One team's review requests over the period, and who picked them up. */
export const teamActivitySchema = z.object({
  slug: z.string(),
  requested: z.number(),
  pickedUp: z.number(),
  median: z.number(),
  p90: z.number(),
  waiting: z.number(),
  pickups: z.array(z.object({ login: z.string(), count: z.number() })),
});

export const authoredPullRequestSchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  /** No assignee here: the list is the person's own pull requests. */
  threadId: z.string().nullable(),
  /** Who opened it, which a team's page shows. */
  author: z.string().nullable().optional(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean(),
  createdAt: z.string(),
  mergedAt: z.string().nullable(),
  /** Lines added and removed; null when the mirror has not stored them. */
  size: z.number().nullable(),
  firstReviewDays: z.number().nullable(),
  followUps: z.number(),
  mergeDays: z.number().nullable(),
  waitingDays: z.number().nullable(),
});

/**
 * What an issue row draws after its title: its type, then its labels.
 * Optional, since pull request rows share the same schemas and have neither.
 */
export const issueTagsSchema = {
  labels: z.array(z.string()).optional(),
  issueType: z.string().nullable().optional(),
};

/** An open issue assigned to the person, with when it reached each step before it became theirs. */
export const assignedIssueSchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  author: z.string().nullable(),
  threadId: z.string().nullable(),
  openedAt: z.string(),
  /** Null when it never reached a milestone or project. */
  plannedAt: z.string().nullable(),
  /** Who of them holds it, which a team's page shows. */
  holders: z.array(z.string()).optional(),
  assignedAt: z.string(),
  updatedAt: z.string(),
  ...issueTagsSchema,
});

export const openItemSchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  author: z.string().nullable(),
  ...rowOwnershipSchema,
  isDraft: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Lines added and removed, for a pull request; null for an issue. */
  size: z.number().nullable(),
  ...issueTagsSchema,
});

/** How the open lists' toolbar narrows and orders them. See review/open-items.ts. */
export const openQuerySchema = z.object({
  sort: z.enum(["opened", "activity", "size", "author"]).default("opened"),
  direction: z.enum(["asc", "desc"]).default("asc"),
  author: z.string().max(100).nullable().default(null),
  /** Null for anyone, "" for nobody, or a login. */
  assignee: z.string().max(100).nullable().default(null),
  state: z.enum(["draft", "ready"]).nullable().default(null),
  quiet: z.boolean().default(false),
  /** Issues only: a label they carry, or null for any. */
  label: z.string().max(100).nullable().default(null),
  /** Issues only: their issue type, or null for any. */
  type: z.string().max(100).nullable().default(null),
});

const loginCountsSchema = z.array(z.object({ login: z.string(), count: z.number() }));

/** How the toolbar over a person's pull requests narrows and orders them. See review/list-query.ts. */
export const authoredQuerySchema = z.object({
  sort: z.enum(["opened", "merged", "firstReview", "mergeTime", "size"]).default("opened"),
  direction: z.enum(["asc", "desc"]).default("desc"),
  state: z.enum(["open", "draft", "merged", "closed"]).nullable().default(null),
});

/** How many of a person's pull requests are in each state, before the state filter. */
export const authoredFacetsSchema = z.object({ open: z.number(), draft: z.number(), merged: z.number(), closed: z.number() });

/** How the toolbar over a stage's queue narrows and orders it. See review/list-query.ts. */
export const waitingQuerySchema = z.object({
  sort: z.enum(["wait", "author"]).default("wait"),
  direction: z.enum(["asc", "desc"]).default("desc"),
  author: z.string().max(100).nullable().default(null),
  /** Null for anyone, "" for nobody, or a login. */
  assignee: z.string().max(100).nullable().default(null),
  /** Code review only: null for everything, or only what was asked of a team alone or of a named person. */
  askedOf: z.enum(["team", "person"]).nullable().default(null),
});

/** What each of a person menu's choices would leave, under the other filter. */
export const peopleFacetsSchema = z.object({ authors: loginCountsSchema, assignees: loginCountsSchema, nobody: z.number() });

/** What each of the toolbar's choices would leave, under the other filters. */
export const openFacetsSchema = z.object({
  authors: loginCountsSchema,
  assignees: loginCountsSchema,
  nobody: z.number(),
  drafts: z.number(),
  ready: z.number(),
  quiet: z.number(),
  labels: z.array(z.object({ name: z.string(), count: z.number() })),
  types: z.array(z.object({ name: z.string(), count: z.number() })),
});

export const stageKeySchema = z.enum(["triage", "ownership", "implement", "prepare", "review", "decision"]);

/** Every stage key, in flow order; `app.tsx` matches sub-paths against these. */
export const STAGE_KEYS = stageKeySchema.options;

export const stagePartSchema = z.object({
  left: z.number(),
  waiting: z.number(),
  median: z.number(),
  p75: z.number(),
  p90: z.number(),
  weekly: z.array(z.number()),
});

export const stageSummarySchema = z.object({
  key: stageKeySchema,
  label: z.string(),
  measures: z.string(),
  source: z.enum(["issue", "pullRequest"]),
  left: z.number(),
  waiting: z.number(),
  median: z.number(),
  p75: z.number(),
  p90: z.number(),
  weekly: z.array(z.number()),
  /** Code review only: the same measures where only a team was asked, and where someone was asked by name. */
  byAsked: z
    .object({ team: stagePartSchema, person: stagePartSchema })
    .optional(),
});

export const stageSpanSchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  author: z.string().nullable(),
  ...rowOwnershipSchema,
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  days: z.number(),
  /** Code review only: whether anyone was asked by name before the review, or only a team was. */
  askedOf: z.enum(["team", "person"]).optional(),
  /** Code review only: the teams and people still asked now, who have not reviewed since. */
  teams: z.array(z.string()).optional(),
  named: z.array(z.string()).optional(),
  ...issueTagsSchema,
});

/** Where everything opened in the period has got to, by path. See review/flow.ts. */
export const flowCountsSchema = z.object({
  issues: z.object({
    opened: z.number(),
    planned: z.number(),
    assignedFromPlan: z.number(),
    assignedWithoutPlan: z.number(),
    closedAssigned: z.number(),
    closedPlanned: z.number(),
    closedUntriaged: z.number(),
  }),
  pullRequests: z.object({
    opened: z.number(),
    drafted: z.number(),
    asked: z.number(),
    reviewedUnasked: z.number(),
    changesRequested: z.number(),
    approved: z.number(),
    merged: z.number(),
    mergedUnreviewed: z.number(),
    closed: z.number(),
  }),
});

const releaseSummaryShape = {
  tag: z.string(),
  url: z.string(),
  publishedAt: z.string(),
  total: z.number(),
  kinds: z.object({
    feat: z.number(),
    fix: z.number(),
    refactor: z.number(),
    chore: z.number(),
    deps: z.number(),
    none: z.number(),
  }),
  people: z.array(z.object({ login: z.string(), merged: z.number(), reviews: z.number() })),
  bot: z.number(),
  missing: z.number(),
};

/** The releases published in the period. See review/releases.ts. */
export const minorReleaseSchema = z.object({
  ...releaseSummaryShape,
  patches: z.array(z.object({ ...releaseSummaryShape, firstLine: z.string().nullable() })),
});

export const releasesSchema = z.object({
  published: z.number(),
  patches: z.number(),
  minors: z.array(minorReleaseSchema),
  /** Minors published before the period, which See more reads in batches. */
  older: z.number(),
});

/** What arrived and finished in each bucket, and where each bucket's arrivals finished. See review/flows.ts. */
export const bucketFlowsSchema = z.object({
  started: z.array(z.number()),
  finished: z.array(z.number()),
  flows: z.array(z.array(z.number())),
  fromEarlier: z.array(z.number()),
  open: z.array(z.number()),
  asked: z.array(z.number()).nullable(),
  median: z.number(),
  p90: z.number(),
});

/** Issues closed in each bucket: completed by issue type, and closed without the work. */
export const closedIssuesSchema = z.object({
  /** A row per issue type, busiest first; `null` is issues with no type, last. */
  types: z.array(z.object({ name: z.string().nullable(), completed: z.array(z.number()) })),
  notPlanned: z.array(z.number()),
  duplicate: z.array(z.number()),
});

/** One repository the title's switcher offers. */
export const repositoryChoiceSchema = z.object({
  repository: z.string(),
  /** When its mirror last finished a sync, or null when it has none yet. */
  syncedAt: z.number().nullable(),
});

export const repositoriesSchema = z.object({
  selected: z.string().nullable(),
  repositories: z.array(repositoryChoiceSchema),
});

export const syncStatusSchema = z.object({
  /** When the last sync finished, epoch ms; null before the first one has. */
  syncedAt: z.number().nullable(),
  running: z.boolean(),
  /** False until the first sync has reached two years back. */
  backfillDone: z.boolean(),
  /** Pull requests stored for the repository so far. */
  pullRequests: z.number(),
  /** Issues stored for the repository so far. */
  issues: z.number(),
  /** Why the last sync failed, if it did. */
  error: z.string().nullable(),
  /** The past hour of syncs and what each cost on GitHub's GraphQL budget. */
  usage: z
    .object({
      syncs: z.array(z.object({ at: z.number(), points: z.number().nullable(), calls: z.number(), ms: z.number() })),
      budget: z.object({ used: z.number(), limit: z.number(), resetAt: z.number() }).nullable(),
    })
    .optional(),
});

export const milestoneSummarySchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  /** Epoch ms; null when it has no due date. */
  due: z.number().nullable(),
  open: z.number(),
  closed: z.number(),
  /** Open issues in it with nobody assigned. */
  nobody: z.number(),
  /** Issues added to it in each bucket. */
  added: z.array(z.number()),
  /** Issues in it that closed in each bucket. */
  closedIn: z.array(z.number()),
  /** Open issues that were added during the period. */
  openAdded: z.number(),
});

export const issueStandingSchema = z.enum(["nobody", "assigned", "draft", "review", "approved"]);

export const milestoneIssueSchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  standing: issueStandingSchema,
  /** When it joined the milestone, epoch ms. */
  addedAt: z.number(),
  ...rowOwnershipSchema,
  ...issueTagsSchema,
});

export const closedMilestoneIssueSchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  closedAt: z.number(),
  /** Closed as not planned or a duplicate, rather than done. */
  notDone: z.boolean(),
  ...rowOwnershipSchema,
  ...issueTagsSchema,
});

export const rpcContract = defineRpcContract({
  "dashboard.people_activity": {
    input: z.object({ range: rangeSchema }),
    output: z.object({
      /** The configured repository, or null when it has not been set. */
      repository: z.string().nullable(),
      buckets: z.array(bucketSchema),
      stages: z.array(stageSummarySchema),
      flow: flowCountsSchema,
      releases: releasesSchema,
      /** Opened to merged, and requested to reviewed, for the charts that open the velocity sections. */
      velocity: z.object({ merge: bucketFlowsSchema, review: bucketFlowsSchema }),
      closedIssues: closedIssuesSchema,
      /** Every open milestone, most active in the period first. */
      milestones: z.array(milestoneSummarySchema),
      authors: z.array(authorActivitySchema),
      people: z.array(personActivitySchema),
      /** Every team asked for a review in the period, most asked first. */
      teams: z.array(teamActivitySchema),
      /** The organization the team slugs belong to, for their names. */
      organization: z.string().nullable(),
      /** Everyone the person finder offers, most recently active first. */
      everyone: z.array(z.string()),
      /** The teams it offers, by slug, the one with the most recently active member first. */
      everyTeam: z.array(z.string()),
      sync: syncStatusSchema,
    }),
  },
  "dashboard.person_activity": {
    input: z.object({
      subject: subjectSchema,
      range: rangeSchema,
      /** Which page of their pull requests; clamped into range by the server. */
      authoredPage: z.number().int().min(0).max(10_000).default(0),
      authoredQuery: authoredQuerySchema.default(authoredQuerySchema.parse({})),
    }),
    output: z.object({
      repository: z.string().nullable(),
      subject: subjectSchema,
      /** A team's members, A to Z; empty on a person's page. */
      members: z.array(z.string()),
      /** The teams a person is in, A to Z; empty on a team's page. */
      teams: z.array(z.string()),
      buckets: z.array(bucketSchema),
      /** Their pull requests opened and merged, and where each bucket's went. */
      authorFlows: bucketFlowsSchema,
      /** Null when the person has no review activity in the period. */
      activity: personActivitySchema.nullable(),
      awaiting: z.array(awaitingReviewSchema),
      /** Open pull requests waiting on a team they are in, with no review since, longest wait first. */
      teamAwaiting: z.array(teamAwaitingSchema),
      /** The organization the team slugs belong to, for their names. */
      organization: z.string().nullable(),
      /**
       * Every open issue assigned to them now, longest held first. Sent whole,
       * since one person holds a few dozen at most, and the line over the list
       * reads the median across all of them.
       */
      assignedIssues: z.array(assignedIssueSchema),
      /** Issues assigned to them that closed in the period. */
      issuesClosed: z.number(),
      /** What they did on each local day of the period, by kind, for the strips at the top. */
      activityDays: z.array(activityDaySchema),
      /** One page of their pull requests, as the toolbar narrows and orders them. */
      authored: z.array(authoredPullRequestSchema),
      /** All of their pull requests in the period, before the state filter. */
      authoredTotal: z.number(),
      authoredFacets: authoredFacetsSchema,
      /** The page that came back, and how the whole list divides into pages. */
      authoredPaging: z.object({
        page: z.number(),
        pages: z.number(),
        from: z.number(),
        to: z.number(),
        total: z.number(),
      }),
      /** Everyone the person finder offers, most recently active first. */
      everyone: z.array(z.string()),
      /** The teams it offers, by slug, the one with the most recently active member first. */
      everyTeam: z.array(z.string()),
      sync: syncStatusSchema,
    }),
  },
  "dashboard.stage_detail": {
    input: z.object({
      stage: stageKeySchema,
      range: rangeSchema,
      /** Which page of what is waiting; clamped into range by the server. */
      waitingPage: z.number().int().min(0).max(10_000).default(0),
      waitingQuery: waitingQuerySchema.default(waitingQuerySchema.parse({})),
    }),
    output: z.object({
      repository: z.string().nullable(),
      buckets: z.array(bucketSchema),
      stage: stageSummarySchema.extend({
        spread: z.array(z.object({ label: z.string(), count: z.number() })),
        /** `team` is how many of `count` were asked of a team only, for Code review. */
        queue: z.array(z.object({ label: z.string(), count: z.number(), late: z.boolean(), team: z.number().optional() })),
        series: z.array(
          z.object({ label: z.string(), count: z.number(), median: z.number(), p90: z.number() }),
        ),
        /** One page of what is in the stage now, as the toolbar narrows and orders it. */
        waitingNow: z.array(stageSpanSchema),
      }),
      waitingFacets: peopleFacetsSchema,
      /** The organization the team slugs belong to, for their names. */
      organization: z.string().nullable(),
      waitingPaging: z.object({
        page: z.number(),
        pages: z.number(),
        from: z.number(),
        to: z.number(),
        total: z.number(),
      }),
      /** Everyone the person finder offers, most recently active first. */
      everyone: z.array(z.string()),
      /** The teams it offers, by slug, the one with the most recently active member first. */
      everyTeam: z.array(z.string()),
      sync: syncStatusSchema,
    }),
  },
  /** One milestone's page: every issue in it, where each open one stands, and its history. */
  "dashboard.milestone_detail": {
    input: z.object({ number: z.number().int().min(1), range: rangeSchema }),
    output: z.object({
      repository: z.string().nullable(),
      buckets: z.array(bucketSchema),
      /** Null when the repository has no open milestone with this number. */
      milestone: milestoneSummarySchema.nullable(),
      open: z.array(milestoneIssueSchema),
      closed: z.array(closedMilestoneIssueSchema),
      history: z.object({ at: z.array(z.number()), total: z.array(z.number()), closed: z.array(z.number()) }),
      everyone: z.array(z.string()),
      everyTeam: z.array(z.string()),
      sync: syncStatusSchema,
    }),
  },
  /** The next batch of minors published before `before`, epoch ms, for See more. */
  "dashboard.older_releases": {
    input: z.object({ before: z.number(), count: z.number().int().min(1).max(50).default(10) }),
    output: z.object({ minors: z.array(minorReleaseSchema), more: z.boolean() }),
  },
  /**
   * Starts a thread for one issue or pull request and remembers it, so the
   * row offers to open that thread rather than start a second one. The
   * composer builds the request; this forwards it and adds the title.
   */
  "dashboard.start_thread": {
    input: z.object({
      kind: z.enum(["issue", "pull"]),
      number: z.number(),
      title: z.string(),
      request: z.record(z.string(), z.unknown()),
    }),
    output: z.object({ threadId: z.string() }),
  },
  /**
   * One page of every open issue or pull request, oldest first, whatever the
   * period: what the Issues and Pull requests headings open.
   */
  "dashboard.open_items": {
    input: z.object({
      kind: z.enum(["issue", "pull"]),
      page: z.number().int().min(0).max(10_000).default(0),
      query: openQuerySchema.default(openQuerySchema.parse({})),
    }),
    output: z.object({
      repository: z.string().nullable(),
      kind: z.enum(["issue", "pull"]),
      rows: z.array(openItemSchema),
      /** Everything open of the kind, before the query narrows it. */
      totalOpen: z.number(),
      facets: openFacetsSchema,
      paging: z.object({
        page: z.number(),
        pages: z.number(),
        from: z.number(),
        to: z.number(),
        total: z.number(),
      }),
      /** Everyone the person finder offers, most recently active first. */
      everyone: z.array(z.string()),
      /** The teams it offers, by slug, the one with the most recently active member first. */
      everyTeam: z.array(z.string()),
      sync: syncStatusSchema,
    }),
  },
  /**
   * Every row the query matches, on every page, for Batch to tick from. Read
   * when Batch opens, not with each page.
   */
  "dashboard.open_items_matching": {
    input: z.object({ kind: z.enum(["issue", "pull"]), query: openQuerySchema }),
    output: z.object({ rows: z.array(openItemSchema) }),
  },
  /** Every one of a person's pull requests the query matches, on every page, for Batch. */
  "dashboard.authored_matching": {
    input: z.object({ subject: subjectSchema, range: rangeSchema, query: authoredQuerySchema }),
    output: z.object({ rows: z.array(authoredPullRequestSchema) }),
  },
  /** Everything waiting in a stage that the query matches, on every page, for Batch. */
  "dashboard.stage_waiting_matching": {
    input: z.object({ stage: stageKeySchema, query: waitingQuerySchema }),
    output: z.object({ rows: z.array(stageSpanSchema) }),
  },
  /**
   * Starts one main thread from the composer's request, then a subthread
   * under it for each row, with the same provider, model, and environment,
   * and remembers each subthread on its row as start_thread does.
   */
  "dashboard.start_batch": {
    input: z.object({
      kind: z.enum(["issue", "pull"]),
      title: z.string().max(300),
      rows: z.array(z.object({ number: z.number(), title: z.string(), url: z.string() })).min(1).max(BATCH_LIMIT),
      request: z.record(z.string(), z.unknown()),
    }),
    output: z.object({
      threadId: z.string(),
      subthreads: z.array(z.object({ number: z.number(), threadId: z.string() })),
      failed: z.array(z.object({ number: z.number(), error: z.string() })),
    }),
  },
  /**
   * The bb project checked out from the repository, which the composer opens
   * in, or null when no project's remote matches it.
   */
  "dashboard.repository_project": {
    input: z.null(),
    output: z.object({ projectId: z.string().nullable() }),
  },
  "dashboard.sync_status": {
    input: z.null(),
    output: syncStatusSchema,
  },
  "dashboard.sync_now": {
    input: z.null(),
    output: syncStatusSchema,
  },
  /** The repositories added to the title's switcher, and the one shown. Reads nothing from GitHub. */
  "dashboard.repositories": {
    input: z.null(),
    output: repositoriesSchema,
  },
  /** Shows another repository. Its mirror syncs when it is over 30 minutes old; no other does. */
  "dashboard.select_repository": {
    input: z.object({ repository: z.string().regex(REPOSITORY_PATTERN).max(200) }),
    output: repositoriesSchema,
  },
  /** Takes a repository off the switcher and deletes its mirror. Not the one on screen. */
  "dashboard.remove_repository": {
    input: z.object({ repository: z.string().regex(REPOSITORY_PATTERN).max(200) }),
    output: repositoriesSchema,
  },
});

export type RepositoryChoice = z.infer<typeof repositoryChoiceSchema>;
export type Repositories = z.infer<typeof repositoriesSchema>;

export type SyncStatus = z.infer<typeof syncStatusSchema>;
export type PeopleActivityResult = z.infer<(typeof rpcContract)["dashboard.people_activity"]["output"]>;
export type BucketFlows = z.infer<typeof bucketFlowsSchema>;
export type Releases = z.infer<typeof releasesSchema>;
export type MinorRelease = z.infer<typeof minorReleaseSchema>;
export type OlderReleases = z.infer<(typeof rpcContract)["dashboard.older_releases"]["output"]>;
export type FlowCounts = z.infer<typeof flowCountsSchema>;
export type StageSummary = z.infer<typeof stageSummarySchema>;
export type ClosedIssues = z.infer<typeof closedIssuesSchema>;
export type TeamAwaiting = z.infer<typeof teamAwaitingSchema>;
export type TeamActivity = z.infer<typeof teamActivitySchema>;
export type StageSpan = z.infer<typeof stageSpanSchema>;
export type StageKey = z.infer<typeof stageKeySchema>;
export type AssignedIssue = z.infer<typeof assignedIssueSchema>;
export type ActivityDay = z.infer<typeof activityDaySchema>;
export type MilestoneSummary = z.infer<typeof milestoneSummarySchema>;
export type IssueStanding = z.infer<typeof issueStandingSchema>;
export type MilestoneIssue = z.infer<typeof milestoneIssueSchema>;
export type ClosedMilestoneIssue = z.infer<typeof closedMilestoneIssueSchema>;
export type MilestoneDetailResult = z.infer<(typeof rpcContract)["dashboard.milestone_detail"]["output"]>;
export type StageDetailResult = z.infer<(typeof rpcContract)["dashboard.stage_detail"]["output"]>;
export type Subject = z.infer<typeof subjectSchema>;
export type PersonActivityResult = z.infer<(typeof rpcContract)["dashboard.person_activity"]["output"]>;

export type OpenItemsResult = z.infer<(typeof rpcContract)["dashboard.open_items"]["output"]>;
export type OpenItem = z.infer<typeof openItemSchema>;
export type OpenQuery = z.infer<typeof openQuerySchema>;
export type OpenFacets = z.infer<typeof openFacetsSchema>;
export type AuthoredQuery = z.infer<typeof authoredQuerySchema>;
export type AuthoredFacets = z.infer<typeof authoredFacetsSchema>;
export type AuthoredPullRequest = z.infer<typeof authoredPullRequestSchema>;
export type WaitingQuery = z.infer<typeof waitingQuerySchema>;
export type PeopleFacets = z.infer<typeof peopleFacetsSchema>;
export type StartBatchResult = z.infer<(typeof rpcContract)["dashboard.start_batch"]["output"]>;
