# 02: the crew dashboard

Status: Proposed (2026-11-28)

## Why

crew's state is spread over four places: `crew.yaml` and the role prompts on
the control repo's default branch, the project's file tree (what the gates
actually cover), GitHub (PR labels and review markers) and the run logs on the
host. A manager improving a team has to hold all four in their head: "the
firmware agent keeps getting `changes` verdicts; what does its prompt say;
does its lane even say it owns the crate it keeps editing?" The dashboard puts
them on one screen, and turns an improvement into a pull request a human
merges.

It is for one reader: the team's human manager (on wayfinder, Ben). It is not
a multi-user web app and has no accounts.

## Goals

The dashboard is organised around the questions the manager opens it with,
in this order. What is useful to a person comes first; configuration and raw
evidence are one click away, never in front.

1. **What needs me right now?** A ranked action list, each item with a
   one-line reason and a link to where to act (usually the GitHub PR):
   questions agents put to the human, blocked agents, PRs waiting for sign-off
   (the loop's reason in plain words), config errors, approved PRs ready to
   merge, agents that have not run for well past their schedule, sessions that
   failed today, and spend well above a role's usual level. Empty, it says
   "Nothing needs you."
   Beside it, **what is running right now**: each run with a session still
   going, who is doing what ("principal is reviewing #11, round 1 of 3"),
   how long it has run against the session time limit (red past 80%), a
   link to the transcript so far, and what the run's earlier sessions did.
   A session counts as running while it has no end line, is inside the time
   limit, and no later run has started a session: runs hold the project's
   lock, so a later run's session means the earlier one's orchestrator was
   killed. With nothing running, it says so and names the next scheduled run.
2. **What is each agent doing, and is it OK?** One card per agent: a
   plain-language status (working on #156, waiting for review, idle, blocked:
   <reason>, hasn't run for 10 h), the last thing it did with a relative time,
   its next run in words, its own latest Done/Next/Blocked log entry, and a
   health dot. Cost is small, secondary text.
3. **What happened since I last looked?** A short feed: PRs opened, updated,
   approved, merged or sent to the human, and runs that did something.
4. **How is this agent doing, and what should I change?** (the role page) Its
   week in one sentence, then insights, each with the action to take (edit
   the lane, edit the prompt, open the stuck PR), with the raw evidence
   folded away. Then its log entry, PRs, sessions, the full effective prompt
   and its config.
5. **Change an agent safely.** The editor, validated by the same
   `parseConfig` and `checkProject` the CLI uses, saved as a pull request.

Drill-downs stay reachable but secondary: the PR pipeline, runs and
transcripts, lanes, config.

6. **Shape the backlog.** The backlog board (`/beans`): the project's beans
   by status or priority, searchable and filterable by tag, owner, type and
   priority; drag to move, open to edit, add new ones. Changes are staged
   and proposed together as one pull request.

Non-goals for now: starting or stopping runs, editing labels, merging, any
GitHub write other than a proposal's pull request.

## Where it runs and how it is reached

`crew serve --root <control-repo> [--config <file>] [--port 4177]` starts a
plain `node:http` server **bound to 127.0.0.1** (unless `--listen` says
otherwise; see below). The manager reaches it
over an SSH tunnel:

```bash
ssh -N -L 4177:127.0.0.1:4177 <host>     # then open http://localhost:4177/
```

It runs on the same box as the agents because that is where the run logs are,
and because it needs the same read access to GitHub that `crew status` has.

**Several projects, always on (2026-12-19).** `crew serve --service [--config
<service.yaml>]` reads the same file `crew service` does (design 03) and shows
every project in it, each under `/p/<name>/`, with a projects page at `/`
listing them and what each is running. Each project is read from the
service's own clone (`<stateDir>/repo`) at its default branch, and its runs
from `<stateDir>/runs`; the service fetches the clones every `fetchMinutes`,
so the dashboard needs no fetch of its own and is never staler than that. A
project the service has not cloned yet is listed as such. The pages are
written with root-relative links, and the server puts the project's prefix
on them (`href`, `action` and the board's `data-` sources) as it sends
them, rather than threading a prefix through every template; the visit
cookie is scoped to the project's path, so each keeps its own "since your
last visit". The NixOS module runs it as its own user unit,
`crew-dashboard`, when `serveDashboard` is set: a separate process, so a
dashboard failure never stops a run.

`--listen <host:port>` binds another address (the module's `socketAddr`).
The dashboard has no login, so that is for a network the manager trusts (a
tailnet, say); the Host and Origin checks then accept that address as well
as loopback, and `crew serve` prints a warning.

## The rule it must not break: config is read from the default branch

Design 01: config, prompts and crew itself are read only from the control
repo's default branch, so no agent can change its own rules. The dashboard
keeps that property in both directions.

- **Reads come from a git ref, not a working tree.** `crew.yaml`, the prompts
  and the file list (`git ls-tree -r <ref>`) are read with `git show` and
  `git ls-tree` at the control repo's default branch (`origin/HEAD`, else
  `origin/main`; `--ref` overrides). A checkout sitting on some feature
  branch, or with an agent's uncommitted edits, does not change what the
  dashboard shows. The header names the ref, its commit and its date, since
  the dashboard does not fetch: a stale ref is visible rather than silent.
- **Writes are pull requests.** The dashboard never writes a config or prompt
  file in place and never commits to the default branch. A save is a
  *proposal*: a branch, the changed files, and a PR body, submitted through a
  narrow `PrClient` interface (create branch from the base's head, commit
  files on that branch, open a PR). `submitProposal` refuses a branch equal to
  the base, and refuses a branch that starts with any role's branch prefix:
  a config PR attributed to a role would be adopted by the review loop as that
  role's work.
- **Proposals are recorded unless the server is told to send them.** By
  default the `PrClient` is a recording fake: proposing records the calls a
  real client would make and shows the would-be PR (branch, base, per-file
  diff, body) on `/proposals`. With `crew serve --open-prs` it is
  `GitHubPrClient`, which opens the PR through the REST API's git data
  endpoints (read the base's head, create the branch, one commit of whole
  files, open the PR) as the operator's own `gh` login, never the agents'
  App (Ben, 2026-11-28). Its only ref update is to the branch it just
  created. `--open-prs` reads the login at startup, so a missing one fails
  there, not on the first proposal.

`--config` (as used with `examples/wayfinder/crew.yaml`) reads the config from
a file outside the control repo. That is a development mode: the dashboard
says so in its header, and a proposal in that mode targets `.crew/crew.yaml`
in the control repo as a new file, with a warning, because that is where
`crew` would look for it.

## Views

| Path | What |
|---|---|
| `/` | Home: what needs you with what is running now beside it, the team (one card per agent), what happened since your last visit, links onward. Reloads itself every 60 s. |
| `/roles/<name>` | How this agent is doing and what to change, then its log entry, open PRs, sessions (folded), the full effective prompt (each part folded) and config (folded). |
| `/prs` | The PR pipeline, grouped by what it waits on, in words ("Waiting for you", "Changes requested"). |
| `/runs`, `/runs/<date>/<run>`, `/runs/<date>/<run>/<session>` | Runs, each told as whose turn it was and, per pull request, who handed it to whom (`runstory.ts`); one run's sessions and decisions in words; a session's transcript. Cost per day is folded. |
| `/lanes` | Each author's lane, as the reviewer reads it, and the files each gate covers at the ref. |
| `/config` | Models, budgets, schedules (in words, cron on the side), limits, gates, and `crew check`'s notes. |
| `/roles/<name>/edit`, `/roles/new` | The editor. **Preview** validates; **Propose** records or opens the PR. |
| `/beans` | The backlog board (see "The backlog board"). |
| `/proposals` | The proposals made since the server started, recorded or opened (linked from the footer). |

Presentation rules: human words over internal tokens ("Waiting for your
review", not `needs-human`; "every hour at :20", not `20 * * * *`; "Sonnet",
not `sonnet`); relative times with the absolute time on hover; orchestrator
reasons as short phrases with the full text folded; `crew check`'s
missing-path warnings as one quiet note ("2 gates name paths that
don't exist yet") rather than a box at the top. One accent colour means
"needs you"; red means something broke. Agents' log entries are set in a
serif, so their voice reads apart from the dashboard's.

Pages are server-rendered HTML with one stylesheet. Every page but the
backlog board works without JavaScript: `<details>` covers expansion, forms
post, and the home page reloads with `<meta http-equiv="refresh">`.

### The backlog board

The project's backlog is beans (https://github.com/hmans/beans): one Markdown
file per item in `.beans/` (`.beans.yml`'s `beans.path`), status, priority,
type, tags and `blocked_by` in front matter, the description below. The board
reads them at the ref like everything else; archived beans are not shown.

Dragging and live filtering need a script, so `/beans` is the one page with
one: `/static/board.js`, served by crew from a module like the stylesheet.
The CSP allows `script-src 'self'` and nothing inline, so text an agent wrote
that slipped past escaping still cannot run; the script itself builds the DOM
with `textContent` only (a test refuses `innerHTML` and its kin). It reads
`/beans.json` and draws the board:

- columns by status (completed and scrapped behind "Show done") or by
  priority; dragging a card to a column changes that field;
- search over ids, titles, descriptions and tags; filters by owner, type,
  priority and any number of tags, kept in the URL;
- a side panel to edit title, status, type, priority, tags, `blocked_by` and
  the description, and to add a bean.

**Owner** is derived, not stored: a bean tagged `agent::<role>` is that
role's, and an author's `beanTags` in `crew.yaml` lists the tags whose beans
it owns (`security: {beanTags: [area::auth]}`).

**In progress** is derived too, from open pull requests. A stored status
reaches the default branch only when its PR merges, by which time the work is
usually over. So a draft or to-do bean moves to In progress while an open PR,
draft or not and on any branch, says `Part of <id>` or `Completes <id>` in its
description, and its card links the PR. Mentioning or filing a bean does not
count, nor does a PR opened by anyone but the project's humans and agents. A
bean stored as in progress with no such PR shows under To do, marked "no open
PR"; completed and scrapped stay as stored. Work with no PR does not show, on
purpose: it should happen in public, so open a draft PR when starting. The
column takes no drops and the editor does not offer the status. The PR list
comes with the home page's GitHub read; when that fails and nothing is cached,
the board falls back to the stored statuses and says so.

Changes are **staged** in the browser (in `localStorage`, so a reload keeps
them) and proposed together: `POST /beans/propose` with the page's CSRF
token. The server trusts none of it: `planBeanChanges` checks every edit
(known statuses, priorities and types; one-line titles; plain tags; links to
beans that exist; no bean twice; no edit that changes nothing) and turns them
into whole files, refusing the whole batch with every problem listed. An edit
rewrites only the front matter lines whose values change, plus `updated_at`;
an untouched list item keeps its original line, so a diff is exactly the
change. A new bean gets a fresh `<prefix><random>` id and a file named the way
beans names it. The batch becomes one PR on `crew-beans/<id or N-beans>-<time>`,
outside every role's prefix. After proposing, the moved cards stay where they
were put, marked with the PR, until the ref moves on.

### Where the home page's facts come from

- **GitHub, read before responding.** Open agent PRs and their reviews and
  comments, each role's agent-log issue (comments of the last week), and agent
  PRs closed in the last week. A page waits up to 6 s for a re-read when the
  cache is older than 45 s; past that it answers from the cache and says how
  old it is, and the read finishes for the next load. Nobody reloads by hand.
- **Trust** is crew's one rule, `classifyPost` (design 01, "Guardrails"):
  only `team` posts are log entries or questions, a `human` post is the
  manager's word (it answers any earlier question on that PR), and
  `untrusted` posts are ignored, so a stranger cannot put an item on the
  manager's list. Agent PRs are recognised by `agentRoleOf`, not by branch
  name alone.
- **Questions** are lines like `Ben to confirm: …` or `**For Ben:** …` in a
  team post made after the PR's last human post.
- **"Since your last visit"** comes from one cookie holding two times (when
  the previous visit ended, and the last request), so the minute-by-minute
  reload does not move it; a 30-minute gap starts a new visit. First visit:
  the last 24 hours. No server-side state.
- **Next run** is computed from the config's schedule. It cannot see a stopped
  timer, which is why an agent well past its schedule is flagged instead
  ("hasn't run for 10 h; it should run every hour at :50").

### The effective prompt

`prompts.preamble` (every role) and `prompts.authorPreamble` (authors only) in
`crew.yaml` name the files a session reads before its role's own prompt
(wayfinder: `scripts/agents/rules.md`, then `author.md`). `crew check` errors
if either is missing. The role page shows all parts, in order, each folded.
The editor edits only the role's own file.

### The editor's preview

Given the current config text, the tree and the prompts at the ref, and an
edit, the preview computes:

1. the new config text, made by editing the YAML document (`yaml`'s
   `parseDocument`), so comments, ordering and quoting survive: only keys
   whose values differ are touched, a list is edited in place reusing the
   node of every entry that stays, and an untouched document prints back
   byte for byte, so the PR diff is exactly the manager's change;
2. `parseConfig` errors, if any (then nothing else is shown);
3. `checkProject` on the new config, reported as problems *introduced* and
   *resolved* relative to the current config (a new prompt file counts as
   existing, since the PR adds it);
4. the would-be PR: branch, base, title, body and a unified diff per file.
   A lane is prose, so a lane change shows as `lane rewritten` and its
   wording in the config's diff.

The PR body says what changed field by field, the check delta, and that a
human made the change through the dashboard.

## Run logs: an interface, with a wayfinder adapter

Views read runs through `RunSource`:

```ts
interface RunSource {
  listRuns(): Promise<RunSummary[]>;          // newest first
  getRun(id: string): Promise<RunDetail | null>;
  readTranscript(runId: string, sessionId: string): Promise<string | null>;
}
```

A run is one orchestrator invocation; it holds loop events (label changes,
escalations, flags for a human, WIP-limit skips, lock skips, fatal errors) and
sessions (one agent invocation each: agent, model, mode, exit status, cost,
parsed result). Sessions name an agent by its title (`security-engineer`);
the view model maps titles back to role keys through the config.

`WayfinderRunSource` reads `run-loop.sh`'s layout:
`<dir>/<date>/<HHMMSS>-<cmd>/` with `loop.log`, `<HHMMSS>-<agent>.task`,
`.jsonl`, `.stderr`. Its parsing is pure (`parseLoopLog`) and tested on real
line shapes, including the older `cost=` spelling and `<no RESULT line>`.
Run and session ids are validated against a strict pattern before they touch
the filesystem. When crew writes its own logs, it gets a second adapter; the
views do not change.

Transcripts are parsed leniently (the devShell hook prints non-JSON lines into
the stream) into assistant text, tool calls, tool results and the final
result, each truncated for display.

## Struggle signals

Per role, over the runs on disk and the open PRs:

- sessions whose result is `blocked`, with the reason;
- `changes` verdicts the reviewer gave on the role's PRs (a PR is the role's
  when one of its sessions opened or updated it, or the loop adopted it for
  that agent);
- escalations (`#N escalated: …`) and flags for a human on its PRs;
- sessions with a non-zero exit, or with no `RESULT:` line; a session with
  no end line at all (still running, or the orchestrator was killed) is
  listed apart as *unfinished* and not counted against the role;
- **the PRs the reviewer judged outside its lane**, from the loop's
  "flagged for a human" reasons (older runs' "files outside the lane" reasons
  count too). On wayfinder this is the sharpest signal there is: the security
  role's PRs repeatedly reached into `wayfinder-driver-core` and
  `libs/wayfinder/src/lib.rs`, which says either the lane says too little or
  the prompt lets it wander;
- cost per day.

The team page's *signals* count is blocked + failed + `changes` verdicts +
escalations. Flags are listed on the role page but not counted, because a
gate flag is by design (every security PR touches the keys gate).

These sit on the role page above the prompt. A future step is a "propose a
prompt edit" button that hands Claude the prompt plus this evidence and fills
the editor with its suggestion; it would go through the same preview and the
same PR path, so it needs no new trust. Designed, not built.

## Security

- **Bound to 127.0.0.1.** Not configurable in this version.
- **Host check**: requests whose `Host` is not `localhost`, `127.0.0.1` or
  `[::1]` (any port, since the tunnel's local port is the manager's choice)
  are refused, which defeats DNS rebinding.
- **CSRF**: every POST must carry the per-process random token embedded in the
  page's form (compared in constant time), and if it sends `Origin` or
  `Sec-Fetch-Site`, they must be same-origin and local. POST bodies are capped
  at 1 MiB.
- **Escaping**: every page is built with an `html` tagged template that
  escapes every interpolation unless it is already a `SafeHtml` built the same
  way. Prompts, transcripts, PR titles, review bodies and log lines are text
  written by agents and by strangers on GitHub; none is rendered as Markdown
  or HTML. A strict Content-Security-Policy (`default-src 'none'`; scripts
  only from this server, never inline: the backlog board's) backs this up.
- **Secrets**: the App key is loaded only through the existing `access()`
  path for `computeStatus`; nothing renders or logs credentials, environment
  variables or request bodies.
- **Writes**: the server never writes to the control repo's checkout. Its
  only GitHub write is a proposal's branch and pull request, and only when
  started with `--open-prs`.

## Dependencies

None added. `node:http` serves, `yaml` (already a dependency) edits the
config document, and the diff is a small LCS in `src/dashboard/diff.ts`
(prompts and configs are a few hundred lines). A framework would add a build
step or a large tree for what is a handful of routes.

## Deferred

- **The rest of the real-PR decision** (Ben, 2026-11-28). Built: PRs open
  under the manager's own `gh` login (`--open-prs`). Still to do: the config
  moves to `.crew/crew.yaml` in the control repo, which ends dev mode; the
  principal does not review config PRs; loopback-only with no login stays.
- **The backlog board's open PRs.** Proposing the same bean twice opens two
  PRs that conflict on `updated_at`; the board does not yet read open
  `crew-beans/` PRs to warn.
- **Editing the shared preambles** from the editor (they are shown, not
  editable, today).
- **Reading systemd timers** so "next run" reflects a stopped timer rather
  than only the configured schedule.
- **Multi-repo projects.** The tree is read for the control repo only; other
  repos are reported as unchecked (as `crew check` does without
  `--checkout`). wayfinder's run logs name PRs by number without a repo, so
  PR attribution in stats assumes one repo.
- **Proposals are kept in memory**, lost on restart. They are a preview of a
  PR, not state; the real record will be the PR itself.
- Fetching the ref from the dashboard; starting/stopping runs; Claude-proposed prompt edits; crew's own run-log
  adapter; authentication beyond "whoever can reach 127.0.0.1".
