import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

/**
 * The row, drawn above the composer as a card. Facts about the item, not
 * instructions about it: nothing here is editable, because editing it could
 * only break the link between the thread and the row it came from.
 */
const previewSchema = z.object({
  title: z.string(),
  number: z.number(),
  url: z.string(),
  /** One muted line beneath the title; each panel decides what earns a place. */
  meta: z.string(),
});

/**
 * What BB's new-thread composer is seeded with. The settings still decide
 * these — including the per-flag model from "Model by action" — and the
 * composer only lets one thread differ from them.
 */
const seedSchema = z.object({
  projectId: z.string(),
  /** Blank in settings arrives as null: "let BB choose". */
  providerId: z.string().nullable(),
  model: z.string().nullable(),
  permissionMode: z.enum(["accept-edits", "auto", "full"]),
  /**
   * What to do, as skills offered as chips over an empty composer. Each
   * picked chip's instruction is the "what to do" half of the prompt; the
   * rest is reassembled at submit.
   */
  skills: z.array(
    z.object({
      name: z.string(),
      reason: z.string(),
      instruction: z.string(),
      selected: z.boolean().optional(),
    }),
  ),
  preview: previewSchema,
  /**
   * Where the thread will run. `branch` is the pull request's head branch
   * when the thread will start in a worktree on it, which the composer's own
   * pickers cannot offer, so the panel hides them. Null when that is not
   * possible, with `note` saying why; the composer then picks as usual.
   */
  workspace: z.object({
    branch: z.string().nullable(),
    note: z.string().nullable(),
  }),
});

/**
 * BB's composer resolves a complete NewThreadRequest and guarantees it is
 * JSON-serializable, so this validates only the fields the plugin reads and
 * forwards the rest verbatim. `threads.spawn` validates the remainder
 * server-side, which is where that check belongs.
 */
const newThreadRequestSchema = z.looseObject({
  projectId: z.string().min(1),
  input: z.array(z.looseObject({ type: z.string() })).min(1),
});

const checksSchema = z.object({
  pass: z.number(),
  fail: z.number(),
  skip: z.number(),
  pending: z.number(),
  cancelled: z.number(),
  total: z.number(),
});

const feedbackEntrySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("review"),
    author: z.string(),
    avatarUrl: z.string(),
    bot: z.boolean().optional(),
    you: z.boolean().optional(),
    state: z.enum(["changes_requested", "approved", "commented"]),
    body: z.string(),
    url: z.string(),
    at: z.number(),
  }),
  z.object({
    kind: z.literal("thread"),
    author: z.string(),
    avatarUrl: z.string(),
    bot: z.boolean().optional(),
    you: z.boolean().optional(),
    path: z.string(),
    line: z.number().nullable(),
    status: z.enum(["unanswered", "replied", "waiting", "resolved"]),
    outdated: z.boolean(),
    replies: z.number(),
    body: z.string(),
    url: z.string(),
    at: z.number(),
  }),
  z.object({
    kind: z.literal("comment"),
    author: z.string(),
    avatarUrl: z.string(),
    bot: z.boolean().optional(),
    you: z.boolean().optional(),
    body: z.string(),
    url: z.string(),
    at: z.number(),
  }),
]);

