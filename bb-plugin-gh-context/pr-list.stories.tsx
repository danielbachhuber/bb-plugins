import type { ReactNode } from "react";
import { StoryCard, StoryRow } from "@bb-ladle/story-card";
import type { HarvestTimerClient } from "bb-plugin-harvest/picker";
import { Icon } from "./components/ui/icon";
import { SyncStatus } from "@danielbachhuber/bb-plugin-component-library/sync-status";
import type { ThreadStatus } from "@danielbachhuber/bb-plugin-component-library/thread-status";
import { TooltipProvider } from "./components/ui/tooltip";
import {
  PrListView,
  type HarvestPanelState,
  type HarvestState,
  type Listing,
  type Row,
} from "./pull-requests/list-view";
import { relativeTime } from "./pull-requests/format";
import { ConflictsPicker } from "./pull-requests/conflicts-dialog";
import { conflictRows } from "./pull-requests/conflicts";
import { FeedbackDrawer, FeedbackList, type FeedbackEntry } from "sweep-ui/feedback";
import { PlainLink } from "sweep-ui/row";
import { Markdown } from "@get-bb/plugin-sdk/app";

export default {
  title: "gh-context/PR list",
};

/** The real clock, so the synced-ago label in the title bar agrees with the ages. */
const now = Date.now();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const noop = () => {};

const GREEN = { pass: 8, fail: 0, skip: 1, pending: 0, cancelled: 0, total: 9 };

