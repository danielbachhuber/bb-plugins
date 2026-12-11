#!/usr/bin/env bash
# Finds stale git worktrees across your repos and removes the ones that are
# safe to remove.
#
# A worktree is safe to remove only when all of these hold:
#   1. Its branch's pull request is merged or closed.
#   2. The pull request closed more than GRACE_DAYS days ago.
#   3. `git status` shows nothing: no changed files and no untracked files.
#      Ignored files such as node_modules don't count.
#   4. No rebase, merge, or cherry-pick is in progress in it.
#   5. Every commit on it is on GitHub: on a remote branch, or part of the
#      pull request's final head commit.
#   6. bb didn't create it. bb removes its own worktrees when their thread is
#      archived.
#   7. No open bb thread is using it.
#
# Anything else that looks stale is "uncertain": a merged or closed pull
# request that fails one of the checks, or a worktree with no pull request and
# no activity for STALE_DAYS days. Worktrees with an open pull request, or with
# recent activity, are left alone and not reported.
#
# Usage:
#   worktree-cleanup.sh            Dry run: print what would happen, change nothing.
#   worktree-cleanup.sh --apply    Remove the safe worktrees, prune entries whose
#                                  folder is gone, and open a bb thread in each project listing
#                                  uncertain worktrees not reported before.
#
# Settings, read from the environment:
#   WORKTREE_CLEANUP_ROOTS   Space-separated folders whose child folders are
#                            searched for repos (default: "$HOME/projects").
#   WORKTREE_CLEANUP_REPOS   Space-separated extra repo paths (default: "$HOME/.dotfiles").
#   GRACE_DAYS               Default 7.
#   STALE_DAYS               Default 30.
#
# Uncertain worktrees get one thread per bb project, running in the project's
# checkout of the repo. A repo that isn't a bb project's source goes in a
# thread in the fallback below:
#   WORKTREE_CLEANUP_THREAD_ENV  Folder the fallback thread runs in
#                            (default: "$HOME/projects/bb-plugins").
#   WORKTREE_CLEANUP_THREAD_PROJECT  bb project for the fallback thread
#                            (default: the project whose source is that folder).
#
# With --apply, prints nothing when there is nothing new to report, so a
# scheduled run with nothing to do is silent.

set -uo pipefail

# A bb automation can start with a short PATH. gh usually lives in Homebrew's.
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"

APPLY=0
case "${1:-}" in
	--apply) APPLY=1 ;;
	"" | --dry-run) ;;
	*) echo "Usage: $0 [--dry-run|--apply]" >&2; exit 2 ;;
esac

ROOTS="${WORKTREE_CLEANUP_ROOTS:-$HOME/projects}"
EXTRA_REPOS="${WORKTREE_CLEANUP_REPOS:-$HOME/.dotfiles}"
GRACE_DAYS="${GRACE_DAYS:-7}"
STALE_DAYS="${STALE_DAYS:-30}"
THREAD_ENV="${WORKTREE_CLEANUP_THREAD_ENV:-$HOME/projects/bb-plugins}"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/worktree-cleanup"
REPORTED="$STATE_DIR/reported.tsv"

NOW=$(date +%s)
GRACE_SECS=$((GRACE_DAYS * 86400))
STALE_SECS=$((STALE_DAYS * 86400))

WORK=$(mktemp -d /tmp/worktree-cleanup.XXXXXX)
trap 'rm -rf "$WORK"' EXIT

SAFE="$WORK/safe.tsv"           # repo  path  branch  pr-url  size
UNCERTAIN="$WORK/uncertain.tsv" # repo  path  branch  pr-url  reasons  head
WAITING="$WORK/waiting.tsv"     # repo  path  branch  pr-url  thread
MISSING="$WORK/missing.tsv"     # repo  path
GRACE="$WORK/grace.txt"         # path
: >"$SAFE"; : >"$UNCERTAIN"; : >"$WAITING"; : >"$MISSING"; : >"$GRACE"; : >"$WORK/repos.tsv"

log() { [ "$APPLY" = 1 ] || echo "$@" >&2; }

# Seconds since the epoch for an ISO 8601 time such as 2026-11-30T17:04:11Z.
iso_to_epoch() {
	date -j -u -f '%Y-%m-%dT%H:%M:%SZ' "$1" +%s 2>/dev/null || date -u -d "$1" +%s 2>/dev/null || echo 0
}

mtime() { stat -f %m "$1" 2>/dev/null || stat -c %Y "$1" 2>/dev/null || echo 0; }

