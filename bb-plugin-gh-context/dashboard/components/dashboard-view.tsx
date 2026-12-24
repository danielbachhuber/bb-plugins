// The Dashboard page: the repository, period picker, and sync line
// every section shares, then the overview's flow diagram and a section each for
// issues, pull requests, and releases. Display only; app.tsx loads the data.
import type { ReactNode } from "react";

import { Icon } from "@/components/ui/icon";

import type { OlderReleases, PeopleActivityResult, StageKey, StageSummary, SyncStatus } from "@/dashboard/contract";
import { selectionWords, unitOfBuckets, type Selection } from "@/dashboard/period";

import { authorRow, reviewerRow } from "@/dashboard/review/velocity";

import { FlowDiagram } from "./flow-diagram";
import { MilestonesTable } from "@danielbachhuber/bb-plugin-component-library/milestones";
import { ClosedIssuesChart } from "./closed-issues-chart";
import { FlowChart, PullRequestFlowChart } from "./flow-chart";
import { AUTHOR_SERIES, REVIEW_SERIES } from "./person-chart";
import { PeriodPicker } from "./period-picker";
import { PageHeader } from "./page-header";
import { ReleasesSection } from "./releases-section";
import { Bone, BoneRows, LoadingNote } from "./skeleton";
import { StageTable } from "./stage-flow";
import { TeamReviews } from "./team-reviews";
import { VelocitySection } from "./velocity-section";

/**
 * What the first sync is doing, while it is still reaching back two years.
 * Null once it has finished: from then on the header's line is enough.
 */
/** The first sync's notice, until its backfill reaches two years back. */
function backfillNotice(sync: SyncStatus): { title: string; detail: string; running: boolean } | null {
  if (sync.backfillDone) return null;
  const count = `${sync.pullRequests.toLocaleString("en-US")} pull requests and ${sync.issues.toLocaleString("en-US")} issues`;
  return sync.running
    ? {
        title: "Importing two years of history",
        detail: `${count} so far. The charts and counts below fill in as it goes.`,
        running: true,
      }
    : {
        title: "Import paused",
        detail: `Stopped at ${count}. It picks up where it left off on the next sync.`,
        running: false,
      };
}

/**
 * Implement change is timed from a draft to ready for review, so it measures
 * only the pull requests that open as drafts. Left off the page until it has
 * a measure that covers the rest.
 */
const DRAWN = (stage: StageSummary) => stage.key !== "implement";

/**
 * A top-level section: a heading over everything the section holds. The
 * heading opens the full list of what is open in it, when there is one.
 */
function Section({
  id,
  title,
  note,
  opens,
  onOpen,
  children,
}: {
  id: string;
  title: string;
  note: string;
  /** What the heading's tooltip says it opens. */
  opens?: string;
  onOpen?: () => void;
  children: ReactNode;
}) {
  return (
    <section className="mt-8 border-t border-border pt-4" aria-labelledby={id}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={id} className="text-lg font-semibold">
          {onOpen === undefined ? (
            title
          ) : (
            <button
              type="button"
              onClick={onOpen}
              title={opens}
              className="group cursor-pointer hover:underline"
            >
              {title}
              <span aria-hidden className="ml-1 text-muted-foreground group-hover:text-foreground">
                ›
              </span>
            </button>
          )}
        </h2>
        <span className="text-xs text-muted-foreground">{note}</span>
      </div>
      {children}
    </section>
  );
}

/**
 * The page's sections with their headings, and a grey block where each one's
 * numbers and charts go, until the first load arrives. Headings that open a
 * list already work.
 */
