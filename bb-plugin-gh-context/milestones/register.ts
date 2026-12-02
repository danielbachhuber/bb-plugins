import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createGhRunner, createSyncUsage, GhUnavailableError } from "@danielb/gh-shared/gh";
import { loadedRepoSlugs, matchProjectForRepo, parseRepositorySlugs, toProjectCandidates } from "@danielb/gh-shared/projects";

import { rpcContract } from "./contract.js";
import { fetchMilestones, RepositoryNotFoundError } from "./github.js";
import { createStore, type RepositoryState } from "./store.js";
import { createPageLinks, releaseWhenArchived } from "../context/page-links.js";
import type { Store } from "../context/store.js";

/** The id the Milestones page's thread links are recorded under, Milestone Sweep's own. */
const MILESTONES_LINK_ID = "milestone-sweep";
import { byDue, detail, periodWords, summarize, weekBuckets } from "./summary.js";

export { rpcContract };

/** Must match the channel milestones/app.tsx listens on. */
export const MILESTONES_REALTIME_CHANNEL = "milestones-updated";
const REALTIME_CHANNEL = MILESTONES_REALTIME_CHANNEL;

/** What the milestones page shares with the rest of gh-context. */
export interface MilestonesShared {
  db: unknown;
  contextStore: Store;
  contextChanged: (threadId: string) => void;
  /** gh-context's own gh path setting. */
  ghPath: () => Promise<string>;
  /** The Dashboard page's repository, whose milestones its charts read from here. */
  dashboardRepository?: () => Promise<string | null>;
}

/**
 * The Milestones page: every open milestone in the repositories checked out
 * here. Its settings carry a `milestones` prefix, since they share
 * gh-context's list.
 */
