# bb-plugins

Plugins for [bb](https://getbb.app), the agentic IDE.

> bb's secret power is that it's nailed the ergonomics of authoring
> customizations (inline agents and plugin architecture). You can modify bb
> just as easily as modifying whatever codebase you're working in!
>
> From [bb is the bee's knees](https://danielbachhuber.com/bb-is-the-bees-knees/)

## ⚠️ This repository is public

Nothing here may contain a credential, a real private repository or project
name, or any content copied out of a thread. Anything personal is a plugin
setting held in `~/.bb`, never a constant in the source. Test fixtures use
invented names (`acme/widgets`, `octocat`, `Acme Board`) for the same reason.

Nothing under `~/.bb` belongs in this repository either: plugin settings,
secrets, HTTP tokens, and `data.db` all live there and all stay there.

## The plugins

### Published plugins

These are in the bb-community marketplace, released from a `<id>/vX.Y.Z` tag.
Move a plugin here when it is first published.

#### Automation Palette

[View in the marketplace](https://getbb.app/marketplace/automation-palette)

Run any bb automation from the quick palette, without opening the Automations page.

Source: [`bb-plugin-automation-palette`](bb-plugin-automation-palette)

![bb's quick palette searching for automation, listing a Run automation row for each automation with its project](https://raw.githubusercontent.com/danielbachhuber/bb-plugins-screenshots/main/automation-palette/quick-palette--with-the-plugin.png)

#### Diff Viewed Enhanced

[View in the marketplace](https://getbb.app/marketplace/diff-viewed)

Counts the files you've checked Viewed in bb's changes panel, syncs them with GitHub, and keeps them folded when you expand all.

Source: [`bb-plugin-diff-viewed`](bb-plugin-diff-viewed)

![The changes panel with bb's Viewed checkbox on each file and 3/6 viewed at the top, the viewed files folded away](https://raw.githubusercontent.com/danielbachhuber/bb-plugins-screenshots/main/diff-viewed/changes-panel--viewed.png)

#### Impromptu UI

[View in the marketplace](https://getbb.app/marketplace/impromptu-ui)

Turns your agent's walls of text into interfaces you can click.

Source: [`bb-plugin-impromptu-ui`](bb-plugin-impromptu-ui)

![A milestone triage shown above a thread's composer, with each issue's evidence, drafted comment, and Post and close button beside the chat](https://raw.githubusercontent.com/danielbachhuber/bb-plugins-screenshots/main/impromptu-ui/thread--triage.png)

#### Markdown Editor

[View in the marketplace](https://getbb.app/marketplace/markdown-editor)

Edit markdown files in the tab bb opens them in, preview the result, and save with Cmd+S without overwriting an agent's edits.

Source: [`bb-plugin-markdown-editor`](bb-plugin-markdown-editor)

![A markdown file open in bb's Raw view with unsaved changes, and Discard and Save buttons](https://raw.githubusercontent.com/danielbachhuber/bb-plugins-screenshots/main/markdown-editor/tab--raw-with-unsaved-changes.png)

#### Super Diff

[View in the marketplace](https://getbb.app/marketplace/super-diff)

Group a thread's diff in the Diff tab: by your project's rules as soon as it opens, or by concern with notes when you ask.

Source: [`bb-plugin-super-diff`](bb-plugin-super-diff)

![A Super Diff listing six concerns with viewed counts, the first concern's explanation and file list, and a note under a changed line in its diff](https://raw.githubusercontent.com/danielbachhuber/bb-plugins-screenshots/main/super-diff/super-diff--overview.png)

#### Tokenomics

[View in the marketplace](https://getbb.app/marketplace/tokenomics)

See what threads cost in tokens and time, each thread's goal, turns against forecasts, if limits last, and where threads waste tokens.

Source: [`bb-plugin-tokenomics`](bb-plugin-tokenomics)

![Tokenomics' title bar button open over a thread, showing the session's token use and when it is on pace to run out](bb-plugin-tokenomics/screenshots/page--window-with-limits.png)

### Unpublished plugins

These are installed from this checkout only, not from the marketplace.

| Directory | bb id | What it does |
| --- | --- | --- |
| `bb-plugin-dev-bar` | `dev-bar` | A status bar that starts, stops, and restarts a checkout's dev services, and stops them when its last thread is archived or deleted. |
| `bb-plugin-diff-comment` | `diff-comment` | Leave review comments on a thread's diff and ask the agent about each one, with the pull request's review comments on the same lines. |
| `bb-plugin-gh-context` | `gh-context` | Each thread's pull request and issues above the composer, and pages for pull requests, reviews, issues, milestones, and a team dashboard. |
| `bb-plugin-hacks` | `hacks` | Local patches to bb's own UI, each one standing in for a fix that has not landed upstream yet. Currently: remembers the changes panel's stacked/split view mode and line-wrap toggle across reloads, remembers each thread's range (such as Uncommitted changes) when you switch away and back, opens the unread files bb folds away in a large diff, adds a button to each sidebar project that opens its checkout in your editor, shows whether each project's checkout is behind origin and pulls it on click, then runs its sync script, starts diff, markdown, and plain-text code blocks in chat wrapped, shows an image file's new contents when it changes on disk, and adds a Close all tabs button to the side panel. |
| `bb-plugin-harvest` | `harvest` | Connects bb to Harvest so other plugins can start and stop timers on GitHub issues and pull requests. |
| `bb-plugin-now` | `now` | One list of what needs doing now, from Todoist and your Gmail inbox, with GitHub notifications gathered per pull request or issue, showing each pull request's reviewers, and Google Docs comments per document. Overdue tasks, and mail left in the inbox more than a day, are tinted red and say how late they are. A square per row above the list shows how Now splits into urgent (overdue tasks and Todoist's Inbox), unread email, today, your own items and email to you, requests of you, what can be archived, and what is minor, and pressing a run shows only its rows. Todoist descriptions render as Markdown, with open subtasks listed beneath. Complete, rename, describe, reschedule, postpone, reprioritize, move, or delete tasks, read an email in full beside the list, open an email or GitHub comment the snippet cut short in full, archive, snooze, or mark email read, answer calendar invitations, accept a new time a guest proposes for your event, reply on GitHub, merge your own pull requests, and start a thread from any row. Clicking the sync time shows the past hour's calls to Todoist, Gmail, Calendar, and GitHub, sync by sync. A box in bb's sidebar, on every page, counts the week's priorities with a ring for those done, and opens to the priorities Weekly Review writes in from your journal, to check off or start a thread from. Its icon in bb's navigation shows the urgent count in red, or the due-today count in amber. |
| `bb-plugin-plugin-shelf` | `plugin-shelf` | Lists the plugins in your bb-plugins checkout as published and current, published with commits not yet released (with those commits), or personal, with each published plugin's install count, on a My plugins page in bb's Plugins screen, with a button on each to start a thread on it and one to publish an update where one is due. |
| `bb-plugin-presentations` | `presentations` | Give a talk from a bb thread: the agent writes the slides as numbered markdown files, and a Present button shows them beside the chat with each file listed for editing, a full-screen mode, and a separate window for the projector, styled by the deck's own `style.css` when it has one. |
| `bb-plugin-thread-commander` | `thread-commander` | Every thread on one page as a lane of its goal's stops, most recent activity first, with the selected thread's chat beside it. |
| `bb-plugin-weekly-review` | `weekly-review` | One page of what you actually did this week, gathered at 7am and 1pm on weekdays, sorted into workstreams by rules you refine, and set against the priorities in last week's entry, to write the journal entry from. It sends those priorities to the Now page, with each one's hours, and shows which you checked off there. A skill writes up the work of any thread as a journal entry in the same format, and adds it to the doc once you have edited and accepted it. Another drafts last month's wins from the journal into your wins doc. |

### Retired plugins

A plugin whose `package.json` sets `"bbPlugins": {"status": "retired"}` is
kept for reference only. It is not in the marketplace, and `setup.sh` and
`sync.sh` leave it out of bb; `sync.sh` says so when bb still has one
installed. `"ignored"` skips a plugin the same way, for one that should not
be installed on every machine yet.

| Directory | What it was |
| --- | --- |
| `bb-plugin-pr-sweep` | Listed the open pull requests you authored, with flags for what needs you, notes, and dismissals for failing checks. Moved into GH Context as its Pull requests page. |
| `bb-plugin-review-sweep` | Listed the open pull requests waiting on a review from you, with notes, snoozes, and Batch. Moved into GH Context as its Reviews page. |
| `bb-plugin-contributor-dashboard` | Charted how people contribute to one GitHub repository from a local mirror, with person and team pages, and `bb contributor-dashboard activity` for agents. Moved into GH Context as its Dashboard page and `bb gh-context dashboard activity`. |
| `bb-plugin-issue-sweep` | Listed the open GitHub issues assigned to you, by what needs you and by board status, with notes and holds, and moved them on the board as threads started and pull requests opened. Moved into GH Context as its Issues page. |
| `bb-plugin-milestone-sweep` | Every open GitHub milestone in the repositories checked out here, with each milestone's issues by where they stand. Moved into GH Context as its Milestones page. |
| `bb-plugin-new-issue` | Drafted a GitHub issue from a few lines of notes, in a thread that ran the draft-issue-description skill. Not in active use. |
| `bb-plugin-super-diff-v1` | The first Super Diff: an agent grouped a branch's hunks into concerns, with a checkmark per hunk and test changes shown as Gherkin scenarios. Replaced by `bb-plugin-super-diff`. |
| `bb-plugin-thread-overview` | A band under each thread's header saying what the thread is for, what has been done so far, and which step it is on, written by the agent as it works and edited by you in place. Deprecated for now. |
| `bb-plugin-thread-todos` | Forwarded bb todo and the todo tools to Thread Overview for threads started before it replaced this plugin. Deprecated for now, along with Thread Overview. |

`gh-shared` is not a plugin. It is the `gh` runner and project matching that
the three sweeps share, pulled in as a `file:` dependency and bundled at build
time, so an edit there needs all three rebuilt. The sweeps deliberately do not
share their classifiers or fetch strategies: those genuinely differ, and an
earlier attempt to merge the three into one plugin was reverted.

`component-library` is not a plugin either. It holds UI that several plugins
draw the same way, such as the sync status in a page's title bar, with a
story for each state and a section in its README on how each piece is used.
Plugins install it as `@danielbachhuber/bb-plugin-component-library` rather
than keeping their own copies, so an edit there needs every plugin that uses it
rebuilt. It is published to npm, because a plugin installed from the
marketplace cannot reach a sibling directory's dependencies; in this checkout
npm links the local copy.

`bb-plugin-harvest` is also a `file:` dependency of GH Context, which uses
its timer components to draw a clock on each row.

`bb-plugin-gh-context` holds the one record of which threads belong to which
issues and pull requests, and its Pull requests, Reviews, and Issues pages use
it directly. Its Milestones page reads milestones for every repository checked
out here, and its Dashboard page charts one repository from a local mirror.

## Setting up

`.bb/plugins.json` indexes the plugin directories so one checkout can serve
them all. `setup.sh` installs every one of them:

```sh
./setup.sh
```

bb loads them as `path:` sources pointing straight at the directories here, so
an edit is live after a rebuild. `sync.sh` does that rebuild for whatever has
drifted:

```sh
./sync.sh --check   # report what is stale, change nothing
./sync.sh           # install, typecheck, build, and reload it
```

`sync.sh --check` is fast and offline, which makes it suitable for a
`post-merge` hook.

`sync.sh` builds with the Node version in `.nvmrc`, loading it through nvm, and
stops if that version is not installed. Different npm versions write
`package-lock.json` differently, so building with another Node leaves the
lockfile modified. It installs a plugin that bb has not seen yet, so one that
arrives in a pull is enabled on the next run. To keep one off a machine, run
`bb plugin disable <id>`: `sync.sh` leaves a disabled plugin disabled. It also
removes a plugin that has been deleted from `origin/main`, along with that
plugin's settings and secrets. A plugin that is only missing from the current
branch stays installed.

Each machine keeps this checkout current with the "Update projects" automation
in `danielbachhuber/dotfiles` (`bb/automations/update-projects.sh`). It
fast-forwards `main` from `origin` and runs `sync.sh` when `sync.sh --check`
reports drift. A checkout on another branch or with uncommitted changes is left
alone.

## Automations

`scripts/` also holds scripts meant to run as scheduled bb automations:

| Script | What it does | Suggested schedule |
| --- | --- | --- |
| `worktree-cleanup.sh` | Removes git worktrees whose pull request is merged or closed and that pass every safety check, and opens a bb thread in each project for the stale ones it isn't sure about | Weekly |

The comment at the top of each script lists its rules and the settings it reads
from the environment.

### Installing one

Run the script by hand first. Without `--apply`, `worktree-cleanup.sh` is a dry
run: it prints what it would remove and what it would ask about, and changes
nothing.

```sh
./scripts/worktree-cleanup.sh
```

Then create the automation from the root of this checkout. bb runs a copy of
the script it stores when the automation is created, so give it a one-line
script that runs the file in this checkout instead:

```sh
bb automation create \
  --project <project-id> \
  --name "Worktree cleanup" \
  --cron "0 9 * * 1" --timezone America/Los_Angeles \
  --interpreter bash \
  --script "exec bash '$PWD/scripts/worktree-cleanup.sh' --apply" \
  --timeout 15m
```

`$PWD` expands when you run the command, so the stored line holds this
checkout's absolute path. `bb project list --include-personal --json` lists
project ids. Pass settings such as `WORKTREE_CLEANUP_ROOTS` with
`--env-json '{"WORKTREE_CLEANUP_ROOTS":"/path/one /path/two"}'`. A cleanup run
across a few hundred worktrees takes about five minutes, and the timeout can't
go above 15 minutes.

Check the first run with `bb automation run <automation-id> --project
<project-id>`, then `bb automation runs <automation-id> --project <project-id>`.

### Updating one

Because the automation runs the file in this checkout, a change to the script
takes effect on the next run once it is on this checkout's `main`. The "Update
projects" automation pulls `main` on each machine, so there is nothing to
redeploy.

To change the schedule, the timeout, or the settings, update the automation
itself. Omitted flags keep their values:

```sh
bb automation update <automation-id> --project <project-id> --cron "0 9 * * 1,4" --timezone America/Los_Angeles
bb automation update <automation-id> --project <project-id> --env-json '{"GRACE_DAYS":"14"}'
```

Give `--env-json` every setting you want, not only the one that changed.

`bb automation pause` and `bb automation resume` stop and restart one without
losing its settings, and `bb automation delete <automation-id> --project
<project-id> --yes` removes it.

## Working on one plugin

```sh
cd bb-plugin-<name>
npm install                           # installs every workspace, from the root
npx tsc --noEmit -p tsconfig.json
npm test
node ../scripts/link-workspace-deps.mjs && bb plugin build . && bb plugin reload <id>
```

`tsc --noEmit` is what catches a plugin that no longer fits a shared library it
links, a failure that otherwise reaches the panel as a runtime
"is not a function".

## Stories

Plugin UI can be worked on in [Ladle](https://ladle.dev), the story viewer bb
uses for its own components, without building or reloading a plugin:

```sh
npm run storybook          # http://localhost:61000
npm run storybook:build    # static build in build/
```

Stories are `*.stories.tsx` files in any plugin directory. They render inside
bb's own story wrapper, with bb's stylesheet and theme toggle, and can import
bb's components through `@bb-app/...` to show a plugin's UI beside the part of
bb it sits next to.

That requires a bb checkout with its dependencies installed. The scripts look
for it at `~/projects/bb`; set `BB_SOURCE_DIR` in `.env` (see `.env.example`)
if it is somewhere else. They run the Ladle, Vite, and Tailwind bb already has
installed, and a checkout whose `node_modules` is older than its source fails
on whichever package it is missing. Run `pnpm install` in bb when that happens.

`npm run screenshots` captures the stories outside an `explore/` directory in
the light theme and commits the
images to a separate checkout of `bb-plugins-screenshots`, so there is a
visual history of each plugin without images in this repository's history.
It also writes that repository's READMEs: a table of the plugins, and a page
per plugin with its description and every story, captioned with the comment
above the story. It lists the files that changed without committing them;
`npm run screenshots:commit` commits and pushes them once you have checked
them for anything private. `npm run screenshots:isolated` does the same in a
temporary build directory and a new worktree of that checkout, so threads
capturing at the same time do not collide, and prints the commit command for
that worktree. Both capture up to ten stories at once, leaving two CPU cores
free; set `SCREENSHOTS_CONCURRENCY` to change the number. Add `-- --explore`
to include the `explore/` stories, for when you want pictures of design
options; those images are not meant to be committed. A plugin is captured
when it is released, with `-- --plugin <name>`, such as `-- --plugin tokenomics`
or `-- --plugin bb-plugin-tokenomics`. That captures only the plugin's stories
that import a file changed since the bb-plugins commit the plugin was last
captured from, and rewrites only its README and its row in the root README,
leaving other plugins for their own releases. Repeat it to name several, and
add `-- --all` to capture every story. It
needs `npm install`, which installs Playwright with everything else, and that checkout at
`../bb-plugins-screenshots` or at `BB_PLUGINS_SCREENSHOTS_DIR` in `.env`.

To photograph a few stories, such as design options in `explore/`, without
building or touching that checkout:

```sh
npm run screenshots -- --story 'gh-context--pr-list--*' --out /tmp/options [--theme dark]
```

`--story` takes a story id or a glob over ids and can be repeated. Each image
is written to `<out>/<story id>.png`. It uses a running `npm run storybook`
server for this checkout, or starts one for the run, so it takes seconds
rather than a build. A story that throws, or that Vite cannot load, stops the
run at once with the error and a non-zero exit.

## License

MIT. See [LICENSE](LICENSE). Each plugin carries its own copy of the file.
