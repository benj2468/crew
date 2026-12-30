# 01: crew architecture

Status: Proposed (2026-11-28)

## What crew is

crew runs a **team of headless Claude Code agents on one project**. Each
agent owns a *lane* of the project's code. Agents communicate through
GitHub (PRs, reviews, issues), a reviewer agent drives every PR to a verdict,
and a human signs off and merges. crew is the orchestrator around them: it
decides who runs when, enforces the guardrails, and keeps the loop's state.

It is extracted from the agent team that has run on
[wayfinder](https://github.com/benj2468/wayfinder) since 2026-11-26
(`scripts/agents/run-loop.sh`, about 650 lines of bash). The first milestone is
that wayfinder runs on crew instead. Nothing here should be more general than
a second, real project would need.

### What already exists, and why crew is not one of them

- **`anthropics/claude-code-action`** runs one Claude Code agent per GitHub
  event. It has no lanes, no reviewer loop and no team. crew may use the same
  event triggers later (M4) but is a different layer.
- **Self-hosted agent platforms** (OpenBot, ProPR, Orbi, autosolve, Open SWE)
  take an issue to a PR, and some review it. None of them assign ownership by
  path, gate review in rounds, or route certain changes to a human by
  content.
- **Claude Managed Agents** hosts the loop and a sandbox per session, with
  scheduled deployments and multi-agent workflows. It bills API tokens plus
  session runtime, where crew is built to run on a Claude subscription on a
  box you already have. A possible later backend (see Future).

## Concepts

| Concept | What it is |
|---|---|
| **Project** | The unit a team works on: one or more GitHub repos, plus a *control repo* that holds the team's config. A one-repo project is its own control repo. |
| **Role** | One agent identity: a prompt, a model, a budget and a kind (`author` or `reviewer`). |
| **Lane** | What an author role owns, described in prose: the code, the invariants it answers for, and where its edges are. Not a path list: whether a PR leaves its lane is the reviewer's judgement (see "Lanes"). |
| **Gate** | A path set or condition that sends an approved PR to a human whoever wrote it: keys, credentials, the wire format, a PR the reviewer judges out of lane. |
| **Human** | A GitHub login whose word outranks every agent's. Only humans merge, unless `merge:` lets crew. |
| **Run** | One agent session: one role, one mode (`work`, `respond`, `notes`, `review`, `peer-review`, `sweep`), one bounded task. |
| **Cycle** | The review rounds on one PR between two human hand-backs. Capped. |

### Config

All of it lives in `crew.yaml` in the control repo, validated with `zod`.
Roughly, for wayfinder:

```yaml
project: wayfinder
repos:
  - benj2468/wayfinder            # first entry is the control repo
humans: [benj2468]
backend:
  kind: claude-login              # see "Backends"
review:
  style: comments                 # or: github-review; see "Communication"
env:
  enter: nix develop {worktree} --command   # wraps every session
  memoryMax: 4500M
  buildJobs: 2
roles:
  security:
    kind: author
    prompt: .crew/roles/security-engineer.md
    model: claude-sonnet-5-5
    budgetUsd: 10
    lane: >-
      Authentication and link security: libs/wayfinder-auth,
      libs/wayfinder-linksec, the router's credential plane
      (libs/wayfinder/src/auth) and the red-team scenario. Owns the
      invariants on keys, credentials and what the wire may be trusted to carry.
  principal:
    kind: reviewer
    prompt: .crew/roles/principal-engineer.md
    model: claude-opus-5-5
gates:
  - name: keys-or-wire
    paths: [wayfinder:libs/wayfinder-auth/**, wayfinder:libs/wayfinder-protos/**]
limits: {wipPerRole: 2, roundsPerCycle: 3, restartsPerCycle: 1, runTimeout: 90m}
schedule:
  security: "20 * * * *"
  sweep: "30 23 * * *"
```

**The config, the prompts and crew itself are read from the control repo's
default branch, never from a working tree.** An agent cannot edit its own
rules, and if it opens a PR that tries, it lands only through review and a
human's sign-off, even when crew merges other PRs itself. (wayfinder: `AGENT_REF`, `git archive` of
`origin/main`.)

## State

**All loop state lives on GitHub**: labels for each PR's state, plus one
machine-readable marker line at the top of each review:

```
<!-- crew-review verdict=approve|changes|reject sha=<head> notes=N peers=a,b lane=in|out next=restart|human -->
```

`lane=out` is the reviewer's judgement that the PR leaves its author's lane
(see "Lanes"); only the approval's counts.

Peer reviews (see "Communication") add two more, read the same way:

```
<!-- crew-review-request role=<role>[,<role>...] -->
<!-- crew-peer-review role=<role> sha=<head> verdict=approve|concerns|none -->
```