export function registerMilestones(bb: BbPluginApi, shared: MilestonesShared) {
  const defined = bb.settings.define({
    milestonesSyncIntervalMinutes: {
      type: "select",
      label: "Milestones: sync interval (minutes)",
      // Each sync costs about 14 points of GitHub's 5,000-an-hour budget per
      // hundred issues in open milestones, so the default is slow.
      options: ["15", "30", "60"],
      default: "30",
    },
    milestonesPeriodWeeks: {
      type: "select",
      label: "Milestones: period (weeks)",
      // How far back "added" and "closed" count, and the shaded part of a
      // milestone's history.
      options: ["2", "4", "6", "8", "12"],
      default: "6",
    },
    milestonesExtraRepositories: {
      type: "string",
      label: "Milestones: also list these repositories",
      // Comma or newline separated owner/name, for a repository without a
      // checkout here.
      default: "",
    },
  });

  /** The settings under the names the code below has always used. */
  const settings = {
    async get() {
      const values = await defined.get();
      return {
        syncIntervalMinutes: values.milestonesSyncIntervalMinutes,
        periodWeeks: values.milestonesPeriodWeeks,
        extraRepositories: values.milestonesExtraRepositories,
        ghPath: await shared.ghPath(),
      };
    },
  };

  const store = createStore(shared.db as never);
  const syncUsage = createSyncUsage();
  const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

  // The threads started from an issue's row, in gh-context's thread_links
  // under the retired plugin's id, so the banner shows them too.
  const links = createPageLinks(shared.contextStore, shared.contextChanged, MILESTONES_LINK_ID, "issue");
  releaseWhenArchived(bb, links, () => bb.realtime.publish(REALTIME_CHANNEL, { releasedAt: Date.now() }));

  /**
   * Every repository a bb project here has as a remote, plus the extra ones
   * and the Dashboard's, read again on each sync so a project added since is
   * picked up.
   */
  async function repositories(): Promise<string[]> {
    const { extraRepositories } = await settings.get();
    const slugs = loadedRepoSlugs(await toProjectCandidates(await bb.sdk.projects.list()));
    for (const extra of parseRepositorySlugs(extraRepositories)) slugs.add(extra);
    const dashboard = await shared.dashboardRepository?.();
    if (dashboard && ![...slugs].some((slug) => slug.toLowerCase() === dashboard.toLowerCase())) slugs.add(dashboard);
    return [...slugs].sort();
  }

  /** One sync at a time; a second caller waits on the one running. */
  let running: Promise<{ ok: boolean; error: string | null }> | null = null;

  function syncNow(signal?: AbortSignal): Promise<{ ok: boolean; error: string | null }> {
    running ??= sync(signal).finally(() => {
      running = null;
    });
    return running;
  }

  async function sync(signal?: AbortSignal): Promise<{ ok: boolean; error: string | null }> {
    const { ghPath } = await settings.get();
    try {
      const repos = await repositories();
      const states: RepositoryState[] = [];
      await syncUsage.measure(createGhRunner(ghPath, signal), async (gh) => {
        for (const repo of repos) {
          signal?.throwIfAborted();
          try {
            const milestones = await fetchMilestones(gh, repo);
            store.replaceRepo(repo, milestones);
            // GitHub's spelling, where it has milestones to say it.
            states.push({ repo: milestones[0]?.repo ?? repo, error: null });
          } catch (error) {
            if (error instanceof GhUnavailableError || signal?.aborted) throw error;
            // A remote GitHub cannot find, such as a deleted fork, is not a
            // repository to list.
            if (error instanceof RepositoryNotFoundError) {
              bb.log.info(`skipped ${repo}: ${error.message}`);
              continue;
            }
            // One repository that cannot be read keeps its last milestones.
            const message = messageOf(error);
            bb.log.warn(`could not read milestones for ${repo}: ${message}`);
            states.push({ repo, error: message });
          }
        }
      });
      store.finishSync(states, Date.now(), null);
      bb.realtime.publish(REALTIME_CHANNEL, { syncedAt: Date.now() });
      return { ok: true, error: null };
    } catch (error) {
      if (signal?.aborted) return { ok: false, error: "Sync stopped." };
      const message = error instanceof Error ? error.message : String(error);
      bb.log.warn(`milestone sync failed: ${message}`);
      store.recordFailure(message);
      bb.realtime.publish(REALTIME_CHANNEL, { syncedAt: null });
      return { ok: false, error: message };
    }
  }

  async function period(now: number) {
    const weeks = Number((await settings.get()).periodWeeks) || 6;
    return { buckets: weekBuckets(now, weeks), label: periodWords(weeks) };
  }

  bb.rpc.register(rpcContract, {
    async "milestones.list"() {
      const now = Date.now();
      const { buckets, label } = await period(now);
      const meta = store.readMeta();
      const all = store.readAll();
      return {
        periodLabel: label,
        syncedAt: meta.syncedAt,
        usage: syncUsage.snapshot(),
        lastError: meta.lastError,
        repositories: store.readRepositories().map((repository) => ({
          repo: repository.repo,
          error: repository.error,
          milestones: all
            .filter((milestone) => milestone.repo.toLowerCase() === repository.repo.toLowerCase())
            .map((milestone) => summarize(milestone, buckets))
            .sort(byDue),
        })),
      };
    },

    async "milestones.milestone"({ repo, number }) {
      const now = Date.now();
      const { buckets, label } = await period(now);
      const found = store.readOne(repo, number);
      const lastError = store.readMeta().lastError;
      const periodStart = buckets[0]?.start ?? now;
      if (found === null) {
        return {
          periodLabel: label,
          periodStart,
          repo,
          milestone: null,
          open: [],
          closed: [],
          history: { at: [], total: [], closed: [] },
          lastError,
        };
      }
      const { open, closed, history } = detail(found, now);
      const withThread = <T extends { number: number }>(issue: T) => ({
        ...issue,
        threadId: links.threadFor(found.repo, issue.number),
      });
      return {
        periodLabel: label,
        periodStart,
        repo: found.repo,
        milestone: summarize(found, buckets),
        open: open.map(withThread),
        closed: closed.map(withThread),
        history,
        lastError,
      };
    },

    async "milestones.repository_project"({ repo }) {
      try {
        return { projectId: matchProjectForRepo(repo, await toProjectCandidates(await bb.sdk.projects.list())) };
      } catch (error) {
        bb.log.warn(`could not match a project to ${repo}: ${messageOf(error)}`);
        return { projectId: null };
      }
    },

    async "milestones.start_thread"({ repo, number, title, request }) {
      const thread = await bb.sdk.threads.spawn({
        // The composer validated this; `threads.spawn` validates it again.
        ...(request as unknown as Parameters<typeof bb.sdk.threads.spawn>[0]),
        title,
      });
      links.link(repo, number, thread.id, "spawned");
      bb.log.info(`started ${thread.id} for issue #${number} in ${repo}`);
      bb.realtime.publish(REALTIME_CHANNEL, { threadId: thread.id });
      return { threadId: thread.id };
    },

    "milestones.refresh"() {
      return syncNow();
    },
  });

  bb.background.service("milestones-sync", {
    async start(signal) {
      while (!signal.aborted) {
        await syncNow(signal);
        if (signal.aborted) return;
        const delay = Number((await settings.get()).syncIntervalMinutes) * 60_000;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delay);
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
      }
    },
  });
}
