# GH Context

GitHub in bb, in six places:

- A banner above the composer that shows what a thread is about on GitHub: its
  pull request, its place in a stack, and who is reviewing it, the issues it
  works on, its committed or uncommitted changes, a merge button, and a
  Harvest timer. It takes the place of bb's own prompt context banner, which
  it hides.
- A **Pull requests** page in bb's navigation, listing every open pull
  request you authored, flagged with what needs you, with a button to start a
  thread on each.
- A **Reviews** page, listing every open pull request waiting on a review
  from you, with a button to start a review thread for each.
- An **Issues** page, listing every open issue assigned to you by what needs
  you and by board status, with a button to start a thread on each.
- A **Milestones** page, with every open milestone in the repositories checked
  out here, how far along each is, and where each of its issues stands.
- A **Dashboard** page charting how people contribute to one repository, from
  a local mirror of its pull requests, reviews, issues, and releases, with a
  page for each person and team.

It is also the one record of which threads belong to which GitHub issues and
pull requests, and all three pages use it directly.

## Install on a new machine

```bash
cd ~/projects/bb-plugins/bb-plugin-gh-context
npm install
bb plugin install . --yes
```

## Requirements

- `gh` on PATH and authenticated as you (`gh auth login`), for issue titles and
  pull request bodies. Without it the banner still shows each issue's number.
- [Harvest](../bb-plugin-harvest), optionally. With it installed and
  configured, the banner draws its clock; without it, the banner has none. A
  timer started there is recorded against the first linked issue assigned to
  you, which is the work being billed; without one, against the pull request,
  and without that, the first linked issue.

## The Pull requests page

One list of every open pull request you authored in the repositories checked
out here, newest first. Rows with a thread are pinned to the top, and rows
waiting on someone else close to one line at the bottom. Each row carries
flags for what needs you: a merge conflict, failing or cancelled CI, reviewer
feedback, a blocked merge, no reviewer, or ready to merge. A run of summary
squares above the list counts the rows that need you, are ready to merge, are
being worked on, are drafts, or are waiting.

**Start thread** opens bb's composer under the row, with a chip for each skill
the flags call for, such as `resolve-merge-conflicts`, and runs the thread in
a worktree on the pull request's own branch. A thread started by hand whose
first prompt links one of these pull requests is adopted and given the row's
title, unless **Pull requests: adopt threads started by hand** is off. Each
row also has a local note, new comment counts, the review comments a click
away, and **Dismiss** for failing checks you cannot fix, until the next push.
The page's icon shows how many rows need you, in red.

Each sweep makes one GitHub search for the repositories you have open pull
requests in, one GraphQL query per repository, one for comment thread counts,
and one for stacks, every **Sync interval** (5 minutes by default) and on
**Refresh**.

PR Sweep was a separate plugin before this page. On first start GH Context
copies its notes, seen counts, and dismissed checks, once.
`node scripts/copy-sweep-settings.mjs pr-sweep` copies any of its settings you
had changed.

## The Reviews page

One list of every open pull request where you, or a team you are on, are a
requested reviewer, across all repositories. It is ordered Now, Next, and
Later by what needs you: re-reviews and requests waiting longer than **Stale
after (days)** come first, then new requests and drafts, then snoozed ones.
Within a run the oldest request is first.

Each row has a local note, a count of comments new since you last opened the
pull request, its checks and reviewers, and the comments a click away.
**Start review** opens bb's composer with a review prompt in a new worktree;
the row then links to that thread. **Snooze** sinks a request to one line
until a day you pick, or until it is requested again. **Batch** starts reviews
for several requests at once. The page's icon in bb's navigation shows how
many requests have waited too long, in red.

The sweep runs one GitHub GraphQL search every **Sync interval** (5 minutes by
default), and on **Refresh**. Clicking the sync time shows what the past hour
of sweeps cost against GitHub's rate limit. Comments are fetched only when you
open them. The listing is replaced on each sweep; notes, seen counts, and
snoozes stay until you change them.

