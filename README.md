# crew

A team of headless Claude Code agents working together on one project.
Each agent owns a lane of the code, a reviewer agent drives every pull request to
a verdict, and a human signs off and merges. crew is the orchestrator: who runs
when, the guardrails, and the loop's state (kept on GitHub, not on disk).

## Use

```bash
npm install
npm run crew -- check  --root <control-repo> [--config <crew.yaml>]   # validate lanes, prompts, gates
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

[`examples/wayfinder/crew.yaml`](examples/wayfinder/crew.yaml) describes
wayfinder's live team. `status` against it matches `run-loop.sh status`,
and `dry-run` matches `DRY_RUN=1 run-loop.sh` for `review`, every `work <role>`
and `poke`.

## Background

Extracted from the agent team that runs on
[wayfinder](https://github.com/benj2468/wayfinder). Status: design. Start with
[`docs/design/01-architecture.md`](docs/design/01-architecture.md).
