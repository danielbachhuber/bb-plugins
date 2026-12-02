# @danielb/gh-shared

The GitHub code that GH Context, Diff Comment, and Diff Viewed share.
Consumed as a local `file:` dependency.

## What is in here, and why only this

GH Context's pages look alike and encode different rules, so this package
holds only the parts that are the same everywhere, and nothing else:

- **`gh`** — `createGhRunner`, `GhUnavailableError`, `REPO_SLUG_PATTERN`,
  `readGitRemoteUrls`. The one place any plugin spawns a process, and the slug
  validation that keeps a repository name from reaching a shell. Each GH
  Context page keeps its own fetching: pull requests fan out per repository,
  reviews run one GraphQL search, issues run a different one.
- **`stacks`**, served from the `gh` path — `fetchStacks`, one GraphQL call
  reading every open pull request in the swept repositories with its place in
  its stack on GitHub, and the pure `parseStacks` that reads the answer. GH Context's Pull requests and Reviews pages both draw the result as a
  chip. It is re-exported from `gh` rather than given a subpath of its own
  because bb caches a package's exports map for as long as its server runs.
- **`usage`**, served from the `gh` path — `createSyncUsage`, which runs a
  sweep through a counting runner and reads the account's GraphQL budget
  before and after it, so the sweep's points can be shown in the sync status.
  `pointsBetween` matches the readings, since GitHub answers from two counters
  with different windows. The three sweeps use it.
- **`projects`** — matching a repository to a bb project by its git remotes,
  and `buildRepoFilter`, which turns that matching into the sweep scope.
  `toProjectCandidates` reads every remote out of a project's checkout rather
  than trusting the single `gitRemoteUrl` bb recorded, which is the fork on a
  fork-and-upstream checkout and so never matches the repository the pull
  requests are against. bb's
  project list is per-installation, so "has a project here" is what separates
  the computer a repository is checked out on from every other one. Each GH Context
  page applies the filter where its own fetching allows: Pull requests and
  Issues before the per-repository fan-out, Reviews to the rows of its single
  search.
- **`git`**, served from the `projects` path — what a thread started for a
  pull request needs from the checkout first: `fetchPullRequest` fetches its
  base branch and head from the remote for its repository and returns
  `<remote>/<base>` as the thread's merge base, `updateLocalBranch` moves a
  stale local branch to the head when that loses no commits, and
  `withWorktreeBase` points a new default worktree at the base. GH Context's
  Pull requests and Reviews pages use them so a thread's diff matches the pull request's.
- **`bots`** and **`feedback`**, both served from the `gh` path for the same
  reason as `stacks`. `isBotLogin` matches the logins whose comments are not a
  question waiting on anyone. `fetchFeedback` reads what people left on one
  pull request in one GraphQL call: reviews, inline threads, and general
  comments, in reading order, bots left out, each body the Markdown it was
  written in. The Pull requests page leaves your own out
  too, since on your own pull request they are not feedback for you; the
  Reviews page passes `includeViewer`, since on one you are reviewing they are
  half the conversation. Both draw the result with `sweep-ui/feedback`, and the
  Issues page draws an issue's comments with it too, read with `feedbackPerson` and
  `commentMarkdown` from the same file.

- **`checks`**, served from the `gh` path for the same reason as `stacks`.
  `checkEntries` reads a pull request's checks into one entry per check, from
  its latest run, with its outcome, workflow, and details page. It takes
  either form GitHub returns: `gh`'s flat `statusCheckRollup` or a GraphQL
  `contexts` node. `countChecks` counts the entries by outcome. GitHub's own
  counts include every run, so a check a newer push cancelled and a re-run
  passed would count as cancelled. A check is its workflow and name together,
  and a cancelled check is also left out when a newer run of its workflow ran
  on the same commit, since a matrix job cancelled before it expanded has no
  successor of the same name. GH Context's banner and its Pull requests and
  Reviews pages all count from these, and draw the entries with the component library's
  Checks menu.

Deliberately **not** here: the classifiers, the row types, or the stores. They
look alike and encode different rules; sharing them would couple things that
have already drifted apart once.

## Using it

```json
{ "dependencies": { "@danielb/gh-shared": "file:../gh-shared" } }
```

The code is bundled into each plugin at build time, not resolved at runtime.
So a change here reaches a plugin only when that plugin is rebuilt:

```sh
for p in bb-plugin-gh-context bb-plugin-diff-comment bb-plugin-diff-viewed; do
  (cd $p && node ../scripts/link-workspace-deps.mjs && bb plugin build . && bb plugin reload ${p#bb-plugin-})
done
```

Until then the plugins run different vintages of this library, which is the
main cost of sharing it this way.
