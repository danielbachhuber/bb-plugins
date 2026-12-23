// The Dashboard page's server: mirrors a repository's pull requests and reviews
// from GitHub, and serves the page and `bb gh-context dashboard` from that mirror.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createGhRunner, createSyncUsage, GhUnavailableError, REPO_SLUG_PATTERN } from "@danielb/gh-shared/gh";
import { matchProjectForRepo, toProjectCandidates } from "@danielb/gh-shared/projects";

import { rpcContract, DASHBOARD_CHANNEL, type Repositories, type SyncStatus } from "./contract.js";
import { ghGraphql } from "./mirror/gh.js";
import { authorActivity } from "./review/authors.js";
import { peopleActivity, teamReviewActivity } from "./review/people.js";
import { everyone, everyTeam } from "./review/everyone.js";
import { flowOf, emptyFlow } from "./review/flow.js";
import { olderReleases, releaseSummaries } from "./review/releases.js";
import { closedIssues } from "./review/closed-issues.js";
import { stageDetail, stageSummaries } from "./review/stages.js";
import { awaitingTeam, awaitingTeamReview, openRequests, teamActivity } from "./review/teams.js";
import { mergeFlows, reviewFlows } from "./review/flows.js";
import { activityDays } from "./review/activity-days.js";
import { assignedIssues, closedAssignedIssues } from "./review/assigned-issues.js";
import { authoredPullRequests, awaitingReview } from "./review/person.js";
import { openFacets, openItems, queryOpen } from "./review/open-items.js";
import { authoredFacets, peopleFacets, queryAuthored, queryWaiting } from "./review/list-query.js";
import { subthreadRequest } from "./components/thread-seed.js";
import { AUTHORED_PAGE_SIZE, PAGE_SIZE, pageOf } from "./paging.js";
import { bucketsFor } from "./period.js";
import { createStore, type ThreadKind } from "./mirror/store.js";
import type { Milestone } from "./mirror/github.js";
import { createStore as createMilestoneStore } from "../milestones/store.js";
import type { StoredMilestone } from "../milestones/github.js";
import { createPageLinks, releaseWhenArchived } from "../context/page-links.js";
import type { Store } from "../context/store.js";

/** The id the Dashboard's thread links are recorded under, Contributor Dashboard's own. */
const DASHBOARD_LINK_ID = "contributor-dashboard";
import { isWho, loginsOf, type Who } from "./review/who.js";
import type { Subject } from "./contract.js";
import type { PullRequestWithActivity } from "./mirror/github.js";
import { runSync } from "./mirror/sync.js";
import { milestoneDetail, milestoneSummaries } from "./review/milestones.js";
import { dashboardCli } from "./cli/activity.js";

export { rpcContract };

/** Opening the page syncs when the mirror is older than this. */
const STALE_AFTER_MS = 30 * 60_000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What the dashboard shares with the rest of gh-context. */
export interface DashboardShared {
  db: unknown;
  contextStore: Store;
  contextChanged: (threadId: string) => void;
  /** gh-context's own gh path setting. */
  ghPath: () => Promise<string>;
}

/**
 * The Dashboard page: how people contribute to one repository, from a local
 * mirror. Its settings carry a `dashboard` prefix, since they share
 * gh-context's list. Returns the `bb gh-context dashboard` subcommand, which
 * gh-context registers alongside any others.
 */
