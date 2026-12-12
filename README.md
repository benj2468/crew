# crew

A team of headless Claude Code agents working together on one project.
Each agent owns a lane of the code, a reviewer agent drives every pull request to
a verdict, and a human signs off and merges. crew is the orchestrator: who runs
when, the guardrails, and the loop's state (kept on GitHub, not on disk).

## Use

```bash
npm install
npm run crew -- check  --root <control-repo> [--config <crew.yaml>]   # validate prompts and gates
npm run crew -- status --root <control-repo> [--config <crew.yaml>]   # open agent PRs and their loop state
npm run crew -- dry-run    review | work <role> | poke                # what the loop would do next; changes nothing
npm run crew -- work <role> --root <control-repo>                      # review pass, one authoring session, review pass
npm run crew -- review     --root <control-repo>                      # drive every waiting agent PR through review
npm run crew -- sweep      --root <control-repo>                      # the reviewer's daily sweep
npm run crew -- poke       --root <control-repo> [--unit-prefix <p>]  # start <p><role>.service for roles a human is waiting on
npm run crew -- app create [--name <n>]                               # create crew's GitHub App (once)
npm run crew -- app check  --root <control-repo>                      # App installed everywhere, permissions exact
npm run crew -- serve      --root <control-repo> [--port 4177]        # the dashboard, on 127.0.0.1 (design 02)
npm test
```

With `github: {app: <slug>}` in `crew.yaml`, crew talks to GitHub as that App,
reading its key from `$CREW_APP_DIR` or `~/.config/crew/apps/<slug>/`.
Without it, crew uses your own `gh` login.

Each author's **lane** is prose in `crew.yaml`: what it owns and where its
edges are. The reviewer is given every lane, judges whether a PR leaves its
author's, and marks an approval `lane=out` when it does, which sends it to a
human. When a PR touches what another role owns, the reviewer brings that
role in for a peer review.

The reviewer's verdict is the only one, but it can ask other author roles
for a read-only **peer review** first (`peers=<role>` on its verdict marker),
and so can an author or a human, with a PR comment whose first line is
`<!-- crew-review-request role=<role> -->`. A peer answers with
`<!-- crew-peer-review role=<role> sha=<head> verdict=approve|concerns|none -->`.
See design 01, "Communication" and "Lanes".

[`examples/wayfinder/crew.yaml`](examples/wayfinder/crew.yaml) describes
wayfinder's live team. `status` against it matches `run-loop.sh status`,
and `dry-run` matches `DRY_RUN=1 run-loop.sh` for `review`, every `work <role>`
and `poke`.

## Deploy on NixOS

The flake's `nixosModules.default` runs a team from systemd user timers, with
crew built from this repo (`packages.default`). Each `schedule` entry becomes a
`<unitPrefix><key>` service and timer: an author role runs `crew work <role>`,
and `review`, `sweep` and `poke` run themselves.

```nix
# flake inputs: crew.url = "github:benj2468/crew";
imports = [ inputs.crew.nixosModules.default ];
nixpkgs.overlays = [ inputs.crew.overlays.default ];  # pkgs.crew, which the module runs and puts on PATH
services.crew = {
  enable = true;
  user = "alice";
  projects.myproject = {
    root = "/home/alice/src/myproject";           # its .crew/crew.yaml is read at origin/HEAD
    authors = [ "backend" "frontend" ];           # the author roles in that crew.yaml
    schedule = {
      backend = "*-*-* *:00:00";
      frontend = "*-*-* *:30:00";
      sweep = "*-*-* 23:30:00";
      poke = "*:0/3";
    };
    path = [ pkgs.cargo ];                        # whatever sessions' builds need
  };
};
```

The user needs a `claude login`, and the App's key in
`~/.config/crew/apps/<slug>/` if the config names one. The module turns on
linger, which each session's memory cap needs, and nix-ld, which the Agent
SDK's native Claude Code binary needs. Set `services.crew.claudeExecutable`
to run another Claude Code build instead. `nix flake check` evaluates the
module against a sample project.

## Background

Extracted from the agent team that runs on
[wayfinder](https://github.com/benj2468/wayfinder). Status: design. Start with
[`docs/design/01-architecture.md`](docs/design/01-architecture.md).