Review Sweep was a separate plugin before this page. On first start GH Context
copies its notes, seen counts, and snoozes from that plugin's database, once.
`node scripts/copy-sweep-settings.mjs review-sweep` copies any of its settings
you had changed.

## The Issues page

Every open issue assigned to you, in two columns. The left holds what needs
you: new comments, stale issues, issues with a thread, and the ones in
**Issues: statuses that are on you**. The right holds everything else,
grouped by board status. Each row shows the issue's board stage track, its
sub-issues and blockers, a local note, and new comment counts, with the
comments a click away. **On hold** sinks an issue to one line at the bottom
of the left column.

**Start thread** opens bb's composer under the row. Starting a thread moves
the issue to **Issues: board status when a thread starts** (In Progress by
default), and a closing pull request opening moves it to **Issues: board
status when a closing pull request opens** (In Review). Each move is made
once, so a move you make by hand is never undone. The status picker on a row
moves it by hand. A thread started from the composer whose first prompt links
one of these issues is adopted, as on the Pull requests page.

Each sweep makes one `gh search issues` call to find the repositories with
issues assigned to you, one call per repository for those issues and their
board items, one read of the commenters per issue with new comments, and a
board lookup per board owner, every **Issues: sync interval** and on
**Refresh**.

Issue Sweep was a separate plugin before this page. On first start GH Context
copies its notes, holds, seen counts, and record of board moves, once.
`node scripts/copy-sweep-settings.mjs issue-sweep` copies any of its settings
you had changed.

## The Milestones page

Each repository with open milestones gets a table, due soonest first. A row
shows the due date, in amber when close and red when late, a bar of how much
is closed, the open and unassigned counts, and how many issues were added and
closed over **Milestones: period (weeks)**. Clicking a row opens the
milestone: a strip of where its issues stand, a week-by-week chart since it
was created, and its open issues grouped from **Approved** down to **Nobody
assigned**. Each issue has **Start a thread** and **Copy link**.

Each sync makes one GraphQL call per repository, plus one per hundred issues
in each milestone that has any, every **Milestones: sync interval** (30
minutes by default). It covers the Dashboard's repository too, since the
Dashboard reads its milestones from here. Milestone Sweep was a separate plugin before this page;
on first start GH Context copies its record of the threads started from issue
rows, once.

## The Dashboard page

How people contribute to the repository set in **Dashboard: repository**, over
2 weeks, 6 weeks, 3 months, or a range you pick. It opens on a flow diagram of
the delivery stages, with how many items wait in each and how long half take,
then sections for milestones, issues, pull requests (with PR and review
velocity), and releases. Clicking a person or team opens their page: a square
per day for each kind of activity, their open assigned issues, and the pull
requests and reviews they opened, gave, or are waiting on. Clicking the
**Issues** or **Pull requests** heading lists every one open now, to filter
and batch into one thread with a subthread each.

Everything on the page reads a local mirror, so opening it or changing the
period makes no GitHub request. The mirror syncs when the page opens and is
more than 30 minutes old, and on **Refresh**, with GraphQL calls that page
through what changed since the last sync, 50 at a time. Its milestones come
from the Milestones page's sync rather than a call of its own. A first sync
backfills two years. Contributor Dashboard was a separate plugin before this
page; on first start GH Context copies its whole mirror and sync progress,
once, so it only catches up.

## For agents

```sh
bb gh-context dashboard activity <login> --from YYYY-MM-DD --to YYYY-MM-DD --json
```

One person's pull requests, reviews given and received, review requests, and
issues over a period, read from the Dashboard's mirror with no GitHub calls.
The `gh-context-cli` skill tells agents how to read it.

## Which issues a thread is about

bb has no notion of an issue attached to a thread, so the link is read from
the thread itself. A thread is linked to an issue when:

1. its first prompt links exactly one GitHub issue (pull request links in the
   same prompt do not count against it);
