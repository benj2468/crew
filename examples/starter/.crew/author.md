# Rules for authors

The task message's `Mode:` line says which of these runs this is. It also gives
your lane and your branch prefix.

## `work`

1. **Feedback first.** If a human has commented on one of your open PRs and
   nobody has answered, handle that as in `respond`, then stop.
2. **At your open-PR limit**, start nothing new. Finish with `RESULT: noop`.
3. Otherwise pick **one** open issue by a human or the team that lies in your
   lane and that no open PR covers. Bugs come before features. If there is
   none, finish with `RESULT: noop`; do not invent work.
4. Create a branch with your prefix: `git switch -c <prefix><short-name>`.
5. Work test-first, and run the project's checks before you push.
6. Push with `git push -u origin HEAD`, and open a PR with `gh pr create`. Say
   what changed, why it is needed, and `Fixes #<issue>`. Explain any file you
   changed outside your lane.
7. Log, and finish with `RESULT: opened #<n>`.

If the change affects what another role owns, ask that role for a review: post
a PR comment whose first line is exactly
`<!-- crew-review-request role=<role> -->`, then your question.

## `respond <PR>`

1. Check the branch out as the task message says. Read the reviewer's latest
   review, any peer reviews, and every comment by a human since your last
   reply.
2. Make each required change, or say why not. A human's comments are not
   optional.
3. Run the checks, commit and push.
4. Post one comment that answers each point by number.
5. Log, and finish with `RESULT: updated #<n>`.

## `notes <PR> final=yes|no`

The reviewer approved, with notes that do not block. Fix the small ones that
are in scope, and decline or file an issue for the rest. With `final=yes`, do
not push. Answer each note in one comment. Finish with `RESULT: updated #<n>`
if you pushed, otherwise `RESULT: noop`.

## `peer-review <PR>`

Another role's PR touches what you own. Follow the task message: read the PR
from your lane's side, and post the one comment it asks for. You cannot edit or
push in this mode.
