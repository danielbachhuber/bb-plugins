# Super Diff

Group a thread's diff in the Diff tab: by your project's rules as soon as it opens, or by concern with notes when you ask.

![A Super Diff of a 57-file rename: the row listing six concerns with how many of each one's files are viewed, then the first concern's heading, a line on what each of its files' change does, and one of its files with a note under line 19 explaining why the layout reads the currency itself](screenshots/super-diff--overview.png)

## Key features

### Groups as soon as the Diff tab opens

![The row under the Diff tab's picker with Super Diff selected, a Generate Super Diff button, and "3 groups by default rules", listing Code, Tests, and Docs with viewed counts, then the Code and Tests headings with their one-line explanations](screenshots/super-diff--grouped-by-rules.png)

Open a thread's **Diff** tab and its files are already in groups, before any agent has read them. Each project has its own rules for the groups, written once by the `super-diff-rules` skill and shared by every thread in the project. A project with no rules of its own uses the defaults: **Code**, **Tests**, **Stories and fixtures**, **Docs**, and **Config and CI**. Each group has a one-line explanation, bb's **Viewed** checkboxes, and **Mark N more viewed**.

### Concerns in place of the file list

Click **Generate Super Diff** for a closer reading. The thread's agent reads the diff and groups the changed files into concerns, each with a title and a short explanation, and the grouped list takes the place of bb's file list. The row above it lists every concern with how many of its files you have checked **Viewed**, and clicking one jumps to it. **Super Diff | Original** switches back to bb's own list at any time.

Opening a thread that already has a Super Diff shows its concerns, explanations, and annotations straight away, with grey lines where each file's diff will go. Its counts run up from zero the first time it shows on the page, and the diffs fill in a few at a time so the panel stays responsive.

### What each file's change does

![Concern 5, "Tests and demos follow the rename", with 1 of 5 viewed, its explanation, and its files each followed by a line on what changed, the last two folded into "and 2 more files"](screenshots/super-diff--concern-file-list.png)

Under each concern's explanation is a list of its files, each with one line on what its change does. Files that change the same mechanical way, such as an import rename, share a line. Clicking a file scrolls to its card, which has bb's **Viewed** checkbox and keeps the same marks as bb's own list. **Mark 4 more viewed**, after a section's count, checks every file in the section at once and folds them, which suits Generated files. Once every file is viewed, the link reads **Clear** and unchecks them all.

### Notes under the lines that need them

![A note under the removed line 19, in the red half of the diff, titled "The hook read the provider, which is not mounted yet" and marked "you asked"](screenshots/super-diff--removed-line-note.png)

The agent writes a note for each line a reviewer might misread, and the note sits in the diff under that line, removed lines included. Each concern lists its notes, and clicking one jumps to it. To ask about any other line, hover it and click the sparkle beside its line number, **Explain this line**. A hidden side chat of the thread writes the note, so the thread's agent is not interrupted.

### Markdown files rendered

A markdown file's card has a **Diff | Preview** switch beside its line counts. **Preview** shows the file as bb renders markdown, with its relative links and images resolved from the workspace. It reads the file once, through bb's git plugin, when you switch to it. Notes stay on **Diff**, since each one sits under a line.

### A warning when the diff moves on

![The row tinted amber with "Out of date · 2 files added, 2 files changed" and a Regenerate button, and concern 1 marked "2 changed"](screenshots/super-diff--out-of-date.png)

When files join the diff or are edited after the Super Diff was written, the row turns amber and offers **Regenerate**. New files show under **Not yet grouped**, and an edited file is marked **changed** in its concern.

## For agents

The `super-diff` skill tells agents to run `bb super-diff read` and follow the guide it prints. An agent can also write a Super Diff at the end of its own work, without anyone pressing Generate.

```sh
bb super-diff read                  # the guide, every changed file, and their patches, in one go
bb super-diff guide                 # how to write a Super Diff
bb super-diff files                 # every changed file, and which ones the plugin places itself
bb super-diff patch <path>...       # the patches for those paths
bb super-diff submit <file | json>  # check a Super Diff and store it if every file is placed once
bb super-diff explain <file | json> # in an Explain this side chat: store its one note
bb super-diff status [--json]       # whether this diff has a Super Diff, and what changed since
```

The `super-diff-rules` skill writes a project's grouping rules. It runs `bb super-diff rules guide` and follows it. Run it again to replace the rules.

```sh
bb super-diff rules guide                 # how to write a project's rules
bb super-diff rules show [--json]         # the project's rules, or the defaults it uses without them
bb super-diff rules check <file> <paths>  # how a draft sorts a list of paths, such as git ls-files
bb super-diff rules set <file | json>     # check the rules and store them for this project
bb super-diff rules clear                 # delete the project's rules and go back to the defaults
```

`read`, `files`, `patch`, `submit`, and `status` take `--target all|uncommitted|committed` to choose the diff.

`status` lets a script or skill skip writing a Super Diff the thread already has. It exits 0 when one is stored and the diff has not moved, 2 when none is stored, 3 when files were added, removed, or edited since it was accepted, and 1 on an error. It prints when the Super Diff was accepted, its concern and annotation counts, and the paths that moved, or the same as JSON with `--json`. With none stored it makes no requests; otherwise it reads the file list once and the patches it fingerprinted, one request per 50 files.

## Requirements

A thread with a git environment, and bb 0.48 or later. Nothing calls GitHub. Generate and Explain this each send one message to an agent, then check for the result every 2 seconds. While the Diff tab is open and the window is in front, Super Diff checks every 2 seconds for one an agent stored from the command line. Showing a Super Diff reads the diff from bb's git plugin: one request for the file list, one per 50 files for patches, and one for the Viewed marks, which it reads again when the window regains focus. Marking a section viewed, or clearing it, makes one request per file whose mark changes. Grouping by rules reads the thread's rules from Super Diff's server once, and again when the window regains focus, then reads the diff the same way. Super Diff keeps one set of rules per bb project, on this machine. `bb super-diff rules clear` deletes them, and Super Diff deletes the rules of a project bb no longer lists, checked with one request at startup and after each `rules set`. To draw that outline before the server answers, the browser keeps a copy of the last 20 Super Diffs shown, a few kilobytes each, in the app's local storage. The server's copy replaces it as soon as it arrives, and a thread whose Super Diff is gone is dropped from it.

## Related plugins

_As of December 23, 2026_

- **[PR X-ray](https://getbb.app/marketplace/pr-xray)** (`pr-xray`): groups a pull request's hunks by concern in reading order, with a walkthrough, diagrams, and GitHub review comments. It works on a pull request; Super Diff works on a thread's own diff, and groups it by project rules before any agent reads it.
- **[Guided Review](https://getbb.app/marketplace/guided-review)** (`guided-review`): organizes a GitHub pull request into chapters to read, with notes, an assistant, and a review to submit. Super Diff works on a thread's own diff in bb's Diff tab, before there is a pull request.
- **[Diff Explorer](https://getbb.app/marketplace/diff-explorer)** (`diff-explorer`): every changed file in one scroll, with go to definition. It shows the diff in file order in its own view; Super Diff regroups it by concern in the Diff tab.
- **[Diff Viewed Enhanced](https://getbb.app/marketplace/diff-viewed)** (`diff-viewed`): a viewed count and GitHub sync for bb's Viewed checkboxes. It counts and syncs the checkboxes on Super Diff's cards too.
- **[Code Review](https://getbb.app/marketplace/code-review)** (`code-review`): runs your review skills over a pull request waiting on you and shows the findings beside the code. It reviews for you; Super Diff arranges a diff so you can read it yourself.
- **Diff Comment** (`diff-comment`), in this repository: review comments on the lines of a thread's diff. Its comments work on Super Diff's cards as on bb's.

## Develop

```sh
npm install
npx tsc --noEmit
npm test
bb plugin build . && bb plugin reload super-diff
```
