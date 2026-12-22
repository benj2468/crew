# 03: crew service

Status: Proposed (2026-12-19)

## Problem

A host ran a team by repeating it in Nix: `authors` listed the roles that
crew.yaml already lists, and `schedule` gave each one a systemd timer, while
crew.yaml carried a `schedule:` of its own that nothing read. The two copies
drifted (wayfinder's crew.yaml still scheduled the roles the hardware freeze
had turned off on the host), and changing when a role runs, or adding one,
took a rebuild of the host rather than a PR to the project.

## Decision

`crew service` is one long-running process per host. It is told only where
each project's control repo is; everything about a team, its schedule
included, comes from that repo's crew.yaml at the default branch, as the
config and prompts already did (design 01, "Config").

```yaml
# service.yaml
projects:
  - repo: benj2468/wayfinder             # the control repo; nothing else is required
    stateDir: ~/.local/state/wayfinder-agents
    unitPrefix: wayfinder-agents-
```

The service owns its copy of each repo: a clone in `<stateDir>/repo`, with
each role's worktree added to that clone under `<stateDir>/worktrees/<role>`.
It is never pointed at an operator's checkout. Under the timers it was, and
the agents' worktrees hung off it, so every branch an agent had checked out
was locked there and the operator could not check it out.

The worktrees persist between runs, though each session starts from a reset,
cleaned tree. What persists is their build caches. A fresh checkout per run
was considered and rejected: wayfinder's shared Rust `target` alone is 19 GB,
so every hourly run would start with a cold build, paid for in session time
and budget.

Every `pollSeconds` (30) the service:

1. Fetches each repo that is due (`fetchMinutes`, 5) and reads its crew.yaml
   again. A change merged to the team or its schedule takes effect within
   minutes, with no rebuild. A config that no longer parses is logged and the
   last good one kept, so a bad merge cannot stop a running team.
2. Finds the `schedule:` keys due since they last fired (`dueKeys`). The
   record is `<stateDir>/service-schedule.json`. A slot missed while the host
   slept fires once on waking, as `Persistent=` timers did. A key seen for the
   first time waits for its next slot rather than firing at once, so starting
   the service, or adding a role, does not start everything together.
3. Starts each due run as a **transient user unit**,
   `systemd-run --user --unit <unitPrefix><key> --collect`:
   - The unit's name is the dedupe. systemd will not load a second unit of
     that name, so a role is never started twice, as with the timers.
   - It outlives the service, so a restart or an upgrade never cuts a run
     short (the old units' `restartIfChanged = false`).
   - It keeps the names the timers used, so `systemctl --user status` and
     `journalctl --user -u` work as before.
   - It gets `RuntimeMaxSec=<timeout>`, and only the environment a run needs
     (`jobEnv`), never the operator's GitHub tokens.
4. Does `poke` in-process, starting the waiting role's unit the same way,
   and `<unitPrefix>review` when a PR is waiting for a review pass.

**Only agents' turns are scheduled (2026-12-22).** Reviewing and fixing
follow from events. `crew work <role>` runs that role's session and, still
holding the lock, a review pass if any PR is then waiting, so what the agent
opened goes straight to the reviewer. The pass is a run of its own. Within
it the hand-offs are immediate: a peer runs as soon as the reviewer asks for
it, and the author answers changes. Poke covers what no turn's end does: a
human's push or hand-back, or a pass that died. It starts a pass at once for
anything new, but retries a step that a pass left unchanged only hourly, so a
session that keeps failing is not paid for every three minutes. Before this,
every turn ran the review pass before and after its own session, which put
the team's reviews in whichever agent's run came next and held up its work.
A project without `poke` in its schedule still gets the pass after each turn.

Runs still take crew's own lock, so the service only decides when to start
them; everything a run does is unchanged. On a host with no systemd user
manager, runs are child processes of the service instead, and end with it.

`crew service --plan` prints each project's config source and next runs
without fetching or starting anything. Use it to check a switch over from
timers.

## Consequences

- crew.yaml's `schedule:` is now what runs, so `parseConfig` rejects an
  expression `nextRun` cannot read.
- Times are the host's local zone, as cron's are.
- The Nix module's `authors`, `schedule` and `checkout` are gone; an old
  config fails with a pointer to what replaced each. The host lists `repo`s
  and, optionally, where their state lives.
- A leftover unit file with a run's name (the old timers' services) blocks
  that run; the service says which file.
- The clone uses gh's credential helper, so a private control repo needs a
  `gh` login on the host. It is retried at every fetch until it succeeds.
- M4 (event triggers) has a home now: a webhook handler in the service would
  replace poke's polling without a second process.
- The dashboard reads what the service keeps: `crew serve --service` shows
  every listed project from the service's clones and runs (design 02), and
  the module runs it as a second unit, `crew-dashboard`, with
  `serveDashboard`. It stays out of this process, so a dashboard failure
  never stops a run, and the service never answers HTTP.
