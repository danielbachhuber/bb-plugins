// Gather what other plugins know about threads: goals from Tokenomics, open
// cards from Impromptu UI. The caller supplies `call`, so this runs in tests
// without bb. Per refresh it makes two calls, plus one per thread that has an
// open card. A Tokenomics too old for goal_progress costs one more call, to
// sidebar_goals, whose stops have no labels.
import type { Extras } from "./derive";
import type { Goal, Stop } from "./types";

export type PluginCall = (pluginId: string, method: string, input: unknown) => Promise<unknown>;

interface GoalProgress {
  goals: { threadId: string; text: string; entries: Stop[]; left: string | null; failed: boolean }[];
}
interface SidebarGoals {
  show: boolean;
  goals: { threadId: string; label: string; stages: number; reached: number; states?: Stop["state"][]; failed: boolean; outcome: string | null; left?: string | null }[];
}

const finished = (stops: readonly Stop[]) => stops.filter((stop) => stop.state === "done" || stop.state === "dropped").length;

/** Goals from Tokenomics' goal_progress, or from sidebar_goals when it is too old to have it. */
async function readGoals(call: PluginCall, threadIds: readonly string[], active: Set<string>): Promise<{ goals: Record<string, Goal>; failed: string[] }> {
  const goals: Record<string, Goal> = {};
  const failed: string[] = [];
  try {
    const progress = (await call("tokenomics", "goal_progress", { threadIds })) as GoalProgress;
    for (const goal of progress.goals) {
      if (!active.has(goal.threadId)) continue;
      if (goal.failed) failed.push(goal.threadId);
      if (goal.entries.length === 0) continue;
      goals[goal.threadId] = { text: goal.text, done: finished(goal.entries), total: goal.entries.length, stops: goal.entries, left: goal.left };
    }
    return { goals, failed };
  } catch {
    // Fall through to the older call.
  }
  const sidebar = (await call("tokenomics", "sidebar_goals", null)) as SidebarGoals;
  for (const goal of sidebar.goals) {
    if (!active.has(goal.threadId)) continue;
    if (goal.failed) failed.push(goal.threadId);
    if (!sidebar.show || goal.outcome !== null || goal.stages === 0) continue;
    const stops: Stop[] = (goal.states ?? Array.from({ length: goal.stages }, (_, i) => (i < goal.reached ? "done" : "todo") as Stop["state"]))
      .map((state, i) => ({ label: `Step ${i + 1}`, state, count: null }));
    goals[goal.threadId] = { text: goal.label, done: goal.reached, total: goal.stages, stops, left: goal.left ?? null };
  }
  return { goals, failed };
}
interface ComposerViews {
  views: { view: { sections: { items: { id: string }[] }[] }; items: Record<string, { state: string }> }[];
}

/** Open items across the views above one thread's composer. */
export function openItems(result: ComposerViews): number {
  let open = 0;
  for (const stored of result.views) {
    for (const section of stored.view.sections) {
      for (const item of section.items) {
        const state = stored.items[item.id]?.state;
        if (state !== "done" && state !== "dismissed") open += 1;
      }
    }
  }
  return open;
}

export async function gatherExtras(call: PluginCall, lastLines: Record<string, string>, threadIds: readonly string[]): Promise<Extras> {
  const active = new Set(threadIds);
  const cards: Record<string, number> = {};

  const [goalResult, waitingResult] = await Promise.allSettled([
    readGoals(call, threadIds, active),
    call("impromptu-ui", "waiting_threads", { days: 14 }) as Promise<{ threadIds: string[] }>,
  ]);
  const goals = goalResult.status === "fulfilled" ? goalResult.value.goals : {};
  const failed = goalResult.status === "fulfilled" ? goalResult.value.failed : [];

  if (waitingResult.status === "fulfilled") {
    const counts = await Promise.allSettled(
      // Only threads on the page: the waiting list also holds archived threads.
      waitingResult.value.threadIds.filter((threadId) => active.has(threadId)).map(async (threadId) => {
        const views = (await call("impromptu-ui", "composer_views", { threadId })) as ComposerViews;
        return [threadId, openItems(views)] as const;
      }),
    );
    for (const count of counts) {
      if (count.status === "fulfilled" && count.value[1] > 0) cards[count.value[0]] = count.value[1];
    }
  }

  return { goals, cards, lastLines, failed };
}

/**
 * Share one in-flight gather between callers, and reuse a result for
 * `ttlMs`, so several pages or quick refetches cost one round of calls.
 */
export function cachedGather(run: (threadIds: readonly string[]) => Promise<Extras>, ttlMs: number, clock: () => number = Date.now) {
  let inFlight: { key: string; promise: Promise<Extras> } | null = null;
  let cached: { key: string; at: number; value: Extras } | null = null;
  return {
    get(threadIds: readonly string[]): Promise<Extras> {
      const key = [...threadIds].sort().join(",");
      if (cached && cached.key === key && clock() - cached.at < ttlMs) return Promise.resolve(cached.value);
      if (inFlight && inFlight.key === key) return inFlight.promise;
      const promise = run(threadIds).then(
        (value) => {
          cached = { key, at: clock(), value };
          inFlight = null;
          return value;
        },
        (error: unknown) => {
          inFlight = null;
          throw error;
        },
      );
      inFlight = { key, promise };
      return promise;
    },
    invalidate() {
      cached = null;
    },
  };
}

/** The line a row shows from a turn's final text: its last non-empty line, cut to `max` characters. */
export function lastLineOf(text: string | null, max = 240): string | null {
  if (!text) return null;
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const line = lines.at(-1);
  if (!line) return null;
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