function DashboardSkeleton({ periodLabel, onOpenList }: { periodLabel: string; onOpenList: (kind: "issue" | "pull") => void }) {
  return (
    <div aria-busy>
      <LoadingNote what="the dashboard" />
      <section className="mt-5" aria-labelledby="overview">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 id="overview" className="text-lg font-semibold">
            Overview
          </h2>
          <span className="text-xs text-muted-foreground">
            Boxes are what is waiting now; lines are what was opened in the last {periodLabel} and where it went,
            thicker for more.
          </span>
        </div>
        <Bone className="mt-3 aspect-[960/360] w-full" />
      </section>

      <Section
        id="milestones"
        title="Milestones"
        note={`open milestones, most active first; added and closed over ${periodLabel}`}
      >
        <BoneRows count={5} />
      </Section>

      <Section id="issues" title="Issues" note="Identify, and the first step of Execute" opens="Every open issue, oldest first" onOpen={() => onOpenList("issue")}>
        <h3 className="mt-4 text-sm font-medium">How long each step takes</h3>
        <BoneRows count={2} />
        <h3 className="mt-6 text-sm font-medium">Closed issues</h3>
        <Bone className="mt-3 h-40 w-full" />
      </Section>

      <Section
        id="pull-requests"
        title="Pull requests"
        note="the rest of Execute, Verify, and Release"
        opens="Every open pull request, oldest first"
        onOpen={() => onOpenList("pull")}
      >
        <h3 className="mt-4 text-sm font-medium">How long each step takes</h3>
        <BoneRows count={3} />
        <h2 className="mt-6 text-base font-semibold">PR velocity</h2>
        <Bone className="mt-3 h-40 w-full" />
        <h2 className="mt-6 text-base font-semibold">Review velocity</h2>
        <Bone className="mt-3 h-40 w-full" />
      </Section>

      <Section id="releases" title="Releases" note="">
        <div className="mt-4 space-y-2">
          <Bone className="h-4 w-64" />
          <Bone className="h-3 w-full max-w-xl" />
          <Bone className="h-3 w-full max-w-lg" />
        </div>
      </Section>
    </div>
  );
}

