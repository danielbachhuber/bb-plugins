// The RPC contract between server.ts and app.tsx.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export { CONTEXT_CHANNEL, GOALS_CHANNEL, LIMITS_CHANNEL, TURNS_CHANNEL, USAGE_CHANNEL } from "./channels.js";

/** The page's longest range is a week; allow a little over for clock skew. */
export const MAX_WINDOW_MS = 9 * 24 * 3_600_000;

const tokens = {
  input: z.number(),
  cacheRead: z.number(),
  output: z.number(),
};

export const hourUsageSchema = z.object({ hour: z.number(), ...tokens });

export const threadUsageSchema = z.object({
  threadId: z.string(),
  title: z.string().nullable(),
  projectId: z.string(),
  projectName: z.string().nullable(),
  providerId: z.string(),
  /** When it was archived or deleted; null while it is active. */
  archivedAt: z.number().nullable(),
  turns: z.number(),
  /** Its latest recorded context size, or null before any. */
  context: z.number().nullable(),
  /** Each of its finished turns that started in the window: when, and how long it took in milliseconds; oldest first. */
  turnTimes: z.array(z.object({ at: z.number(), ms: z.number() })).optional(),
  /** Its tokens per hour in the window, for its sparkline. */
  hours: z.array(z.object({ hour: z.number(), total: z.number() })),
  /** Its tokens over its whole life, as its header counts them; more than the window's when it ran before it. */
  lifetime: z.number().optional(),
  ...tokens,
});

/** A thread in the title bar popover's list. See session_threads. */
export const sessionThreadSchema = z.object({
  threadId: z.string(),
  title: z.string().nullable(),
  archivedAt: z.number().nullable(),
  /** Its tokens since the session began, subagents included. */
  tokens: z.number(),
  /** Its current goal; null without one. */
  goal: z
    .object({
      states: z.array(z.enum(["todo", "current", "done", "dropped"])),
      counts: z.array(z.object({ done: z.number(), total: z.number() }).nullable()),
      outcome: z.enum(["met", "partly", "not"]).nullable(),
      /** All the goal has used, across sessions. */
      spentTokens: z.number(),
      /** Its token estimate; null when it has none. */
      estimate: z.tuple([z.number(), z.number()]).nullable(),
    })
    .nullable(),
});

export type SessionThread = z.infer<typeof sessionThreadSchema>;

/** How many of a thread's latest usage rows the header and its summary read. */
export const MAX_ROWS = 1_000;

export const usageAtSchema = z.object({ at: z.number(), ...tokens });

