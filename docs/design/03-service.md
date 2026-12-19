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
    checkout: ~/sources/wayfinder         # default: <stateDir>/repo, cloned on first start
    stateDir: ~/.local/state/wayfinder-agents
    worktrees: ~/sources/wt-agent-{role}
    unitPrefix: wayfinder-agents-
```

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
4. Does `poke` in-process, starting the waiting role's unit the same way.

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
- The Nix module's `authors` and `schedule` are gone; an old config fails
  with a pointer to crew.yaml. The host lists `repo`s and, optionally, paths.
- A leftover unit file with a run's name (the old timers' services) blocks
  that run; the service says which file.
- Cloning a missing checkout uses gh's credential helper, so a private
  control repo needs a `gh` login on the host, or an existing checkout.
- M4 (event triggers) has a home now: a webhook handler in the service would
  replace poke's polling without a second process.