export function DashboardView({
  selection,
  onSelect,
  data,
  error,
  onOpenPerson,
  onOpenTeam,
  onOpenStage,
  onOpenList,
  onOpenMilestone,
  onLoadOlderReleases,
  now = Date.now(),
  initialHovered,
  switcher = null,
}: {
  selection: Selection;
  onSelect: (selection: Selection) => void;
  data: PeopleActivityResult | null;
  /** Loading the page failed. */
  error: string | null;
  onOpenPerson: (login: string) => void;
  /** Opens a team's page. */
  onOpenTeam?: (slug: string) => void;
  onOpenStage: (stage: StageKey) => void;
  /** Opens every open issue or pull request. */
  onOpenList: (kind: "issue" | "pull") => void;
  /** Opens one milestone's page. */
  onOpenMilestone: (number: number) => void;
  /** The next batch of releases published before `before`, for See more. */
  onLoadOlderReleases: (before: number, count: number) => Promise<OlderReleases>;
  now?: number;
  /** A bucket to show hovered on the first person's chart, for stories. */
  initialHovered?: number;
  /** The repository switcher, in the title. */
  switcher?: ReactNode;
}) {
  const message = error ?? data?.sync.error ?? null;
  // With no repository chosen there is nothing importing, so no notice.
  const backfill = data === null || data.repository === null ? null : backfillNotice(data.sync);

  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto box-border w-full max-w-5xl px-4 pb-6 pt-3 md:px-5 md:pt-4">
        <PageHeader
          repository={data?.repository ?? null}
          everyone={data?.everyone ?? []}
          everyTeam={data?.everyTeam ?? []}
          onOpenPerson={onOpenPerson}
          onOpenTeam={onOpenTeam}
          period={<PeriodPicker selection={selection} onSelect={onSelect} />}
          loading={data === null && error === null && switcher === null}
          switcher={switcher}
        />

        {backfill === null ? null : (
          <div role="status" className="mt-3 flex items-start gap-2.5 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-sm">
            <Icon
              name={backfill.running ? "LoaderCircle" : "CirclePause"}
              className={`mt-0.5 size-4 shrink-0 text-muted-foreground${backfill.running ? " animate-spin motion-reduce:animate-none" : ""}`}
            />
            <div className="min-w-0">
              <p className="font-medium">{backfill.title}</p>
              <p className="mt-0.5 text-muted-foreground">{backfill.detail}</p>
            </div>
          </div>
        )}

        {data !== null && data.repository === null ? (
          <div className="mt-6 rounded-lg border border-border bg-card p-4 text-sm">
            <p className="font-medium">Choose a repository to chart</p>
            <p className="mt-1 text-muted-foreground">
              Add one from the title above. Only the repository shown syncs, and its first sync imports two years of
              its pull requests and issues.
            </p>
          </div>
        ) : null}

        {message === null ? null : (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {message}
          </p>
        )}

        {data === null && error === null ? (
          <DashboardSkeleton periodLabel={selectionWords(selection)} onOpenList={onOpenList} />
        ) : null}

        {data === null || data.repository === null ? null : (
          <>
            <FlowDiagram
              flow={data.flow}
              stages={data.stages}
              periodLabel={selectionWords(selection)}
              onOpenStage={onOpenStage}
            />

            <Section
              id="milestones"
              title="Milestones"
              note={`open milestones, most active first; added and closed over ${selectionWords(selection)}`}
            >
              <MilestonesTable
                milestones={data.milestones}
                periodLabel={selectionWords(selection)}
                onOpenMilestone={onOpenMilestone}
                now={now}
              />
            </Section>

            <Section id="issues" title="Issues" note="Identify, and the first step of Execute" opens="Every open issue, oldest first" onOpen={() => onOpenList("issue")}>
              <h3 className="mt-4 text-sm font-medium">
                How long each step takes
                <span className="ml-2 font-normal text-muted-foreground">
                  business days, over {selectionWords(selection)}
                </span>
              </h3>
              <StageTable
                stages={data.stages.filter((stage) => stage.source === "issue" && DRAWN(stage))}
                unit={unitOfBuckets(data.buckets)}
                onOpenStage={onOpenStage}
              />
              <h3 className="mt-6 text-sm font-medium">
                Closed issues
                <span className="ml-2 font-normal text-muted-foreground">each {unitOfBuckets(data.buckets)}, by issue type</span>
              </h3>
              <ClosedIssuesChart
                closed={data.closedIssues}
                buckets={data.buckets}
                unit={unitOfBuckets(data.buckets)}
                now={now}
                emptyNote={
                  data.sync.running ? "Nothing closed in this period yet. The sync is still running." : "No issues closed in this period."
                }
              />
            </Section>

            <Section
              id="pull-requests"
              title="Pull requests"
              note="the rest of Execute, Verify, and Release"
              opens="Every open pull request, oldest first"
              onOpen={() => onOpenList("pull")}
            >
              <h3 className="mt-4 text-sm font-medium">
                How long each step takes
                <span className="ml-2 font-normal text-muted-foreground">
                  business days, over {selectionWords(selection)}
                </span>
              </h3>
              <StageTable
                stages={data.stages.filter((stage) => stage.source === "pullRequest" && DRAWN(stage))}
                unit={unitOfBuckets(data.buckets)}
                onOpenStage={onOpenStage}
              />
              <p className="mt-2 text-[11px] text-muted-foreground">
                Half pass a step within its median; a quarter take longer than its p75, a tenth longer than its p90.
                Open a step to see what is in it.
              </p>
              <VelocitySection
                overview={
                  <PullRequestFlowChart
                    title="All pull requests"
                    flows={data.velocity.merge}
                    buckets={data.buckets}
                    unit={unitOfBuckets(data.buckets)}
                  />
                }
                id="pr-velocity"
                heading="PR velocity"
                title="Pull requests per person"
                note="opened by each person, and merged"
                rows={data.authors.map(authorRow)}
                series={AUTHOR_SERIES}
                buckets={data.buckets}
                unit={unitOfBuckets(data.buckets)}
                emptyNote={
                  data.sync.running
                    ? "Nothing in this period yet. The sync is still running."
                    : "No pull requests opened or merged in this period."
                }
                initialHovered={initialHovered}
                onOpenPerson={onOpenPerson}
              />
              <VelocitySection
                overview={
                  <FlowChart
                    title="All review requests"
                    flows={data.velocity.review}
                    buckets={data.buckets}
                    unit={unitOfBuckets(data.buckets)}
                    arrived="requested"
                    finished="reviewed"
                    finishedColor={REVIEW_SERIES.second.color}
                    openLines={(i) => [
                      <>
                        <tspan fontWeight={600}>{data.velocity.review.open[i]}</tspan> still waiting at its end
                      </>,
                    ]}
                  />
                }
                id="review-velocity"
                heading="Review velocity"
                title="Reviews per person"
                note="requested of each person, and given by them"
                rows={data.people.map(reviewerRow)}
                series={REVIEW_SERIES}
                buckets={data.buckets}
                unit={unitOfBuckets(data.buckets)}
                emptyNote={
                  data.sync.running
                    ? "Nothing in this period yet. The sync is still running."
                    : "No review requests or reviews in this period."
                }
                onOpenPerson={onOpenPerson}
              />
              <TeamReviews teams={data.teams} organization={data.organization} onOpenPerson={onOpenPerson} onOpenTeam={onOpenTeam} />
            </Section>

            <ReleasesSection
              releases={data.releases}
              periodLabel={selectionWords(selection)}
              periodStart={data.buckets[0]?.start ?? 0}
              onOpenPerson={onOpenPerson}
              onLoadOlder={onLoadOlderReleases}
            />
          </>
        )}
      </div>
    </div>
  );
}
