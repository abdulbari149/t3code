#!/usr/bin/env bash
# Daily fork sync: rebase the fork's main onto upstream main in a dedicated
# worktree, then check, push, and post a report. See fork/README.md.
#
#   fork/sync.sh start    fetch + rebase. Exit 0 = rebased cleanly or nothing new,
#                         2 = conflicts left in the worktree for an agent to resolve.
#   fork/sync.sh finish   install, run checks, push with lease, post the report.
#   fork/sync.sh notify <message-file>   post a markdown file to the webhook.
#   fork/sync.sh conflicts               conflicted files with the upstream PRs behind each.
#   fork/sync.sh prs-for <path...>       upstream PRs in this sync that touched those paths.
set -euo pipefail

UPSTREAM_REMOTE=${FORK_SYNC_UPSTREAM_REMOTE:-origin}
FORK_REMOTE=${FORK_SYNC_FORK_REMOTE:-fork}
BRANCH=${FORK_SYNC_BRANCH:-main}
MIRROR_BRANCHES=${FORK_SYNC_MIRROR_BRANCHES:-feat/design-boards}
CONFIG_DIR=${FORK_SYNC_CONFIG_DIR:-$HOME/.config/t3code-fork-sync}
STATE_FILE="$CONFIG_DIR/state.env"

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
common_dir=$(git -C "$script_dir" rev-parse --path-format=absolute --git-common-dir)
main_checkout=$(dirname "$common_dir")
WORKTREE=${FORK_SYNC_WORKTREE:-$(dirname "$main_checkout")/t3code-fork-sync}

mkdir -p "$CONFIG_DIR"
chmod 700 "$CONFIG_DIR"
[[ -f "$CONFIG_DIR/env" ]] && source "$CONFIG_DIR/env"

log() { printf '[fork-sync] %s\n' "$*" >&2; }

upstream_slug() {
  git -C "$main_checkout" remote get-url "$1" | sed -E 's#(\.git)?$##; s#^.*github\.com[:/]##'
}

notify() {
  local file=$1
  if [[ -z "${FORK_SYNC_WEBHOOK_URL:-}" ]]; then
    log "no FORK_SYNC_WEBHOOK_URL in $CONFIG_DIR/env; report left at $file"
    return 0
  fi
  node "$script_dir/notify.mjs" "$FORK_SYNC_WEBHOOK_URL" "$file"
}

in_worktree() { git -C "$WORKTREE" "$@"; }

rebase_in_progress() {
  local git_dir
  git_dir=$(in_worktree rev-parse --path-format=absolute --git-dir)
  [[ -d "$git_dir/rebase-merge" || -d "$git_dir/rebase-apply" ]]
}