export async function registerDashboard(bb: BbPluginApi, shared: DashboardShared) {
  const settings = bb.settings.define({
    dashboardRepository: {
      type: "string",
      label: "Dashboard: repository",
      description: "The repository the Dashboard opens on until another is picked from its title, as owner/name.",
      default: "",
    },
    dashboardKeepYears: {
      type: "select",
      label: "Dashboard: keep history (years)",
      description:
        "Closed pull requests and issues GitHub last updated longer ago than this are deleted after each sync, with their reviews and events. 0 keeps everything.",
      options: ["0", "1", "2", "3", "5"],
      default: "2",
    },
    dashboardForgetDays: {
      type: "select",
      label: "Dashboard: forget a repository after (days)",
      description:
        "A repository switched away from is deleted from the mirror once it has not synced for this long. Its next visit backfills again. 0 keeps every repository.",
      options: ["0", "30", "90", "180"],
      default: "90",
    },
  });
  const { dashboardRepository: rawRepository, dashboardKeepYears, dashboardForgetDays } = await settings.get();
  const forgetMs = Number(dashboardForgetDays) * 24 * 3_600_000;
  // A year here is 366 days, so 2 matches the first sync's backfill exactly.
  const keepMs = Number(dashboardKeepYears) * 366 * 24 * 3_600_000;
  const ghPath = await shared.ghPath();
  const setting = rawRepository.trim();
  const settingValid = REPO_SLUG_PATTERN.test(setting);
  if (setting !== "" && !settingValid) bb.log.warn(`repository setting "${setting}" is not owner/name`);

  const store = createStore(shared.db as never);
  // The repository on screen: the one last picked from the title, or the
  // setting's. Every read and sync below is for this one only, so a
  // repository switched away from makes no more GitHub calls.
  let repository = store.selectedRepository() ?? (settingValid ? setting : "");
  let configured = REPO_SLUG_PATTERN.test(repository);
  const milestoneStore = createMilestoneStore(shared.db as never);
  /**
   * The repository's open milestones, from the Milestones page's rows, which
   * that page's sync keeps for this repository too.
   */
  const readMilestones = (): Milestone[] => milestoneStore.readRepository(repository).map(toDashboardMilestone);
  const gh = createGhRunner(ghPath);
  // The past hour of syncs and what each cost, for the header's summary.
  // Every GitHub call the plugin makes is inside a sync.
  const syncUsage = createSyncUsage();

  const aborter = new AbortController();
  bb.onDispose(() => aborter.abort());

  // The threads started from a row, in gh-context's thread_links under the
  // retired plugin's id, so the banner shows them too.
  const links = {
    issue: createPageLinks(shared.contextStore, shared.contextChanged, DASHBOARD_LINK_ID, "issue"),
    pull: createPageLinks(shared.contextStore, shared.contextChanged, DASHBOARD_LINK_ID, "pull"),
  };
  // Releasing is by thread, across both kinds, so one watcher covers both.
  releaseWhenArchived(bb, links.pull, () => bb.realtime.publish(DASHBOARD_CHANNEL, { releasedAt: Date.now() }));

  let running: { repository: string; done: Promise<void>; abort: AbortController } | null = null;
  let lastError: string | null = null;

  function status(): SyncStatus {
    const state = store.syncState(repository);
    return {
      syncedAt: state.syncedAt,
      running: running !== null && running.repository === repository,
      backfillDone: state.backfillDone && state.issues.backfillDone,
      pullRequests: configured ? store.pullRequestCount(repository) : 0,
      issues: configured ? store.issueCount(repository) : 0,
      error: lastError,
      usage: syncUsage.snapshot(),
    };
  }

  /**
   * Starts a sync of the repository on screen unless one is running; callers
   * share the one in flight. A sync of a repository switched away from is
   * stopped by the switch, and its backfill resumes from its saved cursor
   * when it is shown again.
   */
  function startSync(): void {
    if (!configured || running !== null) return;
    const started = Date.now();
    const syncing = repository;
    const abort = new AbortController();
    const signal = AbortSignal.any([aborter.signal, abort.signal]);
    const done = syncUsage
      .measure(gh, (counted) =>
        runSync({
          store,
          query: ghGraphql(counted),
          repository: syncing,
          signal,
          onPage: () => bb.realtime.publish(DASHBOARD_CHANNEL, null),
        }),
      )
      .then((result) => {
        lastError = null;
        try {
          const trimmed = store.trimHistory(keepMs);
          if (trimmed.pullRequests + trimmed.issues > 0) {
            bb.log.info(`trimmed ${trimmed.pullRequests} pull requests and ${trimmed.issues} issues older than ${dashboardKeepYears} years`);
          }
          forgetUnvisited(Date.now());
          const freed = store.reclaim();
          if (freed > 0) bb.log.info(`reclaimed ${Math.round(freed / 1_048_576)} MB`);
        } catch (error) {
          bb.log.warn(`could not trim the Dashboard's history: ${messageOf(error)}`);
        }
        bb.log.info(
          `synced ${syncing}: ${result.pullRequests} pull requests, ${result.issues} issues and ` +
            `${result.releases} releases in ` +
            `${result.calls} calls, ${Date.now() - started} ms`,
        );
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        lastError = error instanceof GhUnavailableError ? error.message : `Sync failed: ${messageOf(error)}`;
        bb.log.warn(`sync of ${syncing} failed: ${error instanceof GhUnavailableError ? error.detail : messageOf(error)}`);
      })
      .finally(() => {
        if (running?.done === done) running = null;
        if (aborter.signal.aborted) return;
        bb.realtime.publish(DASHBOARD_CHANNEL, null);
        // Switched while this one ran: the new repository's turn.
        if (syncing !== repository) syncIfStale();
      });
    running = { repository: syncing, done, abort };
  }

  /** Syncs the repository on screen when its mirror is over 30 minutes old. */
  function syncIfStale(): void {
    if (!configured) return;
    const { syncedAt } = store.syncState(repository);
    if (syncedAt === null || Date.now() - syncedAt > STALE_AFTER_MS) startSync();
  }

  /**
   * Deletes the mirror of each repository not on screen whose last sync is
   * older than the forget setting. Syncs happen only while a repository is on
   * screen, so its last sync is when it was last looked at. No GitHub calls.
   */
  function forgetUnvisited(now: number): void {
    if (forgetMs <= 0) return;
    for (const mirrored of store.mirroredRepositories()) {
      if (mirrored.repository.toLowerCase() === repository.toLowerCase()) continue;
      // A backfill that never finished has no syncedAt; it goes on the same terms.
      if (mirrored.syncedAt !== null && now - mirrored.syncedAt <= forgetMs) continue;
      const forgotten = store.forgetRepository(mirrored.repository);
      bb.log.info(`forgot ${mirrored.repository}: ${forgotten.pullRequests} pull requests and ${forgotten.issues} issues`);
    }
  }

  /**
   * The switcher's list: the setting's repository and each one added from the
   * title, which is each one mirrored. Nothing is listed, or imported, until
   * someone adds it. No GitHub or project calls.
   */
  function repositories(): Repositories {
    const choices = new Map<string, { repository: string; syncedAt: number | null }>();
    for (const mirrored of store.mirroredRepositories()) choices.set(mirrored.repository.toLowerCase(), mirrored);
    for (const slug of [settingValid ? setting : "", configured ? repository : ""]) {
      if (slug !== "" && !choices.has(slug.toLowerCase())) choices.set(slug.toLowerCase(), { repository: slug, syncedAt: null });
    }
    return {
      selected: configured ? repository : null,
      repositories: [...choices.values()].sort((a, b) => a.repository.localeCompare(b.repository)),
    };
  }

  /** Adds the thread each row started, which is null for most of them. */
  function withThreads<T extends { number: number }>(rows: readonly T[], kind: ThreadKind): Array<T & { threadId: string | null }> {
    const threads = links[kind].threadMap(rows.map((row) => ({ repo: repository, number: row.number })));
    return rows.map((row) => ({ ...row, threadId: threads.get(`${repository}#${row.number}`)?.[0] ?? null }));
  }

  /** Adds who each Code review row is still waiting on: its teams, and anyone named who has not reviewed. */
  function withRequests<T extends { number: number }>(spans: readonly T[], prs: readonly PullRequestWithActivity[]) {
    const byNumber = new Map(prs.map((pr) => [pr.number, pr]));
    return spans.map((span) => {
      const pr = byNumber.get(span.number);
      if (pr === undefined) return span;
      const { teams, people } = openRequests(pr);
      return { ...span, teams: [...teams.keys()].sort(), named: [...people.keys()].sort() };
    });
  }

  /** Who the finder in the header offers: people, and the teams the sync has read. */
  function finder(prs: readonly PullRequestWithActivity[]) {
    const people = everyone(prs);
    return { everyone: people, everyTeam: everyTeam(store.readTeams(repository), people) };
  }

  /** The login, or the team's members. A team the sync has not read has none. */
  function whoOf(subject: Subject): Who {
    return "login" in subject ? subject.login : new Set(store.readTeams(repository).get(subject.team) ?? []);
  }

  const cli = dashboardCli({
      repository: () => (configured ? repository : null),
      pullRequests: () => store.readActivity(repository, 0),
      issues: () => store.readIssues(repository, 0),
      teams: () => store.readTeams(repository),
      sync: () => {
        const state = store.syncState(repository);
        return { syncedAt: state.syncedAt, backfillDone: state.backfillDone && state.issues.backfillDone };
      },
      staleAfterMs: STALE_AFTER_MS,
      now: Date.now,
    });

  const NO_FLOWS = { started: [], finished: [], flows: [], fromEarlier: [], open: [], asked: null, median: 0, p90: 0 };

  bb.rpc.register(rpcContract, {
    "dashboard.people_activity": ({ range }) => {
      if (!configured) {
        return { repository: null, buckets: [], stages: [], flow: emptyFlow(), releases: { published: 0, patches: 0, minors: [], older: 0 },
          velocity: { merge: NO_FLOWS, review: NO_FLOWS }, closedIssues: { types: [], notPlanned: [], duplicate: [] }, milestones: [],
          authors: [], people: [], teams: [], organization: null, everyone: [], everyTeam: [], sync: status() };
      }
      syncIfStale();
      const now = Date.now();
      const buckets = bucketsFor(range);
      // A stage's queue is what is in it now, whatever the period, so the
      // stages read every stored pull request rather than only the period's.
      const prs = store.readActivity(repository, 0);
      const issues = store.readIssues(repository, 0);
      return {
        repository,
        buckets,
        stages: stageSummaries({ pullRequests: prs, issues }, buckets, now),
        flow: flowOf({ pullRequests: prs, issues }, buckets[0].start, buckets.at(-1)!.end),
        velocity: { merge: mergeFlows(prs, buckets, now), review: reviewFlows(prs, buckets, now) },
        closedIssues: closedIssues(issues, buckets),
        milestones: milestoneSummaries(readMilestones(), issues, buckets),
        releases: releaseSummaries(store.readReleases(repository), prs, repository, buckets[0].start, buckets.at(-1)!.end),
        // A pull request opened before the period can still merge inside it,
        // so authoring reads them all rather than only the recently updated.
        authors: authorActivity(prs, buckets),
        people: peopleActivity(prs.filter((pr) => Date.parse(pr.updatedAt) >= buckets[0].start), buckets),
        teams: teamActivity(prs, buckets, store.readTeams(repository)),
        organization: repository.split("/")[0],
        ...finder(prs),
        sync: status(),
      };
    },
    "dashboard.person_activity": ({ subject, range, authoredPage, authoredQuery }) => {
      const noPaging = { page: 0, pages: 1, from: 0, to: 0, total: 0 };
      if (!configured) {
        return {
          repository: null,
          subject,
          members: [],
          teams: [],
          buckets: [],
          authorFlows: NO_FLOWS,
          activity: null,
          awaiting: [],
          teamAwaiting: [],
          organization: null,
          assignedIssues: [],
          issuesClosed: 0,
          activityDays: [],
          authored: [],
          authoredTotal: 0,
          authoredFacets: authoredFacets([]),
          authoredPaging: noPaging,
          everyone: [],
          everyTeam: [],
          sync: status(),
        };
      }
      syncIfStale();
      const now = Date.now();
      const buckets = bucketsFor(range);
      const teamMembers = store.readTeams(repository);
      // A team's page is its members' pages added together.
      const who = whoOf(subject);
      const prs = store.readActivity(repository, buckets[0].start);
      const all = authoredPullRequests(prs, who, buckets[0].start, now);
      const authored = queryAuthored(all, authoredQuery);
      // Every stored pull request, as PR velocity reads them, so one opened
      // before the period still counts where it merged or stayed open.
      const everything = store.readActivity(repository, 0);
      const paging = pageOf(authored.length, authoredPage, AUTHORED_PAGE_SIZE);
      // Issues held now, whatever the period, so this reads every stored one.
      const issues = store.readIssues(repository, 0);
      const reviewing = peopleActivity(prs, buckets);
      return {
        repository,
        subject,
        members: typeof who === "string" ? [] : loginsOf(who),
        teams:
          "login" in subject
            ? [...teamMembers].filter(([, logins]) => logins.includes(subject.login)).map(([slug]) => slug).sort()
            : [],
        buckets,
        authorFlows: mergeFlows(everything.filter((pr) => isWho(who, pr.author?.login)), buckets, now),
        activity:
          "login" in subject
            ? reviewing.find((person) => person.login === subject.login) ?? null
            : teamReviewActivity(reviewing, who as ReadonlySet<string>, subject.team),
        // Open pull requests are waiting now, whatever the period, so this
        // reads every stored one rather than only the period's.
        awaiting: withThreads(awaitingReview(everything, who, now), "pull"),
        teamAwaiting: withThreads(
          "login" in subject
            ? awaitingTeamReview(everything, subject.login, teamMembers, now)
            : awaitingTeam(everything, subject.team, now),
          "pull",
        ),
        organization: repository.split("/")[0],
        assignedIssues: withThreads(assignedIssues(issues, who), "issue"),
        issuesClosed: closedAssignedIssues(issues, who, buckets[0].start, buckets.at(-1)!.end),
        activityDays: activityDays(everything, issues, who, buckets[0].start, buckets.at(-1)!.end),
        authored: withThreads(authored.slice(paging.offset, paging.to), "pull"),
        authoredTotal: all.length,
        authoredFacets: authoredFacets(all),
        authoredPaging: { page: paging.page, pages: paging.pages, from: paging.from, to: paging.to, total: authored.length },
        ...finder(everything),
        sync: status(),
      };
    },
    "dashboard.milestone_detail": ({ number, range }) => {
      const empty = { open: [], closed: [], history: { at: [], total: [], closed: [] } };
      if (!configured) return { repository: null, buckets: [], milestone: null, ...empty, everyone: [], everyTeam: [], sync: status() };
      syncIfStale();
      const buckets = bucketsFor(range);
      const prs = store.readActivity(repository, 0);
      const issues = store.readIssues(repository, 0);
      const found = readMilestones().find((milestone) => milestone.number === number) ?? null;
      if (found === null) return { repository, buckets, milestone: null, ...empty, ...finder(prs), sync: status() };
      const detail = milestoneDetail(found, issues, prs, Date.now());
      return {
        repository,
        buckets,
        milestone: milestoneSummaries([found], issues, buckets)[0],
        open: withThreads(detail.open, "issue"),
        closed: withThreads(detail.closed, "issue"),
        history: detail.history,
        ...finder(prs),
        sync: status(),
      };
    },
    "dashboard.older_releases": ({ before, count }) => {
      if (!configured) return { minors: [], more: false };
      return olderReleases(store.readReleases(repository), store.readActivity(repository, 0), repository, before, count);
    },
    "dashboard.authored_matching": ({ subject, range, query }) => {
      if (!configured) return { rows: [] };
      const since = bucketsFor(range)[0].start;
      const all = authoredPullRequests(store.readActivity(repository, since), whoOf(subject), since, Date.now());
      return { rows: withThreads(queryAuthored(all, query), "pull") };
    },
    "dashboard.stage_waiting_matching": ({ stage, query }) => {
      if (!configured) return { rows: [] };
      // The queue is what is in the stage now, so no period applies.
      const now = Date.now();
      const detail = stageDetail(
        stage,
        { pullRequests: store.readActivity(repository, 0), issues: store.readIssues(repository, 0) },
        bucketsFor({ from: now - 86_400_000, to: now }),
        now,
      );
      const kind: ThreadKind = stage === "triage" || stage === "ownership" ? "issue" : "pull";
      return { rows: withThreads(queryWaiting(detail.waitingNow, query), kind) };
    },
    "dashboard.stage_detail": ({ stage, range, waitingPage, waitingQuery }) => {
      const now = Date.now();
      const buckets = configured ? bucketsFor(range) : [];
      const prs = configured ? store.readActivity(repository, 0) : [];
      const detail = stageDetail(
        stage,
        { pullRequests: prs, issues: configured ? store.readIssues(repository, 0) : [] },
        buckets,
        now,
      );
      const waitingNow = stage === "review" ? withRequests(detail.waitingNow, prs) : detail.waitingNow;
      const waiting = queryWaiting(waitingNow, waitingQuery);
      const paging = pageOf(waiting.length, waitingPage);
      const kind: ThreadKind = stage === "triage" || stage === "ownership" ? "issue" : "pull";
      syncIfStale();
      return {
        repository: configured ? repository : null,
        buckets,
        stage: {
          ...detail,
          waitingNow: withThreads(waiting.slice(paging.offset, paging.offset + PAGE_SIZE), kind),
        },
        waitingFacets: peopleFacets(
          waitingQuery.askedOf === null ? waitingNow : waitingNow.filter((span) => span.askedOf === waitingQuery.askedOf),
          waitingQuery,
        ),
        organization: configured ? repository.split("/")[0] : null,
        waitingPaging: {
          page: paging.page,
          pages: paging.pages,
          from: paging.from,
          to: paging.to,
          total: waiting.length,
        },
        ...finder(prs),
        sync: status(),
      };
    },
    /**
     * The composer built the request; this forwards it unchanged and adds the
     * title, then remembers the thread so the row can offer to open it.
     */
    "dashboard.start_thread": async ({ kind, number, title, request }) => {
      // The row came from the repository on screen when it was clicked.
      const repo = repository;
      const thread = await bb.sdk.threads.spawn({
        // The composer validated this; `threads.spawn` validates it again.
        ...(request as unknown as Parameters<typeof bb.sdk.threads.spawn>[0]),
        title,
      });
      links[kind].link(repo, number, thread.id, "spawned");
      bb.log.info(`started ${thread.id} for ${kind} #${number} in ${repo}`);
      bb.realtime.publish(DASHBOARD_CHANNEL, { startedAt: Date.now() });
      return { threadId: thread.id };
    },
    /**
     * Starts the main thread as start_thread would, then each subthread with
     * the same request: the provider, model, permission mode, and environment
     * the user chose in the composer, not bb's defaults. Only the prompt,
     * title, and parent differ. One at a time, so bb's concurrency limit
     * queues them in list order; a row that fails is reported, not retried.
     */
    "dashboard.start_batch": async ({ kind, title, rows, request }) => {
      const repo = repository;
      const composed = request as unknown as Parameters<typeof bb.sdk.threads.spawn>[0];
      const main = await bb.sdk.threads.spawn({ ...composed, title });
      bb.log.info(`started ${main.id} for a batch of ${rows.length} ${kind}s in ${repo}`);
      const subthreads: Array<{ number: number; threadId: string }> = [];
      const failed: Array<{ number: number; error: string }> = [];
      for (const row of rows) {
        try {
          const thread = await bb.sdk.threads.spawn(
            subthreadRequest(request, kind, row, rows.length, main.id) as unknown as Parameters<typeof bb.sdk.threads.spawn>[0],
          );
          links[kind].link(repo, row.number, thread.id, "spawned");
          subthreads.push({ number: row.number, threadId: thread.id });
        } catch (error) {
          bb.log.warn(`could not start a subthread for ${kind} #${row.number}: ${messageOf(error)}`);
          failed.push({ number: row.number, error: messageOf(error) });
        }
      }
      bb.realtime.publish(DASHBOARD_CHANNEL, { startedAt: Date.now() });
      return { threadId: main.id, subthreads, failed };
    },
    "dashboard.open_items": ({ kind, page, query }) => {
      if (!configured) {
        return {
          repository: null, kind, rows: [], totalOpen: 0, facets: openFacets([], query, Date.now()),
          paging: { page: 0, pages: 1, from: 0, to: 0, total: 0 }, everyone: [], everyTeam: [], sync: status(),
        };
      }
      syncIfStale();
      // The finder in the header reads every pull request, whichever kind is listed.
      const prs = store.readActivity(repository, 0);
      const now = Date.now();
      const open = openItems(kind === "issue" ? store.readIssues(repository, 0) : prs);
      const rows = queryOpen(open, query, now);
      const paging = pageOf(rows.length, page);
      return {
        repository,
        kind,
        rows: withThreads(rows.slice(paging.offset, paging.to), kind),
        totalOpen: open.length,
        facets: openFacets(open, query, now),
        paging: { page: paging.page, pages: paging.pages, from: paging.from, to: paging.to, total: rows.length },
        ...finder(prs),
        sync: status(),
      };
    },
    "dashboard.open_items_matching": ({ kind, query }) => {
      if (!configured) return { rows: [] };
      const open = openItems(kind === "issue" ? store.readIssues(repository, 0) : store.readActivity(repository, 0));
      return { rows: withThreads(queryOpen(open, query, Date.now()), kind) };
    },
    /**
     * Read on each open rather than cached, so a project added or removed
     * since the plugin started is seen. One project list per page open.
     */
    "dashboard.repository_project": async () => {
      if (!configured) return { projectId: null };
      const repo = repository;
      try {
        return { projectId: matchProjectForRepo(repo, await toProjectCandidates(await bb.sdk.projects.list())) };
      } catch (error) {
        bb.log.warn(`could not match a project to ${repo}: ${messageOf(error)}`);
        return { projectId: null };
      }
    },
    /** Just the sync line, for the panel header, which mounts on its own. */
    "dashboard.sync_status": () => status(),
    "dashboard.sync_now": () => {
      startSync();
      return status();
    },
    "dashboard.repositories": () => repositories(),
    "dashboard.select_repository": async ({ repository: picked }) => {
      if (picked.toLowerCase() !== repository.toLowerCase() || !configured) {
        // Only the repository on screen syncs, so one switched away from stops.
        if (running !== null && running.repository.toLowerCase() !== picked.toLowerCase()) running.abort.abort();
        // A repository already mirrored keeps its spelling, so its rows are found.
        const known = store.mirroredRepositories().find((m) => m.repository.toLowerCase() === picked.toLowerCase());
        repository = known?.repository ?? picked;
        configured = true;
        lastError = null;
        store.selectRepository(repository);
        bb.log.info(`switched the Dashboard to ${repository}`);
        bb.realtime.publish(DASHBOARD_CHANNEL, null);
      }
      syncIfStale();
      return repositories();
    },
    "dashboard.remove_repository": ({ repository: removed }) => {
      // The one on screen stays; switch away first.
      if (removed.toLowerCase() === repository.toLowerCase()) return repositories();
      const known = store.mirroredRepositories().find((m) => m.repository.toLowerCase() === removed.toLowerCase());
      if (known !== undefined) {
        const forgotten = store.forgetRepository(known.repository);
        bb.log.info(`removed ${known.repository}: ${forgotten.pullRequests} pull requests and ${forgotten.issues} issues`);
        bb.realtime.publish(DASHBOARD_CHANNEL, null);
      }
      return repositories();
    },
  });

  // The Milestones page syncs this repository's milestones for the charts.
  return { cli, repository: () => (configured ? repository : null) };
}

/** The Milestones page's stored milestone, in the shape the Dashboard's charts read. */
export function toDashboardMilestone(milestone: StoredMilestone): Milestone {
  return {
    number: milestone.number,
    title: milestone.title,
    url: milestone.url,
    dueOn: milestone.due === null ? null : new Date(milestone.due).toISOString(),
    createdAt: new Date(milestone.createdAt).toISOString(),
    openIssues: { totalCount: milestone.open },
    closedIssues: { totalCount: milestone.closed },
  };
}