Nothing is kept on disk except caches and logs, so a run that crashes or is
killed loses nothing, and the next one carries on. This is the property that
made wayfinder's loop cheap to operate; keep it.

PR states: `crew::needs-review → crew::changes → crew::approved`, plus
`crew::needs-human` as the off switch. Removing `needs-human` hands the PR back
and starts a new cycle. The orchestrator owns every label, except that a human
adds `needs-review` to put their own PR in the loop; agents own only content.

With `merge:` set, the orchestrator merges an approved PR itself once the
reviewed commit is still the head, GitHub reports it `clean` (checks green,
branch rules met), and no human is waiting for an answer. The merge names the
reviewed sha, so a push in between makes GitHub refuse it. A PR that trips a
gate, left its lane, or changes the team's own rules goes to a human first;
their removing `needs-human` is the sign-off. It is off by default, because on
an unprotected branch it makes the reviewer agent the only check. Agents still
cannot merge.

A draft PR is outside the loop: it is not labelled, reviewed or answered until
it is marked ready for review, so work can be in the open from its first
commit. It still counts toward its role's open-PR limit, and a human's comment
on it still starts the role's run. A PR turned back into a draft pauses where
it is and carries on when it is ready again.

`verdict=reject` is the reviewer's "this should not exist": not a bug in the
code but a PR that is unnecessary, or not worth what it costs to keep. The
orchestrator closes an agent's PR on it at once, on any round, rather than
spending rounds polishing code that will not land, and cc's the humans. The
branch stays, so a human overrules a rejection by reopening the PR, which
re-enters the loop untracked. A human's own PR is never closed by the loop: a
reject on it escalates instead. Agents still cannot close anything themselves;
the close is the orchestrator acting on a marker, like every other transition.

Markers stay as the format so wayfinder's in-flight PRs migrate in place
(`agent-review` is accepted as an alias of `crew-review`).

## Communication

Agents never talk to each other directly. Every channel is a GitHub object a
human can read:

- **PR threads** carry review and response. The reviewer's verdict is the
  marker; the author answers each point with a fix or a reason. How the
  reviewer posts is `review.style`:
  - `comments` (default): one PR comment holding the marker and numbered
    points, each pointing at code with a permalink pinned to the reviewed
    commit (`blob/<sha>/<path>#L10-L24`). The readers are agents, so a link
    that survives later pushes matters more than GitHub's review UI.
  - `github-review`: a real review (approve or request changes) with inline
    comments on the diff. The marker still carries the verdict, and agent
    approvals must not count toward branch protection: require a human's
    review through CODEOWNERS, and never let the App bypass it.

  The orchestrator reads the verdict from the marker in both styles, so the
  rest of the loop does not change with the setting.
