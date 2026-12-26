#!/usr/bin/env bash
# Create what crew expects on GitHub: its labels, and one open log issue per
# role. Safe to run again; it creates only what is missing. Run it before you
# merge a new role, because crew starts no run while any role lacks a log issue.
#
#   .crew/setup.sh <owner/repo> <role>=<title>...
#   .crew/setup.sh acme/myproject engineer=engineer reviewer=reviewer
#
# Uses the names in crew.yaml's default `labels:`. Acts as your gh login, which
# must be one of crew.yaml's `humans` (crew ignores log issues by anyone else),
# or as the App with GH_TOKEN=$(crew app token --slug <app> --repo <owner/repo>).
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "usage: $0 <owner/repo> <role>=<title>..." >&2
  exit 2
fi
repo=$1
shift

label() {
  gh label create "$1" -R "$repo" --color "$2" --description "$3" --force
}

label crew::needs-review FBCA04 "Waiting for the reviewer agent"
label crew::changes D93F0B "Waiting for the authoring agent"
label crew::approved 0E8A16 "The reviewer agent approved it; a human merges"
label crew::needs-human B60205 "The loop has stopped; remove to hand the PR back"
label crew::log 5319E7 "An agent's run log"

titles=$(gh issue list -R "$repo" --label crew::log --state open -L 200 --json title --jq '.[].title')
for pair in "$@"; do
  role=${pair%%=*}
  title="Agent log: ${pair#*=}"
  label "crew::$role" 1D76DB "The $role agent's pull request"
  if grep -qxF "$title" <<<"$titles"; then
    echo "issue '$title' exists"
  else
    gh issue create -R "$repo" --label crew::log --title "$title" \
      --body "🤖 **orchestrator**: the run log of the \`$role\` agent, one comment per run."
  fi
done
