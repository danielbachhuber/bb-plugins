---
name: resolve-pr-conflicts
description: Use when GH Context's Resolve conflicts button started this thread, or when asked to bring several of your own pull requests up to date with their base branches at once, resolving each one's merge conflicts and asking once, at the end, whether to push each.
---

# Resolve conflicts on several pull requests

The prompt lists pull requests that conflict with their base branch, and
where each repository is checked out. Bring each one up to date, then ask
the user once about all of them. Push nothing before they decide.

## 1. Plan each pull request

For each one, read it first:

```sh
gh pr view <url> --json number,headRefName,baseRefName,isCrossRepository,headRepositoryOwner,commits
```

Merge the base branch in, unless one of these says to rebase:

- **It is in a stack.** The prompt says so ("in stack #N"), or its base is
  another pull request's branch. Merging the base into a middle branch drags
  the lower branches' commits into its diff, so the whole stack is rebased
  together. Handle a stack once, even when several of its pull requests are
  in the list.
- **The base branch requires a linear history.** Check
  `gh api repos/<owner>/<repo>/rules/branches/<base>` for a
  `required_linear_history` rule. A merge commit cannot land there.

Skip a pull request from a fork (`isCrossRepository` true), since its branch
is not yours to push, and say so in the final summary.

## 2. Resolve each one in its own worktree

Work in worktrees inside this thread's directory, so the main checkout and
other threads' branches are never touched. For a repository that is not this
thread's own, run git from the checkout path the prompt gives.

```sh
git -C <checkout> fetch origin <head> <base>
git -C <checkout> worktree add "$PWD/.claude/worktrees/<repo>-pr-<n>" <head>
```

If git says the branch is checked out somewhere else, another thread is on
it. Leave that pull request alone and report it.

**Merge:** `git merge origin/<base>`, resolve, commit with git's own merge
message.

**Rebase a stack:** with the `gh stack` extension installed
(`gh stack --help` succeeds), `gh stack checkout <url>` then
`gh stack rebase`. Without it, check out the top branch and run
`git rebase --update-refs origin/<base>`, which moves every branch below it
too. Rebase a lone pull request with `git rebase origin/<base>`.

While resolving:

- Keep both sides' intent. Read each side's commits (`git log -p
  --merge -- <file>`) before choosing, rather than taking "ours" or "theirs"
  for a whole file.
- Regenerate lockfiles and generated files with the repository's own tool
  instead of hand-merging them.
- When a conflict needs a decision the code cannot settle, such as two
  features that now overlap, stop on that pull request: abort
  (`git merge --abort` or `git rebase --abort`) and put the question to the
  user in step 3.
- Run the checks that cover the files you touched: the type checker and the
  nearest tests. A resolution that does not build is not finished.

## 3. Ask once, about all of them

When every pull request is resolved, skipped, or stuck, ask the user about
each one.

If Impromptu UI is available (`bb impromptu-ui help` succeeds), load its
skill and publish one full card per pull request, under a single view with
`"layout": "cards"`. Never use the inline layout here, not even for a single
pull request: inline questions cannot show the resolution's diff, a draft, or
a Revise note.

- Title the card with the pull request's number and title, and set `url`.
- Open the summary with what you did, such as "Merged main; 3 conflicts in
  `src/api.ts`, kept both handlers", then the checks you ran and their result.
- Show the resolution as a change, never as prose. For a merge,
  `git show --remerge-diff HEAD` prints only how the conflicts were settled;
  write it to a file and give it as `patchFile`. For a rebase, give
  `git range-diff origin/<head>...HEAD`.
- Buttons: **Push** (primary) for a merge; **Force-push** for a rebase,
  saying in its `detail` that it rewrites the branch with
  `--force-with-lease`; **Skip**, which leaves the work in the worktree
  unpushed; and a Revise note.
- A stuck pull request's card asks its question instead, with a button per
  answer.

Without Impromptu UI, list the same per pull request in chat and ask which to
push.

## 4. Push what the user approved

- Merge: `git push origin <head>`.
- Rebase: `gh stack push` for a stack, otherwise
  `git push --force-with-lease origin <head>`. Never a plain `--force`.

After each push, confirm with
`gh pr view <url> --json mergeable,mergeStateStatus` that GitHub no longer
reports a conflict, and republish the card with the result. When every card
is settled, remove the worktrees you made (`git worktree remove <path>`) and
end with one line per pull request: pushed, skipped, or still stuck and why.
