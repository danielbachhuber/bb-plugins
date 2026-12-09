# GH Context

Each thread's pull request and issues above the composer, and pages for pull requests, reviews, issues, milestones, and a team dashboard.

bb's own banner shows a thread's changes. GH Context's shows the same thread's
pull request, its reviewers and checks, the issue it works on, and a merge
button:

![bb's banner showing only the committed changes, above GH Context's banner showing PR #128, its reviewer, issue #21, the changes, and Squash merge](screenshots/banner--comparison.png)

## Key features

### What a thread is about, above the composer

![The banner's states, from loading and issue-only to a draft, a merged pull request with Archive thread, a conflict, and a stack](screenshots/banner--states.png)

The banner shows the thread's pull request, its checks, its place in a stack,
everyone reviewing it, the issues the thread works on, and its changes. Click
the checks dot to list every check, or the stack position to list the stack. A
merge button appears when the pull request can merge, and **Archive thread**
replaces it once the work is done. It takes the place of bb's own prompt
context banner, which it hides while **Hide bb's own banner** is on.

### Your pull requests, flagged with what needs you

![The Pull requests page: summary squares, a two-PR stack with a working thread, a merge conflict, failing checks, a draft, and one waiting row](screenshots/pr-list--baseline.png)

The **Pull requests** page lists every open pull request you authored in the
repositories checked out here. Each row is flagged with what needs you: a
conflict, failing CI, reviewer feedback, no reviewer, or ready to merge.
The rows sit in sections, newest first within each: **Ready to merge**,
**Working**, and **Need you** on the left, and **Waiting** and **Drafts**
beside them, or below them when the page is narrower than 72rem.
Each reviewer's notes, then each unanswered inline review comment, get a
line inside the row's banner: the reviewer's avatar, the file and line (or
`review` for notes written in the review itself), and the first sentence or
two, linking to it on GitHub. **Show more** opens the whole comment under
its line, from the text the sweep already stored. A note stops showing once you reply or the
reviewer approves again without writing anything. Past two lines, **and N
more** opens the comments drawer. An approved, green pull request with an unanswered comment
waits in Need you, reading "Approved · answer 1 comment before merging",
until you reply or resolve the thread.
A stacked pull request stays in Waiting until every open one below it is
ready to merge, since GitHub merges a stack from the bottom. Its row names
the ones it is waiting on.
**Resolve conflicts**, on Need you's heading, opens a list of every pull
request there that conflicts with its base. The ones left ticked go to one
thread, which follows the packaged `resolve-pr-conflicts` skill: it merges
the base in, or rebases a stacked pull request, and shows you each
resolution, through Impromptu UI when it is installed, before pushing
anything. **Batch**, on Ready to merge's heading, opens a list of every pull
request there, in the order one thread will take them, bottom of each stack
first. Under the list is bb's composer with `merge-after-ci-completes`
picked, which merges each pull request in turn and waits for CI on the next
before merging it. Type / for any other skill. A stack in Ready to merge has
**Merge stack** on its header, or **Partial merge** when only its bottom pull
requests are ready, which opens Batch on those. Neither makes a GitHub call:
both read the list the page already has. **Start thread** opens bb's composer with the skills those flags call for and
runs the thread on the pull request's own branch.

### Review requests, ordered Now, Next, and Later

![The Reviews page: a request waiting too long, one with a review thread and a note, and a fresh one with two new comments](screenshots/review-list--baseline.png)

The **Reviews** page lists every open pull request waiting on a review from
you or one of your teams, in two columns. The left column holds what is on
you now: re-reviews, requests older than **Stale after**, and reviews with a
thread under way. The right column holds the rest of the requests, drafts,
and snoozed requests. **Start review** starts a review thread in a new
worktree, **Snooze** moves a request to the Snoozed section until a day you
pick, and **Batch** starts several reviews at once.

### Assigned issues, by what needs you and by board status

![The Issues page: three issues with board stage tracks on the left, one with a working thread and a note, and a Backlog group on the right](screenshots/issue-list--baseline.png)

The **Issues** page puts issues with new comments, stale ones, and the
statuses that are on you in the left column, and groups the rest by board
status on the right. Each row shows its board stage, sub-issues, blockers,
and a local note. Starting a thread moves the issue to In Progress, and a
closing pull request moves it to In Review.

### Milestones and a team dashboard

![The Milestones page: a table per repository with each milestone's due date, progress bar, open and unassigned counts, and six weeks of added and closed](screenshots/milestones--milestones.png)

The **Milestones** page shows every open milestone in the repositories checked
out here, how far along each is, and where each of its issues stands. A
search box beside each repository's name narrows its milestones by title, and
one beside a milestone's open issues narrows them by title, number, or
assignee. The
**Dashboard** charts how people contribute to one repository over a period
you pick, from a local mirror of its pull requests, reviews, issues, and
releases, with a page for each person and team.

## For agents

```sh
bb gh-context dashboard activity <login> --from YYYY-MM-DD --to YYYY-MM-DD --json
```

One person's pull requests, reviews, review requests, and issues over a
period, read from the Dashboard's mirror. The `gh-context-cli` skill covers
it.

## Settings

Set each with `bb plugin config gh-context set <key> <value>`, or in bb's
plugin settings. Each page has its own group, prefixed with its name:

- **Pull requests:** sync interval, stale after, which repositories to sweep,
  model and provider for spawned threads, and whether to adopt threads you
  start by hand.
- **Reviews:** sync interval, which repositories to show, stale after, and the
  model and provider for review threads.
- **Issues:** sync interval, project boards and their stages, which statuses
  are on you, and the board status to move to when a thread starts or a
  closing pull request opens.
- **Milestones:** sync interval, the period for added and closed counts, and
  extra repositories.
- **Dashboard:** the repository it charts, as `owner/name`, and how many years
  of history to keep.

## Requirements

- `gh` on PATH, signed in as you (`gh auth login`).
- [Harvest](../bb-plugin-harvest), optionally, for the banner's timer.

The banner, the Pull requests and Reviews pages, and the Dashboard read one
shared record per pull request, and the banner, the Issues and Milestones
pages, and the Dashboard read one shared record per issue. The banner calls
`gh` only for a record over 6 minutes old, or, at most once a minute, when bb's
PR status reports a newer push or different checks than the record holds. The Pull requests, Reviews, and
Issues pages each sweep every 5 minutes and on **Refresh**, with one GitHub
search plus about one query per repository. The Pull requests sweep reads
the review threads, including the unanswered comments' text, in one more
GraphQL call per hundred pull requests, at about two points each. The Milestones page makes one
GraphQL call per repository every 30 minutes, including the Dashboard's, and
the Dashboard's mirror syncs when the page opens and is over 30 minutes old.

Notes, holds, and seen comment counts stay until you clear them, and a
thread's links go when it is archived. A pull request or issue on no page's list
is deleted a day after it was last fetched. The Dashboard's first sync backfills
two years, and after each sync it deletes the closed pull requests and issues
GitHub last updated longer ago than its keep history setting (2 years by default, 0 to
keep everything), with their reviews and events. This makes no GitHub calls.
Once a quarter of the file and at least 32 MB is free, it is compacted.

## Related plugins

_As of December 3, 2026_

- **GitHub PR Status** (`github-pr-status`), bundled with bb, looks up each
  thread's pull request. The banner reads it rather than asking GitHub again.
- **[GitHub](https://getbb.app/marketplace/github)** (`github`) browses issues
  and pull requests and sends them to agents. GH Context lists only the ones
  that need you and links each to its threads.
- **[Code Review](https://getbb.app/marketplace/code-review)**
  (`code-review`) lists review requests and turns an agent's review into
  comments you edit. The Reviews page orders requests and starts the threads,
  and leaves the review to your own skill.
- **[GitHub Folder](https://getbb.app/marketplace/github-folder)**
  (`github-folder`) and
  **[GitHub PR Dashboard](https://getbb.app/marketplace/bb-github-pr-dashboard)**
  (`bb-github-pr-dashboard`) list the pull requests that need you, as a
  sidebar folder or one tab. GH Context splits them into your own and your
  review requests, and adds issues and milestones.
- **[Thread PR Manager](https://getbb.app/marketplace/thread-prs)**
  (`thread-prs`) shows a thread's pull requests beside the composer, across
  its child threads. GH Context's banner covers one thread and its issues.
- **[GitHub Projects Board](https://getbb.app/marketplace/gh-projects-board)**
  (`gh-projects-board`) shows a Projects board's columns. The Issues page
  reads the same Status field, but only for issues assigned to you.

## Develop

```sh
npm install
npx tsc --noEmit -p tsconfig.json
npm test
node ../scripts/link-workspace-deps.mjs && bb plugin build . && bb plugin reload gh-context
```