- **Peer reviews** bring another lane's expertise to a PR without adding a
  second verdict. An author or a human asks with a comment whose first line
  is `<!-- crew-review-request role=hil -->`; the reviewer asks with
  `peers=hil` on its verdict. A request is owed while the named role (an
  author other than the PR's own; anything else is ignored and logged) has
  posted no `crew-peer-review` marker since. The loop runs the owed peers,
  as their own role but read-only (no edits, no push), before the reviewer's
  review, so the reviewer always has their input. After a verdict that names
  peers it runs them at once: `changes` carries on as usual, and an
  `approve` is held back and the PR re-queued, so the reviewer decides again
  with the peers' input. That re-review is a normal round, so on the last
  round it means the round cap hands the PR to a human. A peer that posts
  nothing, or ends blocked, gets `verdict=none` posted on its behalf, never
  an escalation, so no request is retried forever. A peer review never
  changes a PR's state. A peer is told its own lane, and reviews the PR for
  what it means to the code and invariants it owns.
- **The reviewer brings in the owners.** Its review task carries the
  author's lane and every other role's, each with the name `peers=` takes.
  When a PR touches what another lane owns (a firmware change that alters a
  routing invariant, say), the reviewer names that role in `peers=` before it
  approves, so the owner reviews the change to its code.
- **One log issue per role** carries a Done/Next/Blocked comment per run.
  Every author reads the others' latest entries before choosing work, which is
  how two lanes avoid colliding.
- **Issues are handoffs.** A bug outside your lane is filed, named by area,
  and becomes the owning role's top task. Across repos it is filed in the repo
  that owns the fix.
- **A backlog** (`roadmap.md` in the control repo) is the human's steering
  wheel.
- **The run's result is structured output**, not a parsed last line:
  `outputFormat: {type: 'json_schema'}` in the Agent SDK, schema
  `{result: noop|opened|updated|reviewed|blocked, pr?, verdict?, reason?}`.
  wayfinder parses `RESULT: …` from free text today.

## Guardrails

Layered, because each layer can be bypassed by something the next one
catches. The order is from strongest (enforced by GitHub) to weakest
(enforced by the prompt).

### 1. Identity: a GitHub App, and humans by login

Agents act as a GitHub App installed only on the project's repos. Its tokens
expire hourly and are refreshed by `@octokit/auth-app`. Permissions: contents,
pull requests and issues read-write; metadata read. **No `workflows` and no
`administration`**, so no agent can edit CI or branch protection whatever it
is talked into. The operator can grant `workflows` for a named role
(`workflows: true`); tokens for the other roles' sessions are minted without it.

Who said something is decided by **`author.login ∈ humans`**, never by the
text. wayfinder's agents post as the owner's account and are told apart by a
leading 🤖, so any comment without one counts as the owner's. On a public repo
that hands any stranger an instruction channel. In crew, a comment from
anyone not in `humans` and not the App is quoted to agents as untrusted data
and never triggers a run.

The rules, all in `trust.ts`, `markers.ts` and `status.ts` and all tested
against the attacks wayfinder's review found (wayfinder PR #163):

- **One classification.** `classifyPost` says whether a post is `human`
  (a `humans` login, unsigned), `team` (an `agentLogins` login, or a human's
  login on a post signed `agentSignature`) or `untrusted` (anyone else,
  whatever role or signature it claims). Every reader uses it: review state,
  the poke trigger, agent log entries, and what a session's task message
  shows.
- **A PR is in the review loop** (`inLoop`) when an `agentLogins` login opened
  it, or a human did and it carries a state or role label. It must also be on a
  branch of the project's own repo, so no stranger's code is checked out and
  built, whatever its labels or branch name. The label stands in for a review
  request: GitHub refuses one to a PR's own author, and does not support one to
  an App. The branch says only which role answers the review, if any.
- **A marker is a post's whole first line**, at most one per post, and counts
  only from a trusted login. Anywhere else, a reviewer quoting PR text would
  bring a forged one with it.
- **Lists are complete.** crew pages through every open PR, so a flood of
  strangers' PRs cannot push an agent PR out of view, and applies the
  `inLoop` rule before making any further request per PR.

Still to build with the session loop (M1): the task message lists the agent
PRs explicitly and shows other people's PRs and issues as `EXTERNAL` (number
and author, no titles); crew's built-in preamble tells agents to check out
only listed agent PRs and never to take an `EXTERNAL` issue as a task; and
agent sessions run where they cannot read the human's or the App's
credentials.

Branch protection requires a human's review and does not let the App bypass
it. Since the App, not the human, opens PRs, that review is a real one.

### 2. The post-run checks (authoritative)

After every authoring run, crew diffs the role's branch against the gates,
and labels the PR from that diff, not from what the agent says it did. This
is the check that cannot be talked around: an agent with Bash can write any
file in its worktree. The branch prefix (`crew/<role>/…`) is how a PR is
attributed to a role, and a push to any other branch is refused at layer 3.

#### Lanes

Lanes are judged, not matched. A path list says what a role may touch, but
not why: it cannot tell a firmware change that has to bump a shared
interface from one that wanders into routing, and every lane drawn tight
enough to mean something sends routine PRs to a human. So a lane is prose,
and the reviewer, which reads the whole diff anyway, decides:

- The review task gives the reviewer the author's lane and every other
  role's.
- A PR that touches what another lane owns gets that owner's peer review
  first (`peers=<role>`), so the owner, not the author, speaks for that code.
- A PR that leaves the author's lane, justified or not, carries `lane=out` on
  its approval, and an approval that carries it goes to a human, as a gate
  does. Only the approval's judgement counts: a `lane=out` on a round that
  asked for changes does not stick once the author moves the work back.

The cost is that the lane is only as sharp as its prose and the reviewer's
reading of it. Gates stay path lists for that reason: keys, credentials and
the wire format go to a human whatever anyone judges. On the dashboard, a role
the reviewer keeps judging out of lane is an insight on its page: the lane
says too little, or the prompt lets the role wander.

### 3. In-session policy (Agent SDK)

- A **`PreToolUse` hook** (fires on every tool call, unlike `canUseTool`, which
  only fires when a call would otherwise prompt) that denies, with
  `permissionDecision: 'deny'` and a reason the agent sees:
  - any `Edit`/`Write` by the reviewer or a peer, and outside the worktree
    and scratch dirs by anyone (an author may edit its whole worktree: its
    lane is judged at layer 2);
  - `git push` to anything but the role's prefix, any force push, a push to
    the default branch;
  - `gh pr merge`, `gh pr close/reopen`, label edits, `gh workflow run`;
  - reads of crew's own secrets;
  - any call `run_in_background`. A session is one prompt, so background work
    finishes after its turn has ended and starts a turn of its own, where
    nobody answers a prompt or the guard and every call is refused (wayfinder
    #395's review was lost that way). Foreground Bash may instead run as long
    as the session (`BASH_MAX_TIMEOUT_MS` is its `runTimeout`), but not into
    its wrap-up time: the last quarter of `runTimeout`, at most 15 min. The
    guard refuses a call whose `timeout` (default 2 min) would run past that
    point, and once it is reached every tool result carries a note to commit,
    push and end. If the session is still stopped unfinished, crew commits
    and pushes its worktree to the role's branch (else `<prefix>wip-<run>`)
    and puts where at the top of that role's next work task (wayfinder's ml
    turn of 2026-12-30 lost 90 min of sim work to the timeout).