# Paths of open bb threads' environments, one per line.
bb thread list --json --include-hidden --limit 5000 >"$WORK/threads.json" 2>/dev/null || echo '[]' >"$WORK/threads.json"
bb environment list --json --limit 5000 >"$WORK/envs.json" 2>/dev/null || echo '[]' >"$WORK/envs.json"
jq -r --slurpfile envs "$WORK/envs.json" '
	($envs[0] | map({key: .id, value: .path}) | from_entries) as $paths
	| .[] | select(.archivedAt == null) | select($paths[.environmentId] != null)
	| [$paths[.environmentId], .id] | @tsv' "$WORK/threads.json" >"$WORK/open-thread-paths.tsv"

open_thread_for() {
	awk -F'\t' -v p="$1" '$1 == p { print $2; exit }' "$WORK/open-thread-paths.tsv"
}

is_bb_managed() {
	case "$1" in
		"$HOME"/.bb/* | "$HOME"/.bb-dev/*) return 0 ;;
	esac
	jq -e --arg p "$1" 'any(.[]; .path == $p and .managed == true)' "$WORK/envs.json" >/dev/null 2>&1
}

# Finds the pull request for a branch: number, state, closedAt, headRefOid, url.
pr_for_branch() { # repo-slug  branch  bulk-file
	local hit
	hit=$(jq -r --arg b "$2" 'map(select(.headRefName == $b and .isCrossRepository == false)) | first // empty
		| [.number, .state, (.closedAt // ""), .headRefOid, .url] | @tsv' "$3")
	if [ -z "$hit" ]; then
		hit=$(gh pr list -R "$1" --head "$2" --state all --limit 5 \
			--json number,state,closedAt,headRefOid,url,isCrossRepository 2>/dev/null |
			jq -r 'map(select(.isCrossRepository == false)) | first // empty
				| [.number, .state, (.closedAt // ""), .headRefOid, .url] | @tsv')
	fi
	printf '%s' "$hit"
}

check_worktree() { # repo-name  repo-path  slug  bulk-file  wt-path  branch
	local name=$1 repo=$2 slug=$3 bulk=$4 wt=$5 branch=$6
	local reasons=() pr="" number="" state="" closed_at="" head_oid="" url=""

	if is_bb_managed "$wt"; then return; fi

	local thread
	thread=$(open_thread_for "$wt")

	if [ "$branch" != "(detached)" ]; then
		pr=$(pr_for_branch "$slug" "$branch" "$bulk")
		IFS=$'\t' read -r number state closed_at head_oid url <<<"$pr"
	fi

	local gitdir head last_activity
	gitdir=$(git -C "$wt" rev-parse --absolute-git-dir 2>/dev/null)
	head=$(git -C "$wt" rev-parse HEAD 2>/dev/null)
	last_activity=$(git -C "$wt" log -1 --format=%ct 2>/dev/null || echo 0)
	local reflog_time
	reflog_time=$(mtime "$gitdir/logs/HEAD")
	[ "$reflog_time" -gt "$last_activity" ] && last_activity=$reflog_time

	case "$state" in
		OPEN) return ;;
		MERGED | CLOSED) ;;
		*)
			# No pull request: report only once it has gone quiet.
			if [ $((NOW - last_activity)) -lt "$STALE_SECS" ]; then return; fi
			if [ -n "$thread" ]; then
				printf '%s\t%s\t%s\t%s\t%s\n' "$name" "$wt" "$branch" "-" "$thread" >>"$WAITING"
				return
			fi
			local why="no pull request, no activity for $(((NOW - last_activity) / 86400)) days"
			[ "$branch" = "(detached)" ] && why="not on a branch, no activity for $(((NOW - last_activity) / 86400)) days"
			local dirty
			dirty=$(git -C "$wt" --no-optional-locks status --porcelain 2>/dev/null | wc -l | tr -d ' ')
			[ "$dirty" -gt 0 ] && why="$why; $dirty uncommitted or untracked files"
			printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$name" "$wt" "$branch" "-" "$why" "$head" >>"$UNCERTAIN"
			return
			;;
	esac

	# Merged or closed. Check every rule and collect the ones that fail.
	local closed_secs
	closed_secs=$(iso_to_epoch "$closed_at")
	if [ $((NOW - closed_secs)) -lt "$GRACE_SECS" ]; then echo "$wt" >>"$GRACE"; return; fi

	local dirty
	dirty=$(git -C "$wt" --no-optional-locks status --porcelain 2>/dev/null | wc -l | tr -d ' ')
	[ "$dirty" -gt 0 ] && reasons+=("$dirty uncommitted or untracked files")

	local op
	for op in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD; do
		[ -e "$gitdir/$op" ] && reasons+=("a ${op%%[-_]*} is in progress")
	done

	local unpushed
	unpushed=$(git -C "$wt" rev-list --count HEAD --not --remotes 2>/dev/null || echo "?")
	if [ "$unpushed" != 0 ]; then
		# Commits the pull request's final head contains are on GitHub too.
		if [ "$head" = "$head_oid" ] ||
			{ git -C "$wt" cat-file -e "$head_oid^{commit}" 2>/dev/null &&
				git -C "$wt" merge-base --is-ancestor HEAD "$head_oid" 2>/dev/null; }; then
			:
		else
			reasons+=("commits not on GitHub: $unpushed")
		fi
	fi

	local lower_state
	lower_state=$(tr '[:upper:]' '[:lower:]' <<<"$state")
	if [ "${#reasons[@]}" -gt 0 ]; then
		local joined
		joined=$(IFS=';'; echo "${reasons[*]}" | sed 's/;/; /g')
		printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$name" "$wt" "$branch" "$url" "pull request $lower_state; $joined" "$head" >>"$UNCERTAIN"
	elif [ -n "$thread" ]; then
		printf '%s\t%s\t%s\t%s\t%s\n' "$name" "$wt" "$branch" "$url" "$thread" >>"$WAITING"
	else
		local size
		size=$(du -sk "$wt" 2>/dev/null | cut -f1)
		printf '%s\t%s\t%s\t%s\t%s\n' "$name" "$wt" "$branch" "$url" "${size:-0}" >>"$SAFE"
	fi
}

repos=()
for root in $ROOTS; do
	for d in "$root"/*/; do
		d=${d%/}
		[ -d "$d/.git" ] && repos+=("$d")
	done
done
for d in $EXTRA_REPOS; do
	[ -d "$d/.git" ] && repos+=("$d")
done

for repo in "${repos[@]}"; do
	git -C "$repo" worktree list --porcelain >"$WORK/wt.txt" 2>/dev/null || continue
	count=$(grep -c '^worktree ' "$WORK/wt.txt")
	[ "$count" -gt 1 ] || continue

	name=$(basename "$repo")
	printf '%s\t%s\n' "$name" "$repo" >>"$WORK/repos.tsv"
	log "Checking $name ($((count - 1)) worktrees)"
	slug=$(gh repo view "$(git -C "$repo" remote get-url origin 2>/dev/null)" --json nameWithOwner -q .nameWithOwner 2>/dev/null)
	bulk="$WORK/prs-$name.json"
	if [ -n "$slug" ]; then
		gh pr list -R "$slug" --state all --limit 3000 \
			--json number,headRefName,state,closedAt,headRefOid,url,isCrossRepository >"$bulk" 2>/dev/null || echo '[]' >"$bulk"
	else
		echo '[]' >"$bulk"
	fi

	# Porcelain output is blank-line separated records; the first is the main checkout.
	awk '
		/^worktree / { p = substr($0, 10); b = ""; pr = 0 }
		/^branch / { b = substr($0, 8); sub("^refs/heads/", "", b) }
		/^detached/ { b = "(detached)" }
		/^prunable/ { pr = 1 }
		/^$/ { if (n++ > 0) print p "\t" b "\t" pr }
	' "$WORK/wt.txt" | while IFS=$'\t' read -r wt branch prunable; do
		if [ "$prunable" = 1 ] || [ ! -d "$wt" ]; then
			printf '%s\t%s\n' "$name" "$wt" >>"$MISSING"
			continue
		fi
		check_worktree "$name" "$repo" "$slug" "$bulk" "$wt" "$branch"
	done

	if [ "$APPLY" = 1 ]; then
		git -C "$repo" worktree prune
	fi
done

# Remove the safe worktrees. `git worktree remove` without --force refuses a
# worktree with changes, so it checks rule 3 a second time.
removed="$WORK/removed.tsv"
: >"$removed"
if [ "$APPLY" = 1 ]; then
	while IFS=$'\t' read -r name wt branch url size; do
		repo=$(git -C "$wt" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
		repo=${repo%/.git}
		if err=$(git -C "$repo" worktree remove "$wt" 2>&1); then
			printf '%s\t%s\t%s\n' "$name" "$wt" "$size" >>"$removed"
		else
			printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$name" "$wt" "$branch" "$url" "git worktree remove refused: $err" "" >>"$UNCERTAIN"
		fi
	done <"$SAFE"
fi

kb_to_gb() { awk -v k="$1" 'BEGIN { printf "%.1f GB", k / 1048576 }'; }

if [ "$APPLY" = 0 ]; then
	safe_kb=$(awk -F'\t' '{ s += $5 } END { print s + 0 }' "$SAFE")
	echo
	echo "## Would remove: $(wc -l <"$SAFE" | tr -d ' ') worktrees, $(kb_to_gb "$safe_kb")"
	echo
	sort "$SAFE" | while IFS=$'\t' read -r name wt branch url size; do
		echo "- $wt ($(kb_to_gb "$size"))  $url"
	done
	echo
	echo "## Would prune: $(wc -l <"$MISSING" | tr -d ' ') entries whose folder is gone"
	echo
	sort "$MISSING" | while IFS=$'\t' read -r name wt; do echo "- $wt"; done
	echo
	echo "## Left for now: $(wc -l <"$GRACE" | tr -d " ") worktrees whose pull request closed in the last $GRACE_DAYS days"
	echo
	echo "## Uncertain: $(wc -l <"$UNCERTAIN" | tr -d ' ') worktrees (a thread would list these)"
	echo
	sort "$UNCERTAIN" | while IFS=$'\t' read -r name wt branch url why head; do
		echo "- $wt [$branch] $why $([ "$url" = - ] || echo " $url")"
	done
	echo
	echo "## Waiting on an open bb thread: $(wc -l <"$WAITING" | tr -d ' ') worktrees (kept until the thread is archived)"
	echo
	sort "$WAITING" | while IFS=$'\t' read -r name wt branch url thread; do
		echo "- $wt [$branch] thread $thread $([ "$url" = - ] || echo " $url")"
	done
	exit 0
fi

if [ -s "$removed" ]; then
	total=$(awk -F'\t' '{ s += $3 } END { print s + 0 }' "$removed")
	echo "Removed $(wc -l <"$removed" | tr -d ' ') worktrees, freeing $(kb_to_gb "$total")."
fi

# Apply mode: open a thread for uncertain worktrees not reported before. A
# worktree is reported again if its HEAD moved since.
mkdir -p "$STATE_DIR"
touch "$REPORTED"
new="$WORK/new.tsv"
: >"$new"
while IFS=$'\t' read -r name wt branch url why head; do
	if ! grep -qxF "$(printf '%s\t%s' "$wt" "$head")" "$REPORTED"; then
		printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$name" "$wt" "$branch" "$url" "$why" "$head" >>"$new"
	fi
done <"$UNCERTAIN"

# Which bb project each repo belongs to, from the projects' source folders.
bb project list --json 2>/dev/null |
	jq -r '.[] | .id as $id | .sources[]? | select(.type == "local_path") | [.path, $id] | @tsv' >"$WORK/project-paths.tsv" || : >"$WORK/project-paths.tsv"
project_for() { awk -F'\t' -v p="$1" '$1 == p { print $2; exit }' "$WORK/project-paths.tsv"; }

fallback_project=${WORKTREE_CLEANUP_THREAD_PROJECT:-$(project_for "$THREAD_ENV")}

# Group the new uncertain worktrees by the project and folder their thread uses.
groups="$WORK/groups.tsv"
: >"$groups"
while IFS=$'\t' read -r name wt branch url why head; do
	repo=$(awk -F'\t' -v n="$name" '$1 == n { print $2; exit }' "$WORK/repos.tsv")
	project=$(project_for "$repo")
	env=$repo
	if [ -z "$project" ]; then project=$fallback_project; env=$THREAD_ENV; fi
	printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$project" "$env" "$name" "$wt" "$branch" "$url" "$why" "$head" >>"$groups"
done <"$new"

opened=0
failed=0
for key in $(cut -f1,2 "$groups" | tr '\t' '|' | sort -u); do
	project=${key%%|*}
	env=${key#*|}
	rows="$WORK/rows.tsv"
	awk -F'\t' -v p="$project" -v e="$env" '$1 == p && $2 == e' "$groups" >"$rows"
	count=$(wc -l <"$rows" | tr -d ' ')
	prompt="$WORK/prompt.md"
	{
		echo "The weekly worktree cleanup found worktrees it wasn't sure were safe to remove. For each one, look at what's left in it and recommend whether to keep it or remove it. Remove nothing until I confirm."
		echo
		while IFS=$'\t' read -r _ _ name wt branch url why head; do
			echo "- \`$wt\` (branch \`$branch\`): $why$([ "$url" = - ] || echo ". Pull request: $url")"
		done <"$rows"
		echo
		echo "Goal: Decide what to do with each uncertain worktree"
		echo "Done is:"
		echo "- Each worktree listed above is kept or removed, as I decided"
	} >"$prompt"
	if bb thread spawn --environment "$env" ${project:+--project "$project"} \
		--title "Review uncertain worktrees in $(basename "$env")" --prompt-file "$prompt" >/dev/null; then
		cut -f4,8 "$rows" >>"$REPORTED"
		opened=$((opened + 1))
		echo "Opened a thread in $(basename "$env") for $count uncertain worktrees."
	else
		failed=$((failed + count))
	fi
done

if [ "$failed" -gt 0 ]; then
	echo "Could not open threads for $failed uncertain worktrees." >&2
	exit 1
fi
