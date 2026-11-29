# 02: the crew dashboard

Status: Proposed (2026-11-28)

## Why

crew's state is spread over four places: `crew.yaml` and the role prompts on
the control repo's default branch, the project's file tree (what the lanes
actually cover), GitHub (PR labels and review markers) and the run logs on the
host. A manager improving a team has to hold all four in their head: "the
firmware agent keeps getting `changes` verdicts; what does its prompt say;
does its lane even include the crate it keeps editing?" The dashboard puts
them on one screen, and turns an improvement into a pull request a human
merges.

It is for one reader: the team's human manager (on wayfinder, Ben). It is not
a multi-user web app and has no accounts.

## Goals

1. **Team view.** Every role with its kind, model, budget, schedule, lane size
   and recent results, plus `crew check`'s findings, computed live.
2. **Lane view.** What each lane owns over the real tree, which paths are
   shared, which are in no lane, which gates trip where, and any overlap.
3. **Role editor.** Create a role or edit one (model, budget, title, lane,
   schedule, prompt), validated by the same `parseConfig` and `checkProject`
   the CLI uses, with a preview of how the edit moves lane ownership.
4. **Observe.** The PR pipeline (`computeStatus`: state, rounds, last verdict),
   and agent runs: per-role recent sessions, results
   (`noop`/`opened`/`updated`/`reviewed`/`blocked`), cost per role per day,
   transcripts.
5. **Fix up an agent.** On a role's page, next to its prompt: blocked runs,
   `changes` verdicts on its PRs, escalations, sessions that ended without a
   result line or with a non-zero exit. The evidence for what to change in the
   prompt sits beside the prompt.

Non-goals for now: starting or stopping runs, editing labels, merging, any
GitHub write other than the (deferred) config PR.

## Where it runs and how it is reached

`crew serve --root <control-repo> [--config <file>] [--port 4177]` starts a
plain `node:http` server **bound to 127.0.0.1 only**. The manager reaches it
over an SSH tunnel:

```bash
ssh -N -L 4177:127.0.0.1:4177 <host>     # then open http://localhost:4177/
```

It runs on the same box as the agents because that is where the run logs are,
and because it needs the same read access to GitHub that `crew status` has.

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
- **In this version the only `PrClient` is a recording fake.** Proposing
  records the calls the real client would make and shows the would-be PR
  (branch, base, per-file diff, body) on `/proposals`. Nothing is pushed.
  Wiring a real client is deferred (see below).

`--config` (as used with `examples/wayfinder/crew.yaml`) reads the config from
a file outside the control repo. That is a development mode: the dashboard
says so in its header, and a proposal in that mode targets `.crew/crew.yaml`
in the control repo as a new file, with a warning, because that is where
`crew` would look for it.

## Views

| Path | What |
|---|---|
| `/` | Team: role table, limits, gates, live `crew check` results, open PR count per role, the last 7 days' results and cost per role. |
| `/lanes` | Lane ownership over the tree at the ref: per role, file count and a directory breakdown; shared paths; unowned top-level directories; gates and the files each covers; overlaps. |
| `/roles/<name>` | One role: config, prompt (escaped, as text), its struggle signals, recent sessions, its open PRs. |
| `/roles/<name>/edit`, `/roles/new` | The editor form. **Preview** validates and shows the result; **Propose** records the PR. |
| `/prs` | The PR pipeline from `computeStatus`, grouped by loop state. Cached for 60 s; `?refresh=1` re-reads. A GitHub failure is shown, not fatal. |
| `/runs` | Runs, newest first, filterable by role and result; cost per role per day. |
| `/runs/<date>/<run>` | One run: the orchestrator's decisions, each session with its task and result. |
| `/runs/<date>/<run>/<session>` | A session's transcript, rendered from stream-json. |
| `/proposals` | The proposals recorded since the server started. |

Pages are server-rendered HTML with one stylesheet. There is no JavaScript:
`<details>` covers expansion, and forms post. A live lane preview while typing
would be the first reason to add a script.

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
4. the lane change: files the role gains and loses, and overlaps it creates;
5. the would-be PR: branch, base, title, body and a unified diff per file.

The PR body says what changed field by field, the lane impact, the check
delta, and that a human made the change through the dashboard.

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
- **the files it keeps touching outside its lane**, tallied across PRs from
  the loop's "flagged for a human" reasons. On wayfinder this is the sharpest
  signal there is: the security role's PRs repeatedly reach into
  `wayfinder-driver-core` and `libs/wayfinder/src/lib.rs`, which says either
  the lane is drawn too tight or the prompt lets it wander;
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
  or HTML. A strict Content-Security-Policy (`default-src 'none'`, no
  scripts) backs this up.
- **Secrets**: the App key is loaded only through the existing `access()`
  path for `computeStatus`; nothing renders or logs credentials, environment
  variables or request bodies.
- **No writes**: the server never writes to the control repo or to GitHub in
  this version.

## Dependencies

None added. `node:http` serves, `yaml` (already a dependency) edits the
config document, and the diff is a small LCS in `src/dashboard/diff.ts`
(prompts and configs are a few hundred lines). A framework would add a build
step or a large tree for what is a handful of routes.

## Deferred

- **A real `PrClient`** (Octokit: create ref, commit files via the contents
  API, open PR), and which identity opens the PR: the operator's `gh` login
  (a human-authored change, opened as the human) rather than the agents' App,
  so agent and human changes stay distinguishable. Needs Ben's call.
- **Prompt composition.** wayfinder's real system prompt is `rules.md` +
  `author.md` + the role file; crew's config names only the role file, so the
  editor edits only that file. Editing the shared preamble needs the config to
  name it first.
- **Multi-repo projects.** The tree is read for the control repo only; other
  repos are reported as unchecked (as `crew check` does without
  `--checkout`). wayfinder's run logs name PRs by number without a repo, so
  PR attribution in stats assumes one repo.
- **Proposals are kept in memory**, lost on restart. They are a preview of a
  PR, not state; the real record will be the PR itself.
- Fetching the ref from the dashboard; starting/stopping runs; a live lane
  preview while typing; Claude-proposed prompt edits; crew's own run-log
  adapter; authentication beyond "whoever can reach 127.0.0.1".