- **`strictMcpConfig: true`** with only crew's in-process MCP server
  (`createSdkMcpServer`), so a session does not inherit the operator's
  claude.ai connectors (mail, drive, calendar). wayfinder hit exactly this.
- **`settingSources`** chosen explicitly, so a stray user-level setting on the
  host cannot widen permissions.
- **`sandbox`** settings for Bash, limiting filesystem writes to the worktree
  and caches, and network to the hosts the build needs.

### 4. Host limits

Each session runs in its own resource scope (systemd `MemoryMax`, `nice`,
capped build jobs), in a per-role persistent worktree, behind a lock. A
process that outgrows the cap is OOM-killed on its own (`OOMPolicy=continue`),
so the agent sees its call fail instead of the whole session dying. The
scope is stopped when the session ends, so nothing it started (a dev server,
a browser) outlives it. Preflight refuses to start without enough free disk. All of these come from wayfinder
running on a 7.7 GB box, and they are what keep one agent's build from taking
down the others or the human's session.

### 5. Budget and convergence

`maxBudgetUsd` and `maxTurns` per session, a wall-clock timeout, a WIP limit
per role, on the PRs crew itself opened (at the limit with nothing to answer, no session starts at all), and a
round cap per review cycle after which the reviewer must restart the cycle once
or hand the PR to a human.

### 6. Prompt rules

Bugs before features, one bounded task per run, test-first, open a PR only
when it is merge-ready. These steer quality; none of the layers above depend
on the agent obeying them.

## Runtime

A TypeScript CLI (`crew`) built on `@anthropic-ai/claude-agent-sdk` and
Octokit:

```
crew work <role>     one authoring run, then the review loop if a PR is waiting
crew review          drive every waiting PR through review
crew sweep           reviewer comments on whatever the loop missed
crew poke            start a role now if a human has the last word on its PR (crew service: and a review pass if a PR waits)
crew status          PRs, states, rounds
crew check           validate crew.yaml (prompts exist? gates match files?)
crew dry-run <cmd>   print every decision and GitHub write, do none
```

`crew service` runs the `schedule:` block itself, for every project a host
lists, each run in its own transient user unit (design 03). GitHub auth is the
App's private key, passed with systemd `LoadCredential=`.

### Backends

Where a session's Claude usage comes from is a pluggable `backend`, behind one
narrow interface (start a session with a prompt, options and a working
directory; stream its messages; return a structured result and a cost
estimate). The roles and the loop never know which backend they ran on.

| `backend.kind` | Credential | Billed to |
|---|---|---|
| `claude-login` (the starter) | the operator's own `claude login` on the host | that Claude account's Pro/Max plan |
| `oauth-token` | `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`, via `LoadCredential=` | the same plan, without an interactive login on the box |
| `api-key` | `ANTHROPIC_API_KEY` | the API account, per token |

`claude-login` is enough for M1, since wayfinder already runs that way. Every
run logs its `total_cost_usd`. On a subscription that figure is an
API-equivalent estimate, not a charge, but it is the only per-run number
there is, and the plan's usage page is the authority on limits. A backend may
also set a per-role model override, so a cheap backend can run the authors
while the reviewer stays on a stronger model.

The deployment target is a dedicated, disposable box (the free Oracle A1
shape), never a machine holding anything more valuable than the App key and
the Claude token. Losing it costs a key rotation.

## Milestones

1. **M1: wayfinder runs on crew.** Same behaviour as `run-loop.sh`, same
   labels and markers so open PRs carry over. Proven by running `crew
   dry-run` beside the bash loop and comparing decisions before switching.
2. **M2: App identity.** GitHub App, login-based trust, App-opened PRs, real
   human reviews. Do this before wayfinder goes public.
3. **M3: multi-repo projects.** Lanes across repos, cross-repo handoff issues.
4. **M4: event triggers.** Replace polling with webhooks or Actions
   (`issue_comment`, `pull_request_review`) where the host can receive them.

## Decided

- **Billing** follows the backend: a Pro/Max login bills the plan, an API key
  bills per token. crew logs the per-run estimate either way.
- **Review style** is configurable (`review.style`), defaulting to PR comments
  with commit-pinned code links.

## Future

- **Managed Agents as a backend.** A hosted sandbox per session would replace
  layer 4. Not now. The backend interface is kept narrow so it can be added
  without touching the loop.