/** A drawn picture for each account, so the stories need no network. */
function avatar(letter: string, color: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect width="20" height="20" fill="${color}"/><text x="10" y="14" font-family="sans-serif" font-size="11" font-weight="600" fill="white" text-anchor="middle">${letter}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
const AVATARS: Record<string, string> = {
  hubber: avatar("H", "#d0703c"),
  octocat: avatar("O", "#7c5cc4"),
  acme: avatar("A", "#4a6b8a"),
};
const avatarFor = (owner: string) => AVATARS[owner] ?? avatar(owner[0]!.toUpperCase(), "#6e7781");

function checks(overrides: Partial<Row["checks"]>): Row["checks"] {
  const merged = { pass: 0, fail: 0, skip: 0, pending: 0, cancelled: 0, ...overrides };
  return {
    ...merged,
    total: merged.pass + merged.fail + merged.skip + merged.pending + merged.cancelled,
  };
}

// Each fixture matches what sweep/classify.ts would produce for some real pull
// request shape: the flags, the group, and the review fields agree with each
// other, so every row lands in the run the live panel would put it in.
function row(overrides: Partial<Row> & Pick<Row, "number" | "title">): Row {
  const repo = overrides.repo ?? "acme/widgets";
  const flags = overrides.flags ?? [];
  return {
    repo,
    url: `https://github.com/${repo}/pull/${overrides.number}`,
    isDraft: false,
    flags,
    group: flags.includes("merge-ready")
      ? "ready-to-merge"
      : flags.length > 0
        ? "needs-action"
        : "clean",
    checks: GREEN,
    approvedBy: [],
    commentedBy: [],
    waitingOn: [],
    awaitingReReview: false,
    lastCommentBy: null,
    unresolvedThreads: 0,
    outdatedThreads: 0,
    notedBy: [],
    canSpawn: true,
    threadId: overrides.threadIds?.[0] ?? null,
    threadIds: [],
    updatedAt: now - 5 * HOUR,
    commentsCount: 0,
    note: null,
    newComments: 0,
    additions: 40 + ((overrides.number * 37) % 200),
    deletions: (overrides.number * 13) % 60,
    baseRefName: "main",
    // What the sweep reads now, so every failing row offers Dismiss as it would live.
    headSha: "0a1b2c3d",
    failingChecks: flags.includes("ci-failing") ? ["build"] : [],
    ...overrides,
  };
}


/** #512 and #495, stacked on GitHub. */
function themeStack(position: number) {
  return {
    number: 520,
    position,
    size: 2,
    entries: [
      { number: 512, title: "Cache widget thumbnails between page loads", url: "https://github.com/acme/widgets/pull/512", state: "open" as const },
      { number: 495, title: "Move widget colours into the theme file", url: "https://github.com/acme/widgets/pull/495", state: "open" as const },
    ],
  };
}

const readyToMerge = row({
  number: 512,
  title: "Cache widget thumbnails between page loads",
  flags: ["merge-ready"],
  approvedBy: ["hubber"],
  // The bottom of a stack, with #495 built on it.
  stack: themeStack(1),
});

const conflictAndFeedback = row({
  number: 487,
  title: "Let widgets export to CSV",
  flags: ["conflict", "feedback"],
  checks: checks({ pass: 6, skip: 1 }),
  commentedBy: ["hubber"],
  changesRequestedBy: ["hubber"],
  lastCommentBy: "hubber",
  updatedAt: now - 2 * HOUR,
  commentsCount: 4,
  newComments: 2,
});

const failingCi = row({
  number: 503,
  title: "Retry gadget sync after a network drop",
  flags: ["ci-failing"],
  checks: checks({ fail: 2, pass: 7 }),
  waitingOn: ["hubber"],
});

const inProgress = row({
  number: 495,
  title: "Move widget colours into the theme file",
  flags: ["ci-failing"],
  checks: checks({ fail: 1, pass: 8 }),
  waitingOn: ["hubber"],
  threadIds: ["thr_fixture1"],
  note: "Rerun the theme snapshot job after the rebase",
  stack: themeStack(2),
});

const awaitingReview = row({
  number: 501,
  title: "Show a gadget's owner on its detail page",
  waitingOn: ["hubber", "acme/api-reviewers"],
  updatedAt: now - DAY,
});

const draft = row({
  number: 522,
  title: "Try a denser layout for the gadget grid",
  isDraft: true,
  checks: checks({ pass: 2 }),
  updatedAt: now - 2 * DAY,
});

/** A few pull requests in the runs they usually sit in. */
const baseline: Listing = {
  rows: [readyToMerge, conflictAndFeedback, failingCi, inProgress, draft, awaitingReview],
  staleAfterDays: 3,
  sweptAt: now - 3 * 60_000,
  failedRepos: [],
  skippedRepos: [],
  truncated: false,
  lastError: null,
};

const HARVEST_IDLE: HarvestState = { available: true, running: null };

/** One or more rows in each of today's seven sections, and so in every run. */
const everySection: Listing = {
  ...baseline,
  rows: [
    readyToMerge,
    row({
      number: 509,
      title: "Rename the widget settings page",
      flags: ["merge-ready"],
      approvedBy: ["hubber"],
      unresolvedThreads: 3,
      outdatedThreads: 1,
    }),
    row({
      number: 498,
      title: "Add keyboard shortcuts to the gadget editor",
      flags: ["merge-ready"],
      approvedBy: ["hubber"],
      waitingOn: ["acme/design"],
    }),
    conflictAndFeedback,
    failingCi,
    row({
      number: 506,
      title: "Drop the old gadget importer",
      flags: ["ci-pending"],
      checks: checks({ pass: 4, pending: 3 }),
      approvedBy: ["hubber"],
      unresolvedThreads: 2,
    }),
    inProgress,
    row({
      number: 481,
      title: "Split the widget list into pages of fifty",
      waitingOn: ["hubber"],
      threadIds: ["thr_fixture4", "thr_fixture3", "thr_fixture2"],
    }),
    row({
      number: 515,
      title: "Upgrade the chart library used by the widget dashboard",
      flags: ["ci-pending"],
      checks: checks({ pass: 2, pending: 4 }),
      waitingOn: ["hubber"],
    }),
    awaitingReview,
    row({
      number: 468,
      title: "Explain gadget quotas on the billing page",
      waitingOn: ["octocat"],
      updatedAt: now - 6 * DAY,
    }),
    row({
      number: 470,
      title: "Validate gadget names before saving",
      commentedBy: ["hubber"],
      waitingOn: ["hubber"],
      awaitingReReview: true,
    }),
    row({
      number: 520,
      title: "WIP: widget search",
      isDraft: true,
      flags: ["ci-failing"],
      checks: checks({ fail: 1, pass: 3 }),
    }),
    draft,
  ],
};

/** Every flag the classifier sets, each drawn as the banner shows it. */
const everyStatus: Listing = {
  ...baseline,
  rows: [
    row({
      number: 401,
      title: "Add pagination to the gadget API",
      flags: ["conflict"],
      approvedBy: ["hubber"],
    }),
    row({
      number: 402,
      title: "Speed up widget search on large accounts",
      flags: ["ci-failing"],
      checks: checks({ fail: 3, pass: 5, skip: 2 }),
      waitingOn: ["hubber"],
    }),
    row({
      number: 403,
      title: "Allow widgets to be archived instead of deleted",
      flags: ["feedback"],
      commentedBy: ["hubber"],
      changesRequestedBy: ["hubber"],
      unresolvedThreads: 4,
      outdatedThreads: 2,
    }),
    row({
      number: 415,
      title: "Let admins rename a gadget folder",
      flags: ["feedback"],
      commentedBy: ["octocat", "hubber"],
      approvedBy: ["hubber"],
      waitingOn: ["hubot"],
      unresolvedThreads: 7,
    }),
    row({
      number: 416,
      title: "Cache the gadget list between page loads",
      notedBy: ["octocat"],
      unresolvedThreads: 2,
    }),
    row({
      number: 404,
      title: "Update the gadget import docs",
      flags: ["merge-blocked"],
      approvedBy: ["hubber"],
    }),
    row({
      number: 405,
      title: "Fix the widget count on the home page",
      flags: ["mergeable-unknown"],
      waitingOn: ["hubber"],
    }),
    row({
      number: 406,
      title: "Log gadget sync timings",
      flags: ["ci-cancelled"],
      checks: checks({ cancelled: 1, pass: 6 }),
      waitingOn: ["hubber"],
    }),
    row({
      number: 407,
      title: "Remove unused widget icons",
      flags: ["ci-absent"],
      checks: checks({}),
      waitingOn: ["hubber"],
    }),
    row({
      number: 408,
      title: "Add a dark mode toggle to the widget editor",
      flags: ["no-reviewer"],
    }),
    row({
      number: 418,
      title: "Publish the widget catalog entry",
      checks: checks({ fail: 1 }),
      waitingOn: ["hubber"],
      failingChecks: ["validate"],
      dismissedChecks: ["validate"],
    }),
    row({
      number: 409,
      title: "Rewrite the gadget sync queue",
      flags: ["conflict", "ci-failing", "ci-pending"],
      checks: checks({ fail: 1, pending: 2, pass: 4 }),
      waitingOn: ["hubber", "acme/api-reviewers"],
    }),
    row({
      number: 410,
      title: "Store widget preferences per user",
      flags: ["ci-failing"],
      checks: checks({ fail: 1, pass: 4 }),
      waitingOn: ["hubber"],
      canSpawn: false,
    }),
    row({
      number: 411,
      title: "Round gadget prices to two decimals",
      flags: ["merge-ready"],
      approvedBy: ["hubber"],
      commentedBy: ["hubber"],
      lastCommentBy: "hubber",
    }),
    row({
      number: 412,
      title: "Send a weekly widget usage email",
      flags: ["merge-ready"],
      approvedBy: ["hubber", "octocat"],
      notedBy: ["hubber"],
    }),
    row({
      number: 417,
      title: "Batch widget saves into one request",
      flags: ["merge-ready"],
      approvedBy: ["hubber"],
      waitingOn: ["octocat"],
    }),
    row({
      number: 413,
      title: "Show the last sync time on each gadget",
      flags: ["ci-pending"],
      checks: checks({ pass: 3, pending: 5 }),
      waitingOn: ["hubber"],
    }),
    row({
      number: 414,
      title: "Tidy the widget changelog",
      // Stored before the sweep read sizes, so the row shows none.
      additions: undefined,
      deletions: undefined,
    }),
  ],
};

const twoRepos: Listing = {
  ...everySection,
  rows: everySection.rows.map((r, index) =>
    index % 2 ? { ...r, repo: "acme/gadgets", url: r.url.replace("widgets", "gadgets") } : r,
  ),
};

const harvestClient: HarvestTimerClient = {
  assignments: async () => ({ projects: [] }),
  trackedHours: async () => ({ hours: 0 }),
  startTimer: async () => ({ entry: null }),
  lastSelection: async () => null,
  stopTimer: async () => {},
};

function harvestFor(state: HarvestState): HarvestPanelState {
  return {
    available: state.available,
    running: state.running,
    client: harvestClient,
    onStarted: noop,
  };
}

/** What is on #487, your own pull request, oldest first, as the comments drawer reads it. */
const FEEDBACK: FeedbackEntry[] = [
  {
    kind: "thread",
    author: "octocat",
    avatarUrl: avatarFor("octocat"),
    path: "export/csv.ts",
    line: 12,
    status: "resolved",
    outdated: true,
    replies: 2,
    body: "Import order.",
    url: "https://github.com/acme/widgets/pull/487",
    at: now - 30 * HOUR,
  },
  {
    kind: "review",
    author: "hubber",
    avatarUrl: avatarFor("hubber"),
    state: "changes_requested",
    body: "Close, but the export drops rows when a widget has no owner. Notes inline.",
    url: "https://github.com/acme/widgets/pull/487",
    at: now - 26 * HOUR,
  },
  {
    kind: "thread",
    author: "hubber",
    avatarUrl: avatarFor("hubber"),
    path: "export/csv.ts",
    line: 42,
    status: "unanswered",
    outdated: false,
    replies: 0,
    body: "This skips widgets whose owner is null, so the CSV comes out short.",
    url: "https://github.com/acme/widgets/pull/487",
    at: now - 26 * HOUR,
  },
  {
    kind: "thread",
    author: "hubber",
    avatarUrl: avatarFor("hubber"),
    path: "export/csv.ts",
    line: 88,
    status: "unanswered",
    outdated: false,
    replies: 0,
    body: "Could this stream rows instead of building one string? Large accounts have tens of thousands of widgets.",
    url: "https://github.com/acme/widgets/pull/487",
    at: now - 26 * HOUR,
  },
  {
    kind: "thread",
    author: "octocat",
    avatarUrl: avatarFor("octocat"),
    path: "api/widgets.ts",
    line: 118,
    status: "replied",
    outdated: false,
    replies: 1,
    body: "Nit: rename to toCsvRow.",
    url: "https://github.com/acme/widgets/pull/487",
    at: now - 25 * HOUR,
  },
  {
    kind: "comment",
    author: "mona",
    avatarUrl: avatarFor("mona"),
    you: true,
    body: "Fixed the null owners. Streaming can wait for a follow-up.",
    url: "https://github.com/acme/widgets/pull/487",
    at: now - 22 * HOUR,
  },
  {
    kind: "comment",
    author: "octocat",
    avatarUrl: avatarFor("octocat"),
    body: "Approved once hubber's notes land.",
    url: "https://github.com/acme/widgets/pull/487",
    at: now - 20 * HOUR,
  },
  {
    kind: "comment",
    author: "acme-ci",
    avatarUrl: "",
    bot: true,
    body: "Preview deployed for 4f2c9e1.",
    url: "https://github.com/acme/widgets/pull/487",
    at: now - 19 * HOUR,
  },
];

/** A review in Markdown, too long for three lines, a short comment that fits, and a bot's report. */
const LONG_BODY_FEEDBACK: FeedbackEntry[] = [
  {
    kind: "review",
    author: "hubber",
    avatarUrl: avatarFor("hubber"),
    state: "commented",
    body: [
      "The export shape works: rows stream in order, owners resolve once per page, and the header row matches the import format. Three points:",
      "",
      "1. **A failed page starts over.** The retry in `exportRows` (`export/csv.ts:88`) begins again from the first page, so a flaky connection writes the early rows twice.",
      "2. **The file name uses local time,** which sorts badly next to the scheduled job's exports. See [the naming notes](https://example.test/naming).",
      "3. Nit: `toCsvRow` still has the old doc comment.",
    ].join("\n"),
    url: "https://github.com/acme/widgets/pull/487",
    at: now - 26 * HOUR,
  },
  {
    kind: "comment",
    author: "octocat",
    avatarUrl: avatarFor("octocat"),
    body: "Agreed on the retry.",
    url: "https://github.com/acme/widgets/pull/487",
    at: now - 25 * HOUR,
  },
  {
    kind: "comment",
    author: "acme-ci",
    avatarUrl: "",
    bot: true,
    // As fetchFeedback returns it, with the bot's <details> and <sub> tags taken out.
    body: "### Preview\n\nVisit the [preview](https://example.test/preview) for 4f2c9e1.\n\nBuild log\n\nBuilt in 42s.",
    url: "https://github.com/acme/widgets/pull/487",
    at: now - 25 * HOUR,
  },
];

/** A long design review: 40 earlier comments before #487's, so the drawer opens on its newest 10. */
const LONG_FEEDBACK: FeedbackEntry[] = [
  ...Array.from({ length: 40 }, (_, index): FeedbackEntry => ({
    kind: "comment",
    author: index % 2 === 0 ? "hubber" : "octocat",
    avatarUrl: avatarFor(index % 2 === 0 ? "hubber" : "octocat"),
    body: index % 2 === 0 ? "Could the export run in the background for large accounts?" : "Measured it: about four seconds for ten thousand widgets.",
    url: "https://github.com/acme/widgets/pull/487",
    at: now - 80 * HOUR + index * HOUR,
  })),
  ...FEEDBACK,
];

/** What bb's sidebar would say about the fixture threads. */
const THREADS: Record<string, ThreadStatus> = {
  thr_fixture1: { id: "thr_fixture1", title: "Fix the theme snapshot job after the rebase (#495)", live: "working" },
};
const threadStatus = (id: string | null) => (id === null ? null : (THREADS[id] ?? null));

/** The panel's title bar, so a frame reads like the real panel. */
function Frame({
  listing,
  harvest = HARVEST_IDLE,
  starting = new Set(),
  height,
}: {
  listing: Listing | null;
  harvest?: HarvestState;
  starting?: Set<string>;
  /** Fixed for the loading and empty states; otherwise the frame fits its rows. */
  height?: string;
}): ReactNode {
  return (
    <TooltipProvider delayDuration={300}>
      <div className={`flex w-full flex-col rounded-lg border border-border bg-background ${height ?? ""}`}>
        <div className="flex items-center justify-between border-b border-border px-3 py-1.5">
          <span className="flex items-center gap-2 text-sm font-medium">
            <Icon name="GitPullRequest" className="size-4 text-muted-foreground" />
            Pull requests
          </span>
          <SyncStatus syncedAt={listing?.sweptAt ?? null} busy={false} onRefresh={noop} />
        </div>
        <div className="min-h-0 flex-1">
          <PrListView
            listing={listing}
            now={now}
            starting={starting}
            harvest={harvestFor(harvest)}
            onWork={noop}
            onOpen={noop}
            onArchive={noop}
            onNoteSave={async () => true}
            onDismissChecks={noop}
            onOpenLink={noop}
            loadFeedback={async () => ({ entries: FEEDBACK, error: null })}
            avatarFor={avatarFor}
            threadStatus={threadStatus}
            onResolveConflicts={async () => {}}
          />
        </div>
      </div>
    </TooltipProvider>
  );
}

/**
 * A typical day, in a section per run: ready to merge, working, and need you
 * on the left, waiting and drafts on the right. Each row has a red banner
 * naming what stops it or a green one when it can merge, and the one awaiting
 * review closes to one line. The one with a thread is stacked on the one
 * ready to merge, so each has a chip: "1 of 2 · base" and "2 of 2 · on #512".
 */
export function Baseline() {
  return (
    <StoryCard>
      <StoryRow
        label="Baseline"
        hint="A conflict with two new comments, failing CI, one ready to merge, one with a thread and a note, a draft, and one awaiting review. The one with a thread is stacked on the one ready to merge."
      >
        <Frame listing={baseline} />
      </StoryRow>
    </StoryCard>
  );
}

/** Stack #731: four open, three with cancelled checks. */
function pickerStack(position: number) {
  const titles = [
    [712, "Move the widget picker into its own module"],
    [715, "Add stories for the gadget and part pickers"],
    [718, "Add stories for the bundle and tag pickers"],
    [721, "Match the picker's add button and row gaps to the design"],
  ] as const;
  return {
    number: 731,
    position,
    size: 4,
    entries: titles.map(([number, title]) => ({ number, title, url: `https://github.com/acme/widgets/pull/${number}`, state: "open" as const })),
  };
}

/** Stack #729: seven, the bottom two merged. */
function historyStack(position: number) {
  const titles = [
    [690, "Read widget history from the new store", "merged"],
    [694, "Drop the old history endpoint", "merged"],
    [699, "Serve gadget history from the store", "open"],
    [702, "Page history results by cursor", "open"],
    [705, "Serve the discussion history from the store", "open"],
  ] as const;
  return {
    number: 729,
    position,
    size: 5,
    entries: titles.map(([number, title, state]) => ({ number, title, url: `https://github.com/acme/widgets/pull/${number}`, state })),
  };
}

const CANCELLED = (pass: number) => checks({ pass, cancelled: 4 });

const stacked: Listing = {
  ...baseline,
  rows: [
    row({ number: 718, title: "Add stories for the bundle and tag pickers", flags: ["ci-failing"], checks: CANCELLED(11), updatedAt: now - 2 * 60_000, stack: pickerStack(3) }),
    row({ number: 712, title: "Move the widget picker into its own module", flags: ["ci-failing"], checks: CANCELLED(13), updatedAt: now - 2 * 60_000, commentsCount: 1, stack: pickerStack(1) }),
    failingCi,
    row({ number: 715, title: "Add stories for the gadget and part pickers", flags: ["ci-failing"], checks: CANCELLED(11), approvedBy: ["hubber"], updatedAt: now - 3 * 60_000, commentsCount: 1, stack: pickerStack(2) }),
    row({ number: 721, title: "Match the picker's add button and row gaps to the design", approvedBy: ["hubber"], checks: checks({ pass: 15 }), updatedAt: now - 3 * 60_000, stack: pickerStack(4) }),
    row({ number: 705, title: "Serve the discussion history from the store", flags: ["feedback"], changesRequestedBy: ["hubber"], commentedBy: ["hubber"], lastCommentBy: "hubber", unresolvedThreads: 2, commentsCount: 3, newComments: 1, checks: checks({ pass: 9, pending: 5 }), updatedAt: now - 13 * 60_000, stack: historyStack(5) }),
    row({ number: 699, title: "Serve gadget history from the store", flags: ["merge-ready"], approvedBy: ["hubber"], updatedAt: now - 48 * 60_000, note: "Merge first, then rebase the rest.", stack: historyStack(3) }),
    row({ number: 702, title: "Page history results by cursor", updatedAt: now - 37 * 60_000, stack: historyStack(4) }),
    readyToMerge,
  ],
};

/**
 * Stacked pull requests drawn together. Each stack with two or more pull
 * requests in the list takes the place of its newest one, under a header
 * with the stack's number and a dot for each of its pull requests, bottom
 * first, purple once merged. Each pull
 * request is one line, bottom of the stack first: its place, number, title,
 * reviewers, checks, size, comments, and its actions as icons, with a note
 * under its line. #512, alone from its stack here, stays an ordinary row.
 */
export function Stacks() {
  return (
    <StoryCard>
      <StoryRow
        label="Stacks"
        hint="A stack of four listed out of order and split by another pull request, a stack of five with two merged and one with a note, and a stack with one pull request in the list."
      >
        <Frame listing={stacked} />
      </StoryRow>
    </StoryCard>
  );
}

/**
 * Every run the list can draw, each in its own section: ready to merge,
 * working, and need you on the left, waiting and drafts on the right, newest
 * first within each. The waiting ones close to one line, the one stale after
 * six days with its reviewer first. Then every flag in the banner, the list
 * across two repositories, a thread being started with a timer running, and
 * the panel without Harvest.
 */
export function Rows() {
  return (
    <StoryCard>
      <StoryRow
        label="Every run"
        hint="Every run, a merge-ready row with open comments, a thread with earlier threads and Archive thread, a stale row awaiting review, a re-review, and drafts with and without a flag."
      >
        <Frame listing={everySection} />
      </StoryRow>
      <StoryRow
        label="Every flag"
        hint="One banner per flag, Dismiss on each failing-checks banner and a dismissed one in grey with Undo, several flags on one row, No project here where nothing is checked out, a team reviewer, and an unflagged row stored before sizes were read."
      >
        <Frame listing={everyStatus} />
      </StoryRow>
      <StoryRow label="Two repositories" hint="The repository joins the icons once it varies.">
        <Frame listing={twoRepos} />
      </StoryRow>
      <StoryRow
        label="Starting and timing"
        hint="A thread being created on #503, and a Harvest timer running on #487."
      >
        <Frame
          listing={baseline}
          harvest={{
            available: true,
            running: {
              externalId: "487",
              groupId: null,
              entryId: 1,
              startedAt: new Date(now - 40 * 60_000).toISOString(),
              projectName: "Widgets",
              taskName: "Development",
            },
          }}
          starting={new Set(["acme/widgets#503"])}
        />
      </StoryRow>
      <StoryRow label="Without Harvest" hint="No clock in the action line.">
        <Frame listing={baseline} harvest={{ available: false, running: null }} />
      </StoryRow>
    </StoryCard>
  );
}

/**
 * The drawer a row's comment count opens. The review that requested changes
 * comes first, then the threads still open, unanswered ones marked in red,
 * then general comments. Resolved threads wait behind "1 resolved". Each entry
 * opens on GitHub. Comments are drawn as the Markdown they were written in,
 * and one longer than three lines is cut there, with Show more under it to
 * read the rest in place. Then a long list, which opens on its newest 10 under
 * "Show 37 earlier", the drawer while it reads, when GitHub fails, and with
 * nothing open.
 */
export function CommentsDrawer() {
  const box = (children: ReactNode) => (
    <div className="w-full max-w-3xl rounded-md border border-border bg-muted/40 px-3 py-2">{children}</div>
  );
  const url = "https://github.com/acme/widgets/pull/487";
  const age = (at: number) => relativeTime(at, now);
  return (
    <StoryCard>
      <StoryRow label="Open" hint="What reviewers left on #487.">
        {box(<FeedbackList entries={FEEDBACK} age={age} url={url} Link={PlainLink} Markdown={Markdown} />)}
      </StoryRow>
      <StoryRow label="Long comment" hint="Cut at three lines, with Show more.">
        {box(<FeedbackList entries={LONG_BODY_FEEDBACK} age={age} url={url} Link={PlainLink} Markdown={Markdown} />)}
      </StoryRow>
      <StoryRow label="Long" hint="More than 10 entries: the newest 10, the rest behind Show earlier.">
        {box(<FeedbackList entries={LONG_FEEDBACK} age={age} url={url} Link={PlainLink} Markdown={Markdown} />)}
      </StoryRow>
      <StoryRow label="Reading" hint="While the one request to GitHub runs.">
        <FeedbackDrawer load={() => new Promise(() => {})} age={age} url={url} Link={PlainLink} Markdown={Markdown} />
      </StoryRow>
      <StoryRow label="Failed" hint="GitHub could not be reached.">
        <FeedbackDrawer
          load={async () => ({ entries: [], error: "Could not read the comments from GitHub." })}
          age={age}
          url={url}
          Link={PlainLink}
          Markdown={Markdown}
        />
      </StoryRow>
      <StoryRow label="Nothing open" hint="Every thread resolved.">
        {box(<FeedbackList entries={FEEDBACK.slice(0, 1)} age={age} url={url} Link={PlainLink} Markdown={Markdown} />)}
      </StoryRow>
    </StoryCard>
  );
}

/** Three pull requests that conflict with their base, one of them in a stack. */
const conflicted: Listing = {
  ...baseline,
  rows: [
    conflictAndFeedback,
    row({ number: 474, title: "Store widget sizes in the settings table", flags: ["conflict"], updatedAt: now - 7 * HOUR }),
    row({
      number: 466,
      title: "Split the gadget importer into one step per file type",
      flags: ["conflict"],
      updatedAt: now - 2 * DAY,
      stack: { ...themeStack(2), number: 530 },
    }),
  ],
};

/**
 * Resolve conflicts, on Need you's heading once a row there conflicts with its
 * base, opens this dialog: every such pull request, ticked, to hand to one
 * thread that merges or rebases each and asks before pushing any.
 */
export function ResolveConflicts() {
  return (
    <StoryCard>
      <StoryRow label="Button" hint="Need you's heading, with three conflicted rows.">
        <Frame listing={conflicted} />
      </StoryRow>
      <StoryRow label="Dialog" hint="Every conflicted row ticked; the stacked one says where it sits.">
        <TooltipProvider>
          <div className="w-[640px] rounded-lg border border-border bg-background p-6">
            <ConflictsPicker rows={conflictRows(conflicted.rows)} showRepo={false} onStart={async () => {}} onCancel={noop} />
          </div>
        </TooltipProvider>
      </StoryRow>
    </StoryCard>
  );
}

// Invented comments; none is copied from a real review.
function unanswered(n: number, author: string, path: string, line: number | null, excerpt: string) {
  return {
    author,
    avatarUrl: avatarFor(author),
    path,
    line,
    excerpt,
    url: `https://github.com/acme/widgets/pull/540#discussion_r${n}`,
  };
}

/**
 * Approved and green, with a question on one line; one approved with notes in
 * the review behind a conflict; and one with four unanswered comments behind
 * a conflict.
 */
const withQuestions: Listing = {
  ...baseline,
  rows: [
    row({
      number: 538,
      title: "Page the gadget history by offset and limit",
      flags: ["conflict"],
      approvedBy: ["octocat"],
      commentedBy: ["octocat"],
      notedBy: ["octocat"],
      reviewNotes: [
        {
          author: "octocat",
          avatarUrl: avatarFor("octocat"),
          excerpt: "This needs a rebase onto main before it merges. Main renamed listGadgets to findGadgets.",
          url: "https://github.com/acme/widgets/pull/538#pullrequestreview-1",
        },
      ],
      commentsCount: 1,
      updatedAt: now - 4 * HOUR,
    }),
    row({
      number: 540,
      title: "Send the widget digest email from every region",
      flags: ["merge-ready"],
      approvedBy: ["hubber"],
      commentedBy: ["hubber"],
      unresolvedThreads: 1,
      unansweredBy: ["hubber"],
      unansweredComments: [
        unanswered(1, "hubber", "src/digest/send.ts", 88, "What happens when a region has no widgets at all? Should we skip the email."),
      ],
      commentsCount: 1,
      updatedAt: now - 3 * HOUR,
    }),
    row({
      number: 536,
      title: "Move gadget thumbnails to the shared image cache",
      flags: ["conflict", "feedback"],
      commentedBy: ["octocat", "hubber"],
      unresolvedThreads: 4,
      unansweredBy: ["octocat", "hubber"],
      unansweredComments: [
        unanswered(2, "octocat", "src/gadgets/thumbnail-cache.ts", 41, "This evicts on every write, which seems expensive for large accounts. Could it batch?"),
        unanswered(3, "hubber", "src/gadgets/thumbnail.tsx", 12, "Nit: the alt text should name the gadget rather than say image."),
        unanswered(4, "octocat", "docs/caching.md", null, "Worth a line on how long entries live."),
        unanswered(5, "hubber", "src/gadgets/index.ts", 3, "Is this export still used?"),
      ],
      commentsCount: 4,
      updatedAt: now - 5 * HOUR,
    }),
  ],
};

/**
 * Each reviewer's notes, then each unanswered inline comment, get a line
 * inside the banner: who wrote it, where (review for notes written in the
 * review itself), and its first sentence or two, linking to it on GitHub.
 * An approved pull request with an unanswered comment waits in Need you until
 * you reply or resolve the thread. Past two lines, "and N more" opens the
 * comments drawer.
 */
export function UnansweredComments() {
  return (
    <StoryCard>
      <StoryRow
        label="Unanswered comments"
        hint="An approved row held in Need you by one question, a conflicted row approved with notes, and a conflicted row with four comments."
      >
        <Frame listing={withQuestions} />
      </StoryRow>
    </StoryCard>
  );
}

/** Loading, empty, and the notices the panel shows above and below its rows. */
export function States() {
  const empty: Listing = { ...baseline, rows: [] };
  return (
    <StoryCard>
      <StoryRow label="Loading" hint="The first load, before the listing arrives.">
        <Frame listing={null} height="h-[26rem]" />
      </StoryRow>
      <StoryRow label="Empty" hint="No open pull requests.">
        <Frame listing={empty} height="h-[26rem]" />
      </StoryRow>
      <StoryRow
        label="Empty, repositories not swept"
        hint="Pull requests exist in a repository with no project checked out here."
      >
        <Frame listing={{ ...empty, skippedRepos: ["acme/gadgets"] }} height="h-[26rem]" />
      </StoryRow>
      <StoryRow
        label="Warnings"
        hint="A failed sweep, the 100 pull request ceiling, and a repository that could not refresh, above the rows."
      >
        <Frame
          listing={{
            ...baseline,
            lastError: "gh exited 1: HTTP 502 from api.github.com",
            truncated: true,
            failedRepos: ["acme/gadgets"],
            failureReasons: { "acme/gadgets": "unexpected end of JSON input" },
          }}
        />
      </StoryRow>
      <StoryRow
        label="Repositories not swept"
        hint="A repository with no project checked out here, counted at the bottom of the panel, named on hover."
      >
        <Frame listing={{ ...baseline, skippedRepos: ["acme/gadgets"] }} />
      </StoryRow>
    </StoryCard>
  );
}

const LONG_TITLES = [
  "Lazy-load widget previews",
  "Add a gadget export endpoint",
  "Trim whitespace in widget names",
  "Cache gadget lookups per request",
  "Show widget counts in the sidebar",
  "Retry failed gadget webhooks",
  "Sort widgets by last edit",
  "Add alt text to gadget icons",
  "Paginate the widget audit log",
  "Warn before deleting a shared gadget",
];

/** Many pull requests waiting on reviewers. */
const long: Listing = {
  ...baseline,
  rows: [
    ...baseline.rows,
    ...LONG_TITLES.map((title, index) =>
      row({
        number: 600 + index,
        title,
        waitingOn: [index % 2 ? "hubber" : "octocat"],
        updatedAt: now - (index + 1) * 7 * HOUR,
      }),
    ),
  ],
};

/**
 * A long list: the open rows first, then every pull request waiting on a
 * reviewer closed to one line at the bottom, newest first, with nothing folded.
 */
export function LongList() {
  return (
    <StoryCard>
      <StoryRow label="Long list" hint="Eleven more pull requests waiting on reviewers.">
        <Frame listing={long} />
      </StoryRow>
    </StoryCard>
  );
}