2. its first prompt's first line names `issue #N`, with the repository taken
   from the checkout's GitHub remotes; or
3. its pull request closes the issue, or its body refers to it after `Fixes`,
   `Closes`, `Resolves`, `Refs`, `See`, or `Part of`. The banner's tooltip says
   "via PR #N" for these.

An issue that only comes up later in a thread, or a first prompt that links two
or more issues, is a mention rather than the work, and is not linked. These
rules came from reading 76 threads whose prompts link an issue: the first two
cover 68 of them, and the other 8 were mentions.

A first prompt never changes, so each is read once. A background pass reads
threads nobody has opened, so the sweeps know about a thread started by hand
before its banner has been drawn.

Once the pull request has merged, the banner suggests **Archive thread** in
place of the merge button, since the thread's work is done. An archived thread
shows only bb's own archived row.

When you are a reviewer, the pull request's label says where your review
stands: "Review requested" before your first review, whether the request named
you or a team you are on; "Re-review requested" when someone has asked you
directly to look again; and otherwise your standing review ("You approved",
"You requested changes", "You commented", or "Your review was dismissed"). A
comment after an approval leaves it approved, as on GitHub. Once your review is
in and nobody has asked for another, the banner suggests **Archive thread** too,
since a review thread's work is done. The label drops once the pull request
merges or closes.

After the pull request comes everyone reviewing it: an avatar for each person
or team asked for a review or who gave one, with a badge for where it stands.
Green with a check is approved, red with a cross is changes requested, grey
with a speech bubble is commented, grey with a dash is dismissed, and yellow
with a dot is still pending, which includes someone asked to look again. A
team is a square avatar. Hovering an avatar names the reviewer and their
review ("@acme/core review pending"). A pull request with nobody asked says **No
reviewers** in amber. The author is never listed, since GitHub records their
replies to review comments as reviews. Once the pull request merges or closes,
outstanding requests drop out, and a pull request nobody reviewed shows
nothing. At the prompt box's compact width only the badges are drawn.

A pull request that conflicts with its base branch gets a grey warning
triangle after the changes, as PR Sweep and Review Sweep draw one after the
title. It comes from bb's mergeability for the thread's branch, or from the
same `gh pr view` call that reads a linked pull request's checks, so it costs
no extra request.

While the pull request is open, GitHub's mark follows it, with a dot for its
checks: green when they pass, amber while any run, red when any fail. Clicking
it lists every check, failing first, each opening its details page, with how
long it took on the right, such as "2m 18s". A running check shows its time so
far, such as "3m 4s…", and a skipped one shows none. The list and the times
come from the `gh pr view` call the banner already makes for the reviewers, so
they cost no extra request.

When the pull request is part of a stack on GitHub, a layers icon and its
place in the stack follow it, written as GitHub writes it: "4/5" is the fourth
of five, counting up from the base branch. Clicking it lists every pull request
in the stack, top first, with this one marked. Hovering one shows its title,
and clicking it opens it on GitHub. The
stack comes from one `gh api graphql` call per pull request, cached for five
minutes like the rest of the banner's `gh` answers, including the answer that
it is in no stack. Only stacks GitHub itself records count, the ones
`gh stack` links; pull requests that only point at each other with a base
branch show nothing.

The pull request comes from bb's GitHub PR Status plugin, which looks it up
for the thread's branch. For a thread that is not on the branch, such as a
review, it is the pull request a sweep linked the thread to. Its checks come from `gh` instead, counted the same way, and it
cannot be merged from the banner.

## The diff follows the pull request's base

For a thread on its pull request's branch, the banner keeps the workspace's
merge base, the branch bb's diff panel compares against, on the pull request's
base branch. Whenever the two differ, it sets the merge base to
`origin/<base branch>`. A stacked pull request starts out compared against its
parent's branch. Once the parent merges, GitHub moves the child onto the
parent's base and usually deletes the parent's branch, and without this the
diff panel shows "Workspace unavailable" because the branch it compares
against is gone. A workspace with no merge base is left alone while its pull
request targets the default branch, which bb compares against already.