const rowSchema = z.object({
  repo: z.string(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  isDraft: z.boolean(),
  flags: z.array(z.string()),
  group: z.enum(["needs-action", "ready-to-merge", "clean"]),
  checks: checksSchema,
  approvedBy: z.array(z.string()),
  commentedBy: z.array(z.string()),
  waitingOn: z.array(z.string()),
  awaitingReReview: z.boolean(),
  lastCommentBy: z.string().nullable(),
  unresolvedThreads: z.number(),
  outdatedThreads: z.number(),
  repliedThreads: z.number().optional(),
  unansweredBy: z.array(z.string()).optional(),
  /** Inline review comments, resolved threads included. */
  inlineComments: z.number().optional(),
  /**
   * Where it sits in its stack on GitHub, or null. A row stored before the
   * sweep read the whole stack reads as null until the next sweep.
   */
  stack: z
    .object({
      number: z.number(),
      position: z.number(),
      size: z.number(),
      entries: z.array(
        z.object({
          number: z.number(),
          title: z.string(),
          url: z.string(),
          state: z.enum(["open", "closed", "merged"]),
          // Optional so a row stored before approvals were read still parses.
          approved: z.boolean().optional(),
        }),
      ),
    })
    .nullable().optional()
    .catch(null),
  notedBy: z.array(z.string()),
  /** When GitHub last saw activity, in milliseconds, for the age and the stale flag. */
  updatedAt: z.number(),
  commentsCount: z.number(),
  /** Missing on rows stored before the sweep read them, until the next sweep. */
  changesRequestedBy: z.array(z.string()).optional(),
  additions: z.number().optional(),
  deletions: z.number().optional(),
  baseRefName: z.string().optional(),
  /** The commit at the head of the branch, and the checks failing on it. */
  headSha: z.string().optional(),
  failingChecks: z.array(z.string()).optional(),
  /** Every check on the head commit, for the menu the checks count opens. */
  checkList: z
    .array(
      z.object({
        name: z.string(),
        workflow: z.string().optional(),
        outcome: z.enum(["fail", "cancelled", "pending", "pass", "skip"]),
        url: z.string().optional(),
        startedAt: z.string().optional(),
        completedAt: z.string().optional(),
      }),
    )
    .optional(),
  /**
   * The failing checks you dismissed on this commit. Their "ci-failing" flag
   * is gone from `flags` while this is set.
   */
  dismissedChecks: z.array(z.string()).optional(),
  /** The local next-step note, or null. Never sent to GitHub. */
  note: z.string().nullable(),
  /** Comments since the pull request was last opened from the panel. */
  newComments: z.number(),
  canSpawn: z.boolean(),
  /** The newest thread for this PR, which its action opens. Null when it has none. */
  threadId: z.string().nullable(),
  /**
   * Every thread for this PR, newest first, so the row can offer the older
   * ones rather than pretending the newest is the only one. Includes
   * `threadId` as its first entry.
   */
  threadIds: z.array(z.string()),
});

export const rpcContract = defineRpcContract({
  listRows: {
    input: z.null(),
    output: z.object({
      rows: z.array(rowSchema),
      /** Days a pull request can await review untouched before it is stale. */
      staleAfterDays: z.number(),
      sweptAt: z.number().nullable(),
      /** The past hour of sweeps and what each cost on GitHub's GraphQL budget. */
      usage: z
        .object({
          syncs: z.array(
            z.object({ at: z.number(), points: z.number().nullable(), calls: z.number(), ms: z.number() }),
          ),
          budget: z.object({ used: z.number(), limit: z.number(), resetAt: z.number() }).nullable(),
        })
        .optional(),
      failedRepos: z.array(z.string()),
      /** Each failed repository's error, as `gh` reported it. */
      failureReasons: z.record(z.string(), z.string()).optional(),
      /** Discovered but not swept: no project here matches their remote. */
      skippedRepos: z.array(z.string()),
      truncated: z.boolean(),
      lastError: z.string().nullable(),
    }),
  },
  /**
   * Whether the clock should render at all, and which row's timer is running.
   * Read apart from the listing, after the rows are drawn, because asking the
   * Harvest plugin takes two Harvest API requests.
   */
  harvestState: {
    input: z.null(),
    output: z.object({
      available: z.boolean(),
      /**
       * The reference the running timer is against, so the matching row can
       * show it. Read on each listing reload rather than followed live: realtime
       * signals are scoped to the plugin that publishes them, so this plugin
       * cannot subscribe to the Harvest plugin's broadcast.
       */
      running: z
        .object({
          externalId: z.string(),
          groupId: z.string().nullable(),
          // Declared explicitly: zod strips unknown keys, so an omitted
          // field here silently disappears and the chip cannot tick.
          entryId: z.number(),
          startedAt: z.string().nullable(),
          projectName: z.string(),
          taskName: z.string(),
        })
        .nullable(),
    }),
  },
  /**
   * The Harvest surface, proxied.
   *
   * bb plugins cannot render each other's React components, so Issue Sweep
   * draws its own clock and forwards these to the Harvest plugin, which owns
   * every credential and every Harvest request. Reads degrade to an empty
   * answer; the write reports its failure.
   */
  harvestAssignments: {
    input: z.null(),
    output: z.object({
      projects: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          code: z.string().nullable(),
          clientName: z.string().nullable(),
          tasks: z.array(z.object({ id: z.number(), name: z.string() })),
        }),
      ),
    }),
  },
  harvestTrackedHours: {
    input: z.object({ externalId: z.string(), groupId: z.string().nullish() }).strict(),
    output: z.object({ hours: z.number() }),
  },
  harvestLastSelection: {
    input: z.object({ scope: z.string().nullable() }).strict(),
    // `exact` must be declared, or zod silently strips it and the picker
    // cannot tell a surface's own history from the global fallback.
    output: z
      .object({ projectId: z.number(), taskId: z.number(), exact: z.boolean() })
      .nullable(),
  },
  harvestStopTimer: {
    input: z.object({ entryId: z.number() }).strict(),
    output: z.null(),
  },
  harvestStartTimer: {
    input: z
      .object({
        projectId: z.number(),
        taskId: z.number(),
        notes: z.string(),
        externalReference: z
          .object({
            id: z.string(),
            groupId: z.string().nullable(),
            accountId: z.string().nullable(),
            permalink: z.string().nullable(),
          })
          .optional(),
      })
      .strict(),
    output: z.object({
      entry: z
        .object({
          id: z.number(),
          projectName: z.string(),
          taskName: z.string(),
          notes: z.string().nullable(),
          hours: z.number(),
          timerStartedAt: z.string().nullable(),
          externalReference: z
            .object({
              id: z.string(),
              groupId: z.string().nullable(),
              accountId: z.string().nullable(),
              permalink: z.string().nullable(),
            })
            .nullable(),
        })
        .nullable(),
    }),
  },
  refresh: {
    input: z.null(),
    output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
  },
  /** Saves the row's local note. An empty body deletes it. */
  setNote: {
    input: z.object({ repo: z.string(), number: z.number(), body: z.string() }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  /**
   * Records the pull request's current comment count as seen, so its "N new"
   * clears. Called when its link or thread is opened.
   */
  /**
   * Dismisses the row's failing checks on its current commit, or restores
   * them. Fails when the row has no failing checks to dismiss.
   */
  dismissChecks: {
    input: z.object({ repo: z.string(), number: z.number(), dismissed: z.boolean() }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  markSeen: {
    input: z.object({ repo: z.string(), number: z.number() }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  /**
   * What reviewers left on one pull request, read from GitHub when its
   * comments drawer opens. One GraphQL call per open; the sweep never makes it.
   */
  listFeedback: {
    input: z.object({ repo: z.string(), number: z.number() }).strict(),
    output: z.object({
      entries: z.array(feedbackEntrySchema),
      error: z.string().nullable(),
    }),
  },
  archiveThread: {
    input: z.object({ repo: z.string(), number: z.number() }).strict(),
    output: z.object({ ok: z.boolean(), reason: z.string().nullable() }),
  },
  /**
   * Everything the panel needs to open BB's composer for a pull request,
   * without starting anything. Answers one of three ways: the pull request
   * already has a thread, nothing can be started and here is why, or here are
   * the seeds.
   */
  workOnThisDraft: {
    input: z.object({ repo: z.string(), number: z.number() }).strict(),
    output: z.object({
      /** The thread already linked to this pull request; the panel opens it. */
      existingThreadId: z.string().nullable(),
      /** Why nothing can be started, or null. */
      reason: z.string().nullable(),
      /** Null whenever `existingThreadId` or `reason` is set. */
      seed: seedSchema.nullable(),
    }),
  },
  /**
   * Starts a thread from what the composer resolved, or returns the one
   * already linked to the pull request. Idempotent by design: two fast submits
   * must not produce two threads.
   */
  workOnThisSubmit: {
    input: z
      .object({
        repo: z.string(),
        number: z.number(),
        request: newThreadRequestSchema,
        /**
         * True when the dialog promised a worktree on the pull request's
         * branch. The composer's environment is then ignored, and a branch
         * that has since been taken is an error rather than a quiet fallback.
         */
        onBranch: z.boolean().optional(),
      })
      .strict(),
    output: z.object({
      threadId: z.string().nullable(),
      /** True when an existing thread was returned rather than a new one started. */
      existing: z.boolean(),
      reason: z.string().nullable(),
    }),
  },
});
