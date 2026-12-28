#!/bin/bash
# W3: weekly Claude review of upstream changes, plus the check that W1 and W2 still
# run. For the Mac mini, on Mondays, from launchd.
#
#   weekly-review.sh                          review, and post to GitHub
#   weekly-review.sh --dry-run                print instead of posting
#   weekly-review.sh --reviewed-commit <id>   compare with an older commit (test)
#   weekly-review.sh --install                schedule it on this Mac
#
# Claude only reads files in one temporary folder. This script does the posting.
set -euo pipefail
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

REPO=keeper2597/apple-mail-connector
OWNER=${REPO%%/*}
UPSTREAM_URL=https://github.com/sweetrb/apple-mail-mcp.git
KEYCHAIN_ITEM=apple-mail-connector-github
AGENT=local.apple-mail-connector.weekly-review
LOG="$HOME/Library/Logs/apple-mail-connector/weekly-review.log"
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)

DRY_RUN=0 BASE='' INSTALL=0
while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) DRY_RUN=1 ;;
    --reviewed-commit) BASE=${2:?a commit id is needed}; shift ;;
    --install) INSTALL=1 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

unset GH_TOKEN GITHUB_TOKEN
TOKEN=$(security find-generic-password -s "$KEYCHAIN_ITEM" -w 2>/dev/null || true)
if [ -z "$TOKEN" ] && [ "$DRY_RUN" = 0 ]; then
  echo "No GitHub token in the Keychain. See 'Watching upstream' in FORK.md." >&2
  exit 1
fi
# Only gh ever sees the token. A dry run may fall back to gh's own sign-in.
github() { if [ -n "$TOKEN" ]; then GH_TOKEN=$TOKEN gh "$@"; else gh "$@"; fi; }

if [ "$INSTALL" = 1 ]; then
  command -v claude >/dev/null || { echo "claude is not installed" >&2; exit 1; }
  plist="$HOME/Library/LaunchAgents/$AGENT.plist"
  mkdir -p "$(dirname "$plist")" "$(dirname "$LOG")"
  cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$AGENT</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$HERE/weekly-review.sh</string></array>
  <key>StartCalendarInterval</key>
  <dict><key>Weekday</key><integer>1</integer><key>Hour</key><integer>10</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLIST
  plutil -lint "$plist"
  launchctl bootout "gui/$(id -u)/$AGENT" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$plist"
  echo "Scheduled for Mondays at 10:00. Log: $LOG"
  exit 0
fi

echo "=== $(date '+%Y-%m-%d %H:%M:%S')"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/upstream-review.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

# The number of the newest open issue with a label, or nothing.
issue_with() {
  github api "repos/$REPO/issues?labels=$1&state=open&per_page=1" --jq '.[0].number // empty'
}

post_comment() { # issue number, file
  if [ "$DRY_RUN" = 1 ]; then echo "--- COMMENT on #$1"; cat "$2"; echo "---"; return; fi
  github api "repos/$REPO/issues/$1/comments" -F "body=@$2" --jq .html_url
}

# Say that part of the watch has stopped working, in one issue.
watch_broken() { # text
  printf '%s\n' "$1" > "$WORK/broken.md"
  local n
  n=$(issue_with watch-broken)
  if [ -n "$n" ]; then
    post_comment "$n" "$WORK/broken.md"
  elif [ "$DRY_RUN" = 1 ]; then
    echo "--- NEW ISSUE [watch-broken]"; cat "$WORK/broken.md"; echo "---"
  else
    github api "repos/$REPO/issues" -f title="The upstream watch is broken" \
      -F "body=@$WORK/broken.md" -f 'labels[]=watch-broken' -f "assignees[]=$OWNER" --jq .html_url
  fi
}

# GitHub turns scheduled workflows off after 60 quiet days, so check from outside.
check_workflow() { # file, most days allowed since the last successful run
  local last age
  if ! last=$(github api "repos/$REPO/actions/workflows/$1/runs?status=success&branch=main&per_page=1" \
    --jq '.workflow_runs[0].created_at // empty'); then
    last=''
  fi
  if [ -n "$last" ]; then
    age=$(( ($(date +%s) - $(date -j -u -f '%Y-%m-%dT%H:%M:%SZ' "$last" +%s)) / 86400 ))
    if [ "$age" -lt "$2" ]; then echo "$1: last good run $last"; return; fi
  fi
  local did='It was turned on and started again.'
  if [ "$DRY_RUN" = 1 ]; then
    did='(dry run: not restarted)'
  elif ! github workflow enable "$1" -R "$REPO" || ! github workflow run "$1" -R "$REPO"; then
    # Enabling one that is already on is fine; failing to start it is not.
    did='**Restarting it failed.** Check the Actions tab.'
  fi
  watch_broken "\`$1\` has not had a successful run in $2 days (last: ${last:-never}). $did"
}

review() {
  cd "$ROOT"
  git fetch --quiet origin main
  git fetch --quiet --no-tags "$UPSTREAM_URL" main
  local head weekly
  head=$(git rev-parse FETCH_HEAD)
  if [ -z "$BASE" ]; then
    BASE=$(git show origin/main:UPSTREAM.json | plutil -extract reviewedCommit raw -o - -)
  fi
  [[ $BASE =~ ^[0-9a-f]{40}$ ]] || { echo "the reviewed commit is not a full commit id" >&2; return 1; }
  if [ "$head" = "$BASE" ]; then echo "nothing new upstream to review"; return 0; fi

  mkdir "$WORK/in" "$WORK/in/ours" "$WORK/in/theirs"
  git archive origin/main -- . ':!build' | tar -x -C "$WORK/in/ours"
  git archive "$head" -- . ':!build' | tar -x -C "$WORK/in/theirs"
  # A link could point Claude at a file outside this folder.
  find "$WORK/in" -type l -delete
  git diff --no-ext-diff "$BASE..$head" -- . ':!build' > "$WORK/in/diff.patch"
  git diff --no-ext-diff --stat=160 "$BASE..$head" > "$WORK/in/files.txt"
  git log --format='%H %ad%nAuthor: %an <%ae>%nCommitter: %cn%n%B' "$BASE..$head" > "$WORK/in/commits.txt"
  weekly=$(issue_with security-weekly)
  if [ -n "$weekly" ]; then
    github api "repos/$REPO/issues/$weekly" --jq .body > "$WORK/in/security-weekly.md"
  else
    echo "No weekly security report exists yet." > "$WORK/in/security-weekly.md"
  fi

  # Read-only tools, confined to this folder: no shell, network, MCP servers or
  # personal settings. perl supplies the time limit that macOS has no command for.
  (cd "$WORK/in" && perl -e 'alarm shift; exec @ARGV or die' 1800 \
    claude -p --restricted --safe-mode --strict-mcp-config --no-session-persistence \
    --disable-slash-commands --no-chrome --permission-mode dontAsk \
    --tools Read,Grep,Glob < "$HERE/review-prompt.md") > "$WORK/review.md"
  grep -q 'Verdict:' "$WORK/review.md" || { echo "the review has no verdict" >&2; return 1; }

  local target
  target=$(issue_with upstream-update)
  target=${target:-$weekly}
  {
    echo "**Weekly Claude review** of upstream \`${BASE:0:12}..${head:0:12}\`. Advice only: a person decides."
    echo
    # Break mentions, images and hidden comments, which it may have copied from upstream.
    head -c 55000 "$WORK/review.md" | perl -CSD -pe 's/@/@\x{200b}/g; s/!\[/[/g; s/<!--/<! --/g'
  } > "$WORK/comment.md"
  if [ -z "$target" ] && [ "$DRY_RUN" = 0 ]; then echo "no issue to post the review on" >&2; return 1; fi
  post_comment "${target:-none}" "$WORK/comment.md"
}

check_workflow fork-upstream-watch.yml 3
check_workflow fork-security-weekly.yml 8
# In a subshell with its own -e: calling review in a condition would switch -e off.
set +e
(set -e; review)
status=$?
set -e
if [ $status -ne 0 ]; then
  watch_broken "The weekly Claude review failed on the Mac mini. See \`~/Library/Logs/apple-mail-connector/weekly-review.log\` there."
  exit 1
fi
