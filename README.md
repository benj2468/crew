# crew

A team of headless Claude Code agents working together on one project.
Each agent owns a lane of the code, a reviewer agent drives every pull request to
a verdict, and a human signs off and merges. crew is the orchestrator: who runs
when, the guardrails, and the loop's state (kept on GitHub, not on disk).

Extracted from the agent team that runs on
[wayfinder](https://github.com/benj2468/wayfinder). Status: design. Start with
[`docs/design/01-architecture.md`](docs/design/01-architecture.md).
