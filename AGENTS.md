# AGENTS.md

Plugins for [bb](https://getbb.app). Each top-level directory is its own npm
package; `.bb/plugins.json` indexes the ones that are plugins.

## Dependencies are npm workspaces

Every plugin and shared library is a workspace of the root `package.json`.
They share one `package-lock.json` and one `node_modules` at the root, and
`npm install` anywhere in the checkout installs all of them. Shared libraries
(`gh-shared`, `sweep-ui`, `bb-plugin-harvest`) stay `file:../<dir>`
dependencies, and npm links them in place rather than copying them. The
component library is the exception, below.

- The root lists the workspaces by name, because Dependabot does not expand a
  glob such as `bb-plugin-*`. Add a new plugin's directory to that list and
  run `npm install` at the root, rather than keeping the lockfile
  `bb plugin new` gives it. CI fails while a package is missing from the list.
- Keep a dependency that several packages share at one version range across
  all of them, so npm installs it once. Dependabot updates them together.
- Leave `@get-bb/plugin-sdk` and the Radix, `sonner`, `vaul`, `clsx`,
  `tailwind-merge`, `class-variance-authority`, and `@pierre/diffs` pins as
  `bb plugin types` sets them. The SDK pin goes with the plugin's
  `engines.bbPluginSdk`, and the others match what bb provides at runtime, so
  each plugin keeps its own and npm nests a copy where they differ.
- Put `allowScripts` in the root `package.json`. npm ignores it in a
  workspace.
- The root's postinstall links each `file:` dependency, and each dependency on
  another workspace by name, into the workspace's own `node_modules` too,
  because bb's build reads a library's `bb.pluginTailwindContent` only from
  there. Without it a plugin builds, but
  the shared library's Tailwind classes are missing from its panel. Another
  thread's `npm install` can remove the links at any time, so the build
  command below runs `scripts/link-workspace-deps.mjs` first, and `sync.sh`
  does the same before each build. `node scripts/link-workspace-deps.mjs
  --check` lists the links that are missing.

## A marketplace plugin installs without the rest of the checkout

bb installs a marketplace plugin by cloning this repository and running
`npm install --prefix <plugin dir> --omit=dev --ignore-scripts` there, then
building it from source. Nothing is installed at the root or beside a
`file:../` sibling, so the sibling's own imports fail to resolve, and
devDependencies are missing. A plugin that builds here can fail for everyone
else.

- A plugin in the marketplace uses no `file:` dependency. It depends on the
  component library as `@danielbachhuber/bb-plugin-component-library`, which
  is published to npm. In this checkout npm still links the local
  `component-library/`, so a plugin can use an entry, or a change to one,
  that npm does not have yet. `node scripts/check-component-library.mjs <id>`
  lists them, and the `publish-plugin-update` skill runs it before bumping
  the version. The library's README covers publishing a new version.
- The app never imports a value from a file that imports `@get-bb/plugin-sdk`'s
  root entry, such as an RPC contract. The SDK is a devDependency, so the
  build cannot find it. Import types from the contract, and keep constants
  the app needs in a separate file.
- Pushing a `<plugin>/vX.Y.Z` tag runs `.githooks/pre-push`, which installs
  the tagged commit the way bb does and stops the push if it fails.
  `setup.sh` turns the hook on (`git config core.hooksPath .githooks`). Do not
  skip it with `--no-verify`; fix the plugin instead.
- To check before tagging, run `node scripts/check-installable.mjs <id>`, or
  `--published` for every plugin with a release tag. With neither, it checks
  every plugin, and the ones not in the marketplace still use `file:`
  dependencies and fail.

## This repository is public

`danielbachhuber/bb-plugins` is public. Before you write a line of it, this is
the rule that outranks the rest:

- **No credentials.** No tokens, keys, or anything read out of `~/.bb`.
- **No real repository, project, board, team, or person names.** Not in source,
  not in comments, not in tests, not in README prose. A private repo name once
  reached this code inside an explanatory comment, which is exactly how it
  happens: the comment was about why a column wraps, and the example it reached
  for was the real thing on screen.
- **No content copied out of a thread.**

Fixtures use invented names: `acme/widgets`, `acme/gadgets`, `octocat`,
`hubber`, `Acme Board`. Reuse those rather than inventing new ones.

Scan the staged diff before committing. `git diff --cached` and read it, rather
than trusting that you did not type anything private.

## Push after you commit

A commit stays local until it is pushed, so work that looks finished in this
checkout is still invisible everywhere else. Threads work in this checkout on
`main`, with no branches, worktrees, or pull requests unless the user asks for
a worktree, and commit at the end of each round of work. Push in the same step
as the commit rather than leaving the commit sitting here.

Commit one logical change at a time rather than one commit at the end.

## Build and reload after you commit

bb runs each plugin from its `dist/`, not its source. The plugins are
installed as `path:` sources pointing at this checkout, so a committed change
does nothing in bb until it is built. After every commit that touches a
plugin's code, build and reload it:

```sh
# from the plugin's directory
node ../scripts/link-workspace-deps.mjs && bb plugin build . && bb plugin reload <id>
```

`./sync.sh` does the same for every plugin whose `dist/` has drifted from its
source, and `./sync.sh --check` lists them without changing anything. A prompt
fix in Review Sweep was once committed and pushed, then the next review thread
was spawned with the old prompt, because the running build was a day older
than the commit.

To take a plugin out of bb without deleting it, set `"bbPlugins": {"status":
"retired"}` in its `package.json`, or `"ignored"` for one that should not be
installed on every machine yet. `setup.sh` and `sync.sh` skip it, and `sync.sh`
reports a retired plugin bb still has installed. CI stops testing a retired
plugin, so a live plugin can change code it used to share. Remove it from
`.bb/plugins.json` too, and move its row in the root README to Retired plugins.

## Commit only your own work

Several agents work in this one checkout on `main` at the same time, so the
working tree holds changes that are not yours: another thread's half-finished
feature, a scratch story, a README edit in progress. Committing one of them
publishes someone else's work under your message, and once it is pushed the
history cannot be changed to take it back. A sidebar count change once pushed
another thread's unfinished Postpone feature this way, because it was staged
with `git add bb-plugin-now` instead of by file.

- Run `git status` before you stage, and account for every changed file.
  One you did not edit belongs to someone else, even inside your plugin's
  directory.
- Stage the files you changed by name. Never `git add -A`, `git add .`, or a
  whole directory.
- Read `git diff --cached --stat` before committing, and unstage anything
  you do not recognise.
- Commit with `git commit -- <paths>`, naming the files. The index is shared
  too, so a plain `git commit` also takes whatever another thread has staged,
  however carefully you staged your own. A hover fix once pushed four of
  another thread's files this way, minutes before that thread committed the
  rest of its change.
- The same goes for screenshots. A capture photographs every story affected
  by changes in this checkout, including another thread's commits and
  uncommitted changes. Run it with `-- --plugin <name>`, as a release does,
  and it photographs and rewrites only that plugin's images and README.

## Screenshot a plugin's stories when you release it

Every story is photographed into a separate repository,
`danielbachhuber/bb-plugins-screenshots`, so the history of how each plugin
looks lives there instead of bloating this one. A plugin is photographed when
it is released, not after each commit. The `publish-plugin-update` skill
captures it after checking the checkout and before bumping the version, so the
release commit has the README images the capture copies:

```sh
npm run screenshots:isolated -- --plugin <name>   # build, capture, list the images that changed
# after reading them, the commit command it prints:
BB_PLUGINS_SCREENSHOTS_DIR=<worktree> npm run screenshots:commit
```

Between releases, look at a story in `npm run storybook`, or photograph it
into `/tmp` with `--story`, as the Stories section below describes. Neither
touches the screenshots repository.

Use the isolated run, because other threads capture at the same time. Plain
`npm run screenshots` builds into `build/` and captures into the shared
screenshots checkout, so two runs at once delete each other's build and mix
their images in one working tree. The isolated run builds into a temporary
directory and captures into a new git worktree of the screenshots checkout,
made from `origin/main`. Committing from that worktree rebases onto
`origin/main`, pushes, and removes the worktree. A run that finds no changes,
or fails, removes it too.

With `--plugin`, the capture photographs only the plugin's stories that import
a file changed since the bb-plugins commit that plugin was last captured from,
following imports through the shared packages each plugin links, and leaves
the other images as they are. So a change to a shared component shows up in
each plugin's images at that plugin's next release. A change to the capture's
own setup (`.ladle/`, `scripts/ladle.mjs`, `scripts/screenshots.mjs`, the root
`package.json` or lockfile, `.nvmrc`) photographs every story of the plugin,
and so does `-- --all`. Use `--all` after updating the bb checkout, whose
components every story renders and whose changes the capture cannot see. When
nothing looks different, the capture says so and there is nothing to commit.

A plugin with no `<name>/v*` tag has no releases, so its captures fall behind
unless someone asks for one. After a round of work on such a plugin, run:

```sh
node scripts/screenshots-due.mjs <name>
```

It prints a line when the plugin's last capture is at least 7 days old and a
commit has changed its directory since, or when it has stories and no capture
yet, and nothing otherwise. When it prints a line, suggest a capture with an
Impromptu UI card rather than running one: its title names the plugin, its
summary is the script's line, and its primary button sends a message asking
you to capture the plugin's screenshots with the commands above. Run the
capture only when the user presses it. Capture the same way when the plugin's
README changes, as the `write-plugin-docs` skill does, and capture the
component library's own stories (`--plugin component-library`) when you
publish it to npm.

The capture does not commit, because that repository is public too, and an
image can carry what a text scan of the diff misses. Read every image it
lists, with the same rule as the top of this file, while it is still only in
the working tree there. If one shows something private, throw the capture away
with the command it prints, fix the fixture here, and capture again. Nothing
reaches that repository's history until `screenshots:commit`, which commits
with a message naming this repository's commit and pushes. That repository's AGENTS.md says the same.

It expects that checkout at `../bb-plugins-screenshots`, or wherever
`BB_PLUGINS_SCREENSHOTS_DIR` in `.env` points. Clone it there on a new
machine. A story that throws stops the capture, so fix the story rather than
working around it.

Do not add a `screenshots/` directory to a plugin for design history. The
images a plugin's README embeds are the exception: they live in its
`screenshots/` directory, named as the capture names them, such as
`screenshots/page--header-open.png`, so the README and the marketplace listing
can use them. A capture copies each image a README links there from the
story's new image and lists the copies. Commit them here before the
release's version bump, so the tag includes them.

## Anything personal is a setting, never a constant

The board name, its status order, which statuses count, the repository list:
all plugin settings held in `~/.bb`, set with
`bb plugin config <id> set <key> <value>`. Node ids (project, field, option) are
resolved at runtime from the board's name and never written down.

If you are about to hardcode a value that is true only for one person, that is
the signal to add a setting instead.

## Nothing under `~/.bb` belongs here

Plugin settings, secrets, per-plugin HTTP tokens, and `data.db` all live there
and all stay there. Read from them when you are verifying behavior; never copy
from them into a file in this repository.

## Search the marketplace before starting a new plugin

Before running `bb plugin new`, check whether a plugin that does the same job
already exists:

```sh
bb plugin search <keywords>
```

That searches the plugins bundled with bb, the bb-community marketplace, and
any other marketplace added on this machine. Try a few phrasings of what the
plugin would do, not only the name you have in mind. Report what you find
before writing any code: a close match may be worth installing, extending, or
borrowing from instead of building from scratch.

Every plugin's README has a **Related plugins** section, whether or not the
plugin is listed in the marketplace. List each similar plugin, including the
ones bundled with bb, and say how this one is similar or different. The
`write-plugin-docs` skill covers the format. Search again when you change what
a plugin does, since the list of similar plugins changes too.

## Every package is MIT licensed

The repository is under the MIT license in the root `LICENSE`. Each plugin and
shared library carries its own copy of that file beside its `package.json`,
and `"license": "MIT"` in it, because bb installs a plugin from its own
directory and npm publishes the component library from its own. When you add a
package, copy `LICENSE` from the root and add the field, then run `npm install`
at the root so the lockfile records it. `scripts/ci.sh --list` fails while a
package is missing either one.

## Working on a plugin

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

`./sync.sh --check` reports which plugins have drifted from this checkout;
`./sync.sh` runs the sequence above for each of them.

For visual work, run `npm run storybook` at the root instead of rebuilding and
reloading after every change. It renders a plugin's stories with bb's own
stylesheet and components, and an edit to a component shows up without a
reload. The Stories section below covers what a story needs.

Run npm with the Node version in `.nvmrc` (`nvm use`). Another npm version
rewrites `package-lock.json`. A scheduled automation keeps each machine's
checkout current by pulling `main` and running `sync.sh`, and it skips a
checkout that has uncommitted changes. So a lockfile left modified on `main`
stops that machine from updating until someone notices.

## A feature is not shipped until the prose matches

Each plugin describes itself in these places, and a change to what it does
changes all of them in the same commit:

- `package.json`'s `bb.description`, one sentence under 140 characters, which
  is what bb shows in the plugin list and the marketplace
- `PLUGIN_OVERVIEW.md`, when the plugin has one, which the store page shows
  under that sentence
- the plugin's own `README.md`
- the root `README.md` table, whose "What it does" column is `bb.description`
  word for word

Follow the `write-plugin-docs` skill in `.agents/skills/`, linked from
`.claude/skills/`, for the shape and length of each. Editing the description and not the root table is the usual
way this goes wrong.

Leaving it for later does not work: the description is the only account of the
plugin that anyone outside this checkout reads, and a plugin whose description
is a release behind is advertising a feature set it no longer has. The pencil
the markdown editor puts on markdown files in the changes panel shipped while
all three still described a plugin that only opened files in tabs.

## Verify against live data, not just tests

Every real bug in these plugins passed its unit tests, because the tests
encoded the same wrong assumption the code did. Before believing a classifier,
pull the real payload, run the real parser over it, and read the plugin's own
database. Quote the real numbers when you report: "0 failing on the live PR" is
worth more than "the tests pass".

When a panel misbehaves, find the error before theorising. bb logs plugin RPC
failures where `bb plugin logs` does not show them:

```sh
grep -h "plugin:<id>" ~/.bb/logs/server*.log | tail -20
```

To call an RPC method directly, without the panel in between:

```sh
BASE=$(node -p "require(process.env.HOME+'/.bb/bb-app-runtime.json').serverUrl")
curl -s -X POST -H "content-type: application/json" -H "origin: $BASE" \
  -d 'null' "$BASE/api/v1/plugins/<id>/rpc/<method>"
```

## Time the real page when it works with real data

A story renders a few fixture rows on an otherwise empty page, and the tests
run in jsdom, which lays out nothing. Neither shows what a change costs on the
real page, with real data, inside bb's full window. Inline Show more passed
both, then took 8.5 seconds to open the Now page, because it measured each
row's text in a loop that made the browser lay out the whole window at every
step.

When a change touches a page that draws real data or makes API requests,
time it on the real page as well:

- Open the plugin's page in bb, at `<serverUrl>/plugins/<id>/<path>`, and time
  switching to it before and after the change. Report both numbers.
  Playwright with a `longtask` PerformanceObserver does this in a minute.
- Do not read layout (`offsetHeight`, `scrollHeight`,
  `getBoundingClientRect`) between DOM writes in a loop, or once per row on
  mount. Prefer CSS (`line-clamp`, floats, container queries). Where a size
  has to be read, read it in a ResizeObserver callback, which runs after
  layout has finished.
- A ResizeObserver whose callback changes the element's size keeps firing.
  Give the measured element a size that does not depend on what the callback
  changes.

## Count the API calls a screen makes

Each call to Gmail, GitHub, Todoist, or Calendar costs time and rate limit,
and runs again on every open, sync, and remount. Before adding one:

- Say when it runs (on open, on each sync, on click) and how many it makes per
  run, such as one per row or one per thread. Put that in the README where
  the feature is described.
- Read from what the plugin already has, such as the stored list or a payload
  already fetched, before asking the API again. Fetch on click rather than on
  render when the user may never need it, as Show more does.
- Batch or cap anything that scales with the number of rows, and share one
  in-flight request between callers.
- When verifying, count the calls rather than assuming them, for example from
  the plugin's log or a counter in the runner.

## Decide when a plugin's stored data is deleted

bb never deletes rows from a plugin's `data.db`, and keeps the file after the
plugin is uninstalled. A table that gains rows on every publish, sync, or turn
grows until someone notices. Impromptu UI's database once reached 200 MB,
almost all of it images from views whose threads had been archived for weeks.

When a plugin stores something, decide in the same change when it stops being
needed, and delete it then:

- Tie it to what it describes. Data about a thread can usually go once the
  thread is deleted, or has been archived for a while.
- Make the retention period a setting, with `0` to keep everything.
- Delete only when a lookup confirms the thing is gone. A failed request is
  not a missing thread.
- Store large blobs, such as images, only when they are needed, and delete
  them with the row they belong to.
- Deleting rows does not shrink the file. Run `VACUUM` once enough pages are
  free to be worth rewriting the file, as Impromptu UI's `reclaim()` does.
- Say in the README what is kept, for how long, and how many API calls the
  cleanup makes.

Data that only grows because the thing it mirrors grows, such as a list of
pull requests, still needs a limit, such as an age or a row count.

## Use bb's components before building your own

`@get-bb/plugin-sdk/app` exports bb's own version of most surfaces a plugin
needs. A hand-built copy looks different, behaves differently, and gets
replaced later. That has already happened once here.

| Instead of building | Use |
| --- | --- |
| A textarea plus a "Start thread" button | `experimental_NewThreadComposer` |
| A chat transcript or reply box | `ThreadChat` |
| A provider, model, or reasoning picker | `experimental_ProviderModelPicker` |
| A permission-mode dropdown | `experimental_PermissionModePicker` |
| A syntax highlighter or diff view | `experimental_SourceCode`, `experimental_Diff` |
| A markdown renderer | `Markdown` |
| A provider name lookup | `experimental_useProviders()` |

`NewThreadComposer` includes @-mentions, attachments, voice, the environment
and branch pickers, permission mode, saved drafts, and the project's
remembered defaults. A custom form has none of them. Its `onSubmit` returns a
`NewThreadRequest` whose fields match `threads.spawn`, so pass it through
unchanged and add only `title`, `sectionId`, `parentThreadId`, or
`visibility`.

Use a vendored shadcn component only for UI that bb does not provide.

## Pin the provider for threads a plugin spawns

Skills belong to one provider. A Claude Code skill in `~/.claude/skills/` is
invisible to a thread running on Codex, and that thread reports the skill as
missing and improvises the work instead, which is worse than failing.

So a spawned thread must not quietly inherit bb's default provider. Either pin
it with a setting, as pr-sweep's "Provider for spawned threads" does with a
`claude-code` default, or let the user choose and say in the UI which provider
the skill needs.

## Show a plugin only in its own threads

`threads.spawn` sets `originPluginId` on every thread a plugin starts. A
composer action, thread-header action, or message action should check it and
render nothing in other threads. Check it again in the handler, because what
the frontend draws is not an authorization check.

## Where code goes

- Plugin logic goes in a directory named for the plugin's domain (`sweep/`,
  `review/`, `todos/`), not `lib/`. The scaffold puts vendored shadcn support
  files in `lib/`, and mixing owned code in there makes it unclear which files
  are safe to regenerate.