This runs each time the banner loads the thread's context. The base branch
comes from the pull request lookup the banner already makes, so it costs no
GitHub request, and it updates the workspace only when the two differ. A merge
base set to some other branch by hand is replaced the next time the banner
loads.

## Hiding bb's banner

A content script hides bb's banner (both its cards) inside any prompt box that
also holds this one, while **Hide bb's own banner** is on. Turn it off to see
both, one above the other. The rule matches bb's banner by its accessible
labels, which are the only stable handles it has; a test checks them against
bb's source when a checkout is available.

While a thread's context loads for the first time, the banner draws a
skeleton of the same size, and bb's stays hidden under it rather than showing
and then disappearing. A thread visited earlier in the session shows its last
context straight away and refreshes it in place.

Because the rule depends on this banner being present, a thread whose banner
has not mounted, or has failed, keeps bb's.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| Path to the gh CLI | `gh` | Which `gh` to run |
| Hide bb's own banner | `on` | Whether bb's prompt context banner is hidden where this one is drawn |
| Pull requests: sync interval (minutes) | `5` | How often the Pull requests page sweeps |
| Pull requests: stale after (days) | `3` | How long a pull request awaiting review may sit untouched before it is flagged |
| Pull requests: only sweep repositories checked out here | `on` | Sweep only repositories a bb project here has as a remote |
| Pull requests: also sweep these repositories | blank | Comma or newline separated `owner/name`, swept even without a checkout |
| Pull requests: repositories that do not need a reviewer | blank | Never flag "no reviewer" in these |
| Pull requests: model by action | blank | JSON keyed by flag, such as `{"conflict": "claude-sonnet-5"}` |
| Pull requests: permission mode for spawned threads | `full` | `full` lets a thread push its fix |
| Pull requests: provider for spawned threads | `claude-code` | The prompts use Claude Code skills |
| Pull requests: adopt threads started by hand | `on` | Link and retitle composer threads that name one of your pull requests |
| Issues: sync interval (minutes) | `5` | How often the Issues page sweeps |
| Issues: project boards | blank | Board names, comma separated; each issue shows its status from the first it is on |
| Issues: board stages, in order | `Backlog,Ready,In Progress,In Review` | The stage track drawn on each row |
| Issues: stale after (days) | `7` | How long a counted issue may sit untouched before it moves up, flagged |
| Issues: only sweep repositories checked out here | `on` | Sweep only repositories a bb project here has as a remote |
| Issues: also sweep these repositories | blank | Comma or newline separated `owner/name` |
| Issues: model for issue threads | blank | Blank takes the provider's default |
| Issues: permission mode for spawned threads | `full` | `full` lets the thread read the issue from GitHub |
| Issues: provider for spawned threads | `claude-code` | Provider for Start thread |
| Issues: statuses that are on you | `In Progress,Ready` | Which board statuses go in the left column; blank counts every issue |
| Issues: board status when a thread starts | `In Progress` | Blank turns the move off |
| Issues: board status when a closing pull request opens | `In Review` | Blank turns the move off |
| Issues: adopt threads started by hand | `on` | Link, move, and retitle composer threads that name one of your issues |
| Milestones: sync interval (minutes) | `30` | How often the Milestones page syncs |
| Milestones: period (weeks) | `6` | How far back "added" and "closed" count |
| Milestones: also list these repositories | blank | More `owner/name` repositories, comma or newline separated |
| Dashboard: repository | blank | The repository the Dashboard page charts, as `owner/name` |
| Reviews: sync interval (minutes) | `5` | How often the Reviews page sweeps |
| Reviews: only show repositories checked out here | `on` | List only requests in repositories a bb project here has as a remote |
| Reviews: also show these repositories | blank | Comma or newline separated `owner/name`, listed even without a checkout |
| Reviews: stale after (days) | `2` | How long a request waits before it moves up into Now |
| Reviews: model for review threads | blank | Model for Start review and Batch; blank takes the provider's default |
| Reviews: permission mode for spawned threads | `full` | `full` lets the thread read the pull request from GitHub |
| Reviews: provider for spawned threads | `claude-code` | The review prompt uses a Claude Code skill |