export const turnDetailSchema = z.object({
  turnId: z.string().nullable(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  usageAt: z.number(),
  prompt: z.string().nullable(),
  /** Where the turn's time went, in milliseconds; null before timings were recorded or while it runs. */
  time: z.object({ model: z.number(), tools: z.number(), waiting: z.number() }).nullable().optional(),
  ...tokens,
});

/** One turn's length, tokens, and commands. See turnSummaries. */
export const turnSummarySchema = z.object({
  turnId: z.string(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  commands: z.number(),
  tools: z.number(),
  time: z.object({ model: z.number(), tools: z.number(), waiting: z.number() }).nullable(),
  /** Model calls so far. */
  calls: z.number(),
  /** Claude Code subagents' calls during the turn, and their tokens, already in the turn's tokens. */
  subagentCalls: z.number(),
  subagentTokens: z.number(),
  /** Claude's 80% ranges for the turn. See usage/forecast.ts. */
  forecast: z
    .object({
      calls: z.tuple([z.number(), z.number()]),
      timeMs: z.tuple([z.number(), z.number()]),
      tokens: z.tuple([z.number(), z.number()]).nullable(),
      context: z.number().nullable(),
      note: z.string().nullable(),
      /** Time per call the time range assumed. */
      paceMs: z.number().nullable().optional(),
      /** Waits Claude named, included in the time range. */
      waitMs: z.tuple([z.number(), z.number()]).nullable().optional(),
      /** Subagent calls forecast, additions included, and their tokens, already in `tokens`. */
      subagentCalls: z.tuple([z.number(), z.number()]).nullable().optional(),
      subagentTokens: z.tuple([z.number(), z.number()]).nullable().optional(),
      /** The part of `subagentCalls` added partway through the turn. */
      addedSubagentCalls: z.tuple([z.number(), z.number()]).nullable().optional(),
    })
    .nullable(),
  /** The model, speed, and reasoning level it ran with. */
  settings: z
    .object({ model: z.string().nullable(), serviceTier: z.string().nullable(), reasoningLevel: z.string().nullable() })
    .nullable(),
  ...tokens,
});

/** What one turn ran. See turnWork. */
export const turnWorkSchema = z.object({
  commands: z.array(z.object({ command: z.string(), ms: z.number().nullable() })),
  moreCommands: z.number(),
  kinds: z.array(z.object({ kind: z.string(), count: z.number(), ms: z.number() })),
});

const thresholdsSchema = z.object({ warning: z.number().nullable(), error: z.number().nullable() });

const splitSchema = z.object({ model: z.number(), tools: z.number(), waiting: z.number() });

/** Where the period's finished turns spent their time. See timeBreakdown. */
export const turnTimeSchema = z.object({
  turns: z.number(),
  split: splitSchema,
  kinds: z.array(z.object({ kind: z.string(), ms: z.number(), count: z.number() })),
  questions: z.number(),
  lengths: z.array(z.object({ turns: z.number(), split: splitSchema })),
  /** The shell commands that took the most time, grouped by commandKey. */
  commands: z.array(
    z.object({ command: z.string(), runs: z.number(), totalMs: z.number(), medianMs: z.number(), longestMs: z.number() }),
  ),
});

export type TurnTimeBreakdown = z.infer<typeof turnTimeSchema>;

/** A subscription's usage limit window and where it's headed. See limits.ts. */
export const limitSchema = z.object({
  providerId: z.string(),
  accountKey: z.string().nullable(),
  label: z.string(),
  kind: z.string(),
  usedPercent: z.number(),
  resetsAt: z.number(),
  sampledAt: z.number(),
  pacePerHour: z.number().nullable(),
  projectedPercent: z.number().nullable(),
  runsOutAt: z.number().nullable(),
  tone: z.enum(["ok", "warning", "error"]),
  /** The provider's tokens in the past hour, for the chart's bars at this pace. */
  lastHourTokens: z.number(),
  /**
   * A session's tokens in each 15 minutes since it began, oldest first, for the
   * title bar's spark chart. Between sessions, the weekly limit's past five hours.
   */
  slots: z.array(z.number()).optional(),
  /** About how many tokens the whole window holds; null while there's too little to tell; absent when it can't be told. See sizeOf. */
  sizeTokens: z.number().nullable().optional(),
});

export type Limit = z.infer<typeof limitSchema>;

const rangeSchema = z.object({ low: z.number(), high: z.number() }).nullable();
const spentSchema = z.object({ turns: z.number(), tokens: z.number(), ms: z.number() });

/** A thread's current goal, as the band above its conversation shows it. */
const entryStateSchema = z.enum(["todo", "current", "done", "dropped"]);

export const goalViewSchema = z.object({
  id: z.number(),
  shape: z.enum(["task", "exploration", "project", "none"]),
  text: z.string(),
  /** The "Done is" list: each entry's state, and a count on a grouped one. */
  entries: z.array(
    z.object({
      label: z.string(),
      state: entryStateSchema,
      count: z.object({ done: z.number(), total: z.number() }).optional(),
    }),
  ),
  /** How much the list holds: up to 5 entries at low, 25 at high. */
  detail: z.enum(["low", "high"]),
  pr: z.string().nullable(),
  setBy: z.enum(["spawner", "agent", "you"]),
  setAt: z.number(),
  reason: z.string().nullable(),
  outcome: z.enum(["met", "partly", "not"]).nullable(),
  outcomeNote: z.string().nullable(),
  estimate: z.object({ turns: rangeSchema, tokens: rangeSchema, minutes: rangeSchema }),
  spent: spentSchema,
  /** "1 of 3 · Tests pass", "Exploring", "Met"; null for a thread with no goal to show. */
  label: z.string().nullable(),
  /** "~2–5 turns left", "past estimate", or null. */
  left: z.string().nullable(),
  /** How many times the goal was revised. */
  revisions: z.number(),
});

const outcomeGroupSchema = z.object({
  label: z.string(),
  count: z.number(),
  medianTurns: z.number().nullable(),
  medianTokens: z.number().nullable(),
  medianMinutes: z.number().nullable(),
});
const recordSchema = z.object({ inside: z.number(), of: z.number() });

export type GoalViewData = z.infer<typeof goalViewSchema>;
export type OutcomeGroup = z.infer<typeof outcomeGroupSchema>;

export const rpcContract = defineRpcContract({
  /** Each subscription's limits from the latest reading, for the meters above the chart. */
  usage_limits: {
    input: z.null(),
    output: z.object({
      limits: z.array(limitSchema),
      /** When the providers were last read; null before the first reading. */
      polledAt: z.number().nullable(),
      /** Why the last reading failed, if it did. */
      error: z.string().nullable(),
    }),
  },
  /** Tokens per hour since `since`, without the page's thread list, for the title bar's chart. */
  usage_hours: {
    input: z.object({ since: z.number().int().nonnegative() }),
    output: z.object({ hours: z.array(hourUsageSchema) }),
  },
  /**
   * The threads that used the most of one provider's tokens since `since`,
   * subagents included, each with its current goal's progress and what the
   * goal has spent against its token estimate. For the title bar's popover.
   */
  session_threads: {
    input: z.object({ since: z.number().int().nonnegative(), providerId: z.string().min(1).max(100), limit: z.number().int().min(1).max(25) }),
    output: z.object({
      threads: z.array(sessionThreadSchema),
      /** The threads past `limit`, and their tokens. */
      more: z.object({ count: z.number(), tokens: z.number() }),
    }),
  },
  usage_window: {
    input: z.object({ since: z.number().int().nonnegative() }),
    output: z.object({
      hours: z.array(hourUsageSchema),
      threads: z.array(threadUsageSchema),
      /** When this plugin started recording; earlier hours may be missing turns. */
      recordingSince: z.number(),
      /** The context warning and error settings in tokens; null when one is off. */
      contextThresholds: thresholdsSchema,
      turnTime: turnTimeSchema,
    }),
  },
  thread_usage: {
    input: z.object({ threadId: z.string().min(1).max(200) }),
    output: z.object({
      input: z.number(),
      cacheRead: z.number(),
      output: z.number(),
      total: z.number(),
      turns: z.number(),
      /** The latest usage rows, up to MAX_ROWS, oldest first, subagents' calls included. */
      recent: z.array(usageAtSchema),
      /** Claude Code subagents the thread ran and the tokens they used, which bb does not report. */
      subagents: z.object({ count: z.number(), tokens: z.number() }),
    }),
  },
  /** The thread's usage by turn, with the message that began each. Reads bb, so it runs when the summary opens. */
  thread_turns: {
    input: z.object({ threadId: z.string().min(1).max(200) }),
    output: z.object({ turns: z.array(turnDetailSchema) }),
  },
  /**
   * Each turn's length, tokens, and commands, from the ledger alone, for the
   * line under each turn and the strip above the composer. Oldest first.
   */
  thread_turn_summaries: {
    input: z.object({ threadId: z.string().min(1).max(200) }),
    output: z.object({ turns: z.array(turnSummarySchema) }),
  },
  /** What one turn ran, read when its summary's card opens. */
  thread_turn_work: {
    input: z.object({ threadId: z.string().min(1).max(200), turnId: z.string().min(1).max(200) }),
    output: turnWorkSchema,
  },
  /**
   * The thread's latest context size and the warning setting, for the meter
   * above the composer. Null `context` means none recorded yet.
   */
  thread_context: {
    input: z.object({ threadId: z.string().min(1).max(200) }),
    output: z.object({
      context: z
        .object({
          usedTokens: z.number(),
          contextWindow: z.number().nullable(),
          autoCompactAt: z.number().nullable(),
          at: z.number(),
        })
        .nullable(),
      /** Tokens the thread's latest recorded turn used. */
      lastTurn: z.number().nullable(),
      /** The context warning and error settings in tokens; null when one is off. */
      thresholds: thresholdsSchema,
      /** Archived or deleted threads get no meter. */
      archived: z.boolean(),
      /** When the prompt cache from the latest call expires; null when the provider reports no lifetime. */
      cacheExpiresAt: z.number().nullable(),
    }),
  },
  /** How many active threads have their latest context past the warning setting, and past the error one, for the sidebar. */
  context_levels: {
    input: z.null(),
    output: z.object({ warning: z.number(), error: z.number() }),
  },
  /** The thread's current goal for the band above its conversation; null without one or with the setting off. */
  thread_goal: {
    input: z.object({ threadId: z.string().min(1).max(200) }),
    output: z.object({ goal: goalViewSchema.nullable(), show: z.boolean() }),
  },
  /** The stage label of every active thread with a goal, for the sidebar rows. */
  sidebar_goals: {
    input: z.null(),
    output: z.object({
      show: z.boolean(),
      goals: z.array(z.object({ threadId: z.string(), label: z.string(), stages: z.number(), reached: z.number(),
        /** Each entry's state, in order, for the donut's segments. */
        states: z.array(entryStateSchema),
        /** Each entry's count, null without one, so grouped entries weigh in the donut by their items. */
        counts: z.array(z.object({ done: z.number(), total: z.number() }).nullable()), outcome: z.enum(["met", "partly", "not"]).nullable(), left: z.string().nullable(),
        /** An Impromptu UI card above the thread's composer still has an open item. */
        openCard: z.boolean(),
        /** The thread's last turn failed, as on a provider error, even while bb waits to retry it. */
        failed: z.boolean(),
        /** A background agent or command the thread started is still running. */
        background: z.enum(["background-agent", "background-command"]).nullable() })),
    }),
  },
  /** Each open goal's text and "Done is" list for the given threads, whatever the sidebar setting, for Thread Commander's lanes. */
  goal_progress: {
    input: z.object({ threadIds: z.array(z.string().min(1).max(200)).max(2000) }),
    output: z.object({
      goals: z.array(z.object({
        threadId: z.string(),
        text: z.string(),
        entries: z.array(z.object({ label: z.string(), state: entryStateSchema, count: z.object({ done: z.number(), total: z.number() }).nullable() })),
        /** Time or tokens left on the estimate, such as "~2 turns left", or null. */
        left: z.string().nullable(),
        /** The thread's last turn failed, as on a provider error, even while bb waits to retry it. */
        failed: z.boolean(),
      })),
    }),
  },
  /** Outcomes since `since`: tokens and time per outcome, goal vs no goal by start, and how estimates held. */
  goal_outcomes: {
    input: z.object({ since: z.number().int().nonnegative() }),
    output: z.object({
      outcomes: z.array(z.object({ outcome: z.enum(["met", "partly", "not"]), count: z.number(), medianTokens: z.number().nullable(), medianMinutes: z.number().nullable() })),
      open: z.number(),
      byStart: z.array(z.object({ origin: z.string(), withGoal: outcomeGroupSchema, withoutGoal: outcomeGroupSchema })),
      estimates: z.object({ turns: recordSchema, tokens: recordSchema, minutes: recordSchema }),
    }),
  },
  /** Asks bb to compact the thread, which runs /compact as a turn. Only an idle or errored thread can. */
  compact_thread: {
    input: z.object({ threadId: z.string().min(1).max(200) }),
    output: z.object({ ok: z.literal(true) }),
  },
});

export type HourUsage = z.infer<typeof hourUsageSchema>;
export type ThreadUsage = z.infer<typeof threadUsageSchema>;
export type UsageAt = z.infer<typeof usageAtSchema>;
export type TurnDetail = z.infer<typeof turnDetailSchema>;
export type TurnSummary = z.infer<typeof turnSummarySchema>;
export type TurnWork = z.infer<typeof turnWorkSchema>;