- Keep a core with no network, filesystem, bb API, or model calls, so it can be
  tested alone, and put all I/O in one named module. Do not spend model tokens
  on work a pure function can do.
- Once the RPC contract has more than a few methods, move it to its own file
  that `app.tsx` imports as a type.

## Testing traps

The authoring reference covers the harness API. These are the problems it
does not mention:

- Call `cleanup()` in `afterEach`. Otherwise slots from earlier tests stay
  mounted and queries match twice.
- Radix `Select` copies its value into a hidden native `<select>`, so its text
  appears twice. Query the `combobox` role by its accessible name instead.
- Radix opens on `pointerdown`, which jsdom does not send. Assert which RPC
  fired for which id rather than trying to open the popup.

## Further reading

`bb-plugin-authoring`, which ships with bb, covers the plugin API surface,
the harness, and dependency placement. This file covers only the preferences
for this repository.

The bb source is checked out at `~/projects/bb`. When a question is about how
bb itself behaves (a UI element, a CLI command, the plugin SDK), read it there
rather than guessing from `bb guide` or the minified bundle inside `bb.app`.

## Stories

`npm run storybook` at the root serves every `*.stories.tsx` in the checkout
through bb's own Ladle, so a plugin's UI renders with bb's real stylesheet and
components. The root README covers the setup. What costs time:

- A story shows bb's look only if it renders through the wrapper: import bb
  components with `@bb-app/...` and bb's story helpers with `@bb-ladle/...`.
  A plugin's own `@/` imports resolve to that plugin's directory as usual.
- Stories render display components with fixture props. A component that
  calls `useRpc` reaches for a server a story does not have, so split the
  data loading from what it draws before writing the story.
- The capture photographs the whole 1400 by 900 page. For a small component,
  put `data-screenshot-frame` on a padded wrapper around it, and the capture
  photographs only that element.
- Editing a story file reloads the page; editing a component it imports
  updates in place.
- Stories that lay out design options to pick from go in the plugin's
  `explore/` directory, which git ignores. Move the chosen direction into a
  real story once it ships. The full capture skips these stories. To
  photograph them, for example to show the options side by side, run
  `npm run screenshots -- --story '<plugin>--<component>--*' --out /tmp/<dir>`
  (add `--theme dark` for the dark theme). It takes story ids or globs over
  them, writes `<story id>.png` into `--out`, uses a running
  `npm run storybook` server for this checkout or starts one for the run,
  and never touches the screenshots repository. A running server started
  before the `.ladle/` config last changed can answer "Story not found" for
  a story it lists, so the capture photographs any story it misses on a
  server started for the run, and leaves the running one alone. A story
  that throws, that Vite cannot load, or that no server finds stops it with
  the error. Do not write a one-off Playwright script for this.
- Fixtures follow the public-repository rule above: `acme/widgets`, never a
  real repository or PR. When a fixture copies the layout of a real screen,
  invent every field: titles, PR numbers, line counts, and ages as well as
  the names. Swapping the names and lightly rewording a real title still
  identifies the real pull request.
- The capture also writes a README for each plugin in the screenshots
  repository: the plugin's `bb.description`, then each story under a heading
  for its title's component, in the order the file declares them. The
  `/** ... */` comment directly above a story's export is its caption there,
  so write it for someone looking at the picture, and put a note meant only
  for this repository in a `//` comment above it instead.