## Shared records

A note or a seen comment count belongs to the issue or pull request, not the
page, so a pull request on both the Reviews and Pull requests pages shows the
same note on each (`item_notes`, `item_seen`). Notes and holds stay until you
clear them.

Every page records the threads started from its rows in `thread_links`, the
table the banner reads, so a thread started from any page shows its item in
the banner. Each page records its links under the id of the plugin it used
to be (`spawned:pr-sweep`, `adopted:issue-sweep`,
`spawned:contributor-dashboard`), so threads started before
the page moved here still count. Each link records why it exists (`prompt`,
`opening-line`, `via-pr`, `spawned:<id>`, `adopted:<id>`), so a page can ask
for the threads it started without depending on how a prompt happened to
read.

## Not yet

bb's banner also shows the parent thread, active child threads, an expandable
list of changed files, and a merge-base picker. This one does not yet, and bb
offers plugins no way to open its changes panel, so the changes summary is
display-only.

## Layout

| Path | What it holds |
| --- | --- |
| `context/rules.ts` | The three linking rules, as pure functions over prompt text and pull request data |
| `migrations.ts` | Every table, for the banner and each page, in one append-only list |
| `legacy-import.ts` | Copies a retired plugin's notes, seen counts, and thread records in, once |
| `context/store.ts` | `thread_links` and `prompt_scan` |
| `context/page-links.ts` | One page's view of `thread_links`: its own threads per item, linking them, and releasing them once archived |
| `context/item-state.ts` | The notes and seen counts every page shares |
| `context/gh.ts` | The only place `gh` runs, with its cache |
| `context/checks.ts` | Counts a pull request's checks from `gh`'s rollup the way bb does, and lists them for the checks menu |
| `context/contract.ts` | The banner's RPC contract, including Harvest's relayed methods |
| `context/hide.ts` | The content script that hides bb's banner |
| `context/harvest-item.ts` | Which issue or pull request a Harvest timer is recorded against |
| `components/context-banner.tsx` | The banner, drawn from props alone |
| `components/reviewer-stack.tsx` | The pull request's reviewers: avatars with a badge for each review |
| `server.ts` | Assembles a thread's context, scans prompts, and registers each page |
| `app.tsx` | Loads the context and registers the banner and the content script |
| `banner.stories.tsx` | bb's banner and this one side by side, and one row per state |
| `pull-requests/` | The Pull requests page: its sweep, flags, worktrees, store, RPC methods (`pullRequests.*`), and panel |
| `pr-list.stories.tsx` | The Pull requests page's states |
| `issues/` | The Issues page: its sweep, board moves, store, RPC methods (`issues.*`), and panel |
| `issue-list.stories.tsx` | The Issues page's states |
| `milestones/` | The Milestones page: its sync, summaries, store, RPC methods (`milestones.*`), and pages |
| `milestone-list.stories.tsx` | The Milestones page and a milestone's page |
| `dashboard/` | The Dashboard page: its mirror and sync, the calculations behind each chart, its CLI command, RPC methods (`dashboard.*`), and components |
| `dashboard.stories.tsx`, `person-finder.stories.tsx`, `velocity-section.stories.tsx` | The Dashboard page's states |
| `skills/gh-context-cli/` | The skill for `bb gh-context dashboard activity` |
| `reviews/` | The Reviews page: its sweep, ordering, store, RPC methods (`reviews.*`), and panel |
| `review-list.stories.tsx` | The Reviews page's states |

## Working on it

```sh
npm install
npx tsc --noEmit -p tsconfig.json
npm test
bb plugin build . && bb plugin reload gh-context
```

`npm run storybook` at the root of this repository renders the banner's states
beside bb's own.