pr_line() {
  local subject=$1 author=$2 slug=$3
  if [[ $subject =~ \(#([0-9]+)\)$ ]]; then
    local num=${BASH_REMATCH[1]}
    echo "- [#$num](<https://github.com/$slug/pull/$num>) ${subject% (#*} — $author"
  else
    echo "- $subject — $author"
  fi
}

# Upstream PRs in this sync's range that touched the given paths.
cmd_prs_for() {
  source "$STATE_FILE"
  local slug
  slug=$(upstream_slug "$UPSTREAM_REMOTE")
  git -C "$main_checkout" log --first-parent --reverse --format='%s|%an' "$OLD_BASE..$UPSTREAM_HEAD" -- "$@" |
    while IFS='|' read -r subject author; do pr_line "$subject" "$author" "$slug"; done
}

cmd_conflicts() {
  local fork_slug commit files
  fork_slug=$(upstream_slug "$FORK_REMOTE")
  commit=$(in_worktree rev-parse --verify --quiet REBASE_HEAD || true)
  mapfile -t files < <(in_worktree diff --name-only --diff-filter=U)
  if [[ -n $commit ]]; then
    echo "Fork commit being applied: [$(in_worktree log -1 --format='%h %s' "$commit")](<https://github.com/$fork_slug/commit/$commit>)"
    echo
  fi
  for file in "${files[@]}"; do
    echo "### \`$file\`"
    local prs
    prs=$(cmd_prs_for "$file")
    echo "${prs:-- (no upstream PR in this sync touched it; the conflict comes from an earlier fork commit)}"
    echo
  done
}

write_upstream_report() {
  local base=$1 upstream_head=$2 slug
  slug=$(upstream_slug "$UPSTREAM_REMOTE")
  {
    echo "## Upstream changes ($(git -C "$main_checkout" rev-list --count --first-parent "$base..$upstream_head") commits)"
    echo
    git -C "$main_checkout" log --first-parent --reverse --format='%s|%an' "$base..$upstream_head" |
      while IFS='|' read -r subject author; do pr_line "$subject" "$author" "$slug"; done
  } >"$CONFIG_DIR/upstream.md"
}

cmd_start() {
  git -C "$main_checkout" fetch --quiet "$UPSTREAM_REMOTE" "$BRANCH"
  git -C "$main_checkout" fetch --quiet "$FORK_REMOTE"

  if [[ ! -d "$WORKTREE" ]]; then
    log "creating sync worktree at $WORKTREE"
    git -C "$main_checkout" worktree add --quiet --detach "$WORKTREE" "$FORK_REMOTE/$BRANCH"
  fi
  if rebase_in_progress; then
    log "a rebase is already paused in $WORKTREE; resolve it, then run: fork/sync.sh finish"
    cmd_conflicts
    exit 2
  fi

  local fork_head upstream_head base
  fork_head=$(git -C "$main_checkout" rev-parse "$FORK_REMOTE/$BRANCH")
  upstream_head=$(git -C "$main_checkout" rev-parse "$UPSTREAM_REMOTE/$BRANCH")
  base=$(git -C "$main_checkout" merge-base "$fork_head" "$upstream_head")

  local mirrors=""
  for b in $MIRROR_BRANCHES; do
    if [[ $(git -C "$main_checkout" rev-parse "$FORK_REMOTE/$b" 2>/dev/null) == "$fork_head" ]]; then
      mirrors+="$b "
    fi
  done
  cat >"$STATE_FILE" <<EOF
OLD_FORK_HEAD=$fork_head
OLD_BASE=$base
UPSTREAM_HEAD=$upstream_head
MIRRORS="$mirrors"
EOF

  in_worktree checkout --quiet --force --detach "$fork_head"
  in_worktree clean -fdq -e node_modules

  if [[ $base == "$upstream_head" ]]; then
    log "fork already contains upstream $upstream_head; nothing to sync"
    echo "up-to-date"
    return 0
  fi

  write_upstream_report "$base" "$upstream_head"
  log "rebasing $(in_worktree rev-list --count "$base..$fork_head") fork commits onto $upstream_head"
  if in_worktree rebase --quiet "$upstream_head"; then
    echo "rebased"
    return 0
  fi
  log "conflicts in $WORKTREE:"
  cmd_conflicts
  exit 2
}

cmd_finish() {
  [[ -f "$STATE_FILE" ]] || { log "run fork/sync.sh start first"; exit 1; }
  source "$STATE_FILE"
  if rebase_in_progress; then
    log "rebase still in progress in $WORKTREE"
    exit 2
  fi
  in_worktree merge-base --is-ancestor "$UPSTREAM_HEAD" HEAD || { log "HEAD is not on top of $UPSTREAM_HEAD"; exit 1; }

  local new_head
  new_head=$(in_worktree rev-parse HEAD)
  if [[ $new_head == "$OLD_FORK_HEAD" ]]; then
    log "nothing to push"
    return 0
  fi

  if [[ ${FORK_SYNC_SKIP_CHECKS:-} != 1 ]]; then
    log "installing and running checks"
    (cd "$WORKTREE" && export PATH="$WORKTREE/node_modules/.bin:$main_checkout/node_modules/.bin:$PATH" && vp i && vp run check:changed)
  fi

  local refspecs=("HEAD:refs/heads/$BRANCH") leases=("--force-with-lease=$BRANCH:$OLD_FORK_HEAD")
  for b in $MIRRORS; do
    refspecs+=("HEAD:refs/heads/$b")
    leases+=("--force-with-lease=$b:$OLD_FORK_HEAD")
  done
  in_worktree push --quiet "${leases[@]}" "$FORK_REMOTE" "${refspecs[@]}"
  log "pushed $new_head to $FORK_REMOTE ($BRANCH $MIRRORS)"
  echo "pushed $new_head"
}

case "${1:-}" in
start) cmd_start ;;
finish) cmd_finish ;;
notify) notify "${2:?message file}" ;;
upstream-report) cat "$CONFIG_DIR/upstream.md" ;;
conflicts) cmd_conflicts ;;
prs-for)
  shift
  cmd_prs_for "$@"
  ;;
*)
  echo "usage: fork/sync.sh start | finish | notify <file> | upstream-report | conflicts | prs-for <path...>" >&2
  exit 1
  ;;
esac
