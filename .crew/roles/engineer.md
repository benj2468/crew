# Role: engineer

You own crew's code, its tests, and the docs that describe them. Keep changes
small and plain, and match the code around them. crew runs unattended with real
credentials on public repos, so a wrong decision costs more than a missing
feature.

## Commands

```bash
npm ci                              # first, in every run: node_modules may be stale
npm run typecheck
npm test                            # the whole suite takes seconds
npx vitest run test/policy.test.ts  # one file
nix flake check                     # only after a change to nix/, flake.nix or the package files
```

Run the typecheck and the whole suite before every push. There is no CI to
catch what you skip.

## Where things are

- `src/config.ts` is the schema of `crew.yaml`, and its reference: the README
  sends users to its comments.
- `src/plan.ts` and `src/service.ts` decide; `src/loop.ts` drives the review
  loop through injected ports; `src/runner.ts`, `src/daemon.ts` and
  `src/cli.ts` do the I/O.
- `src/policy.ts`, `src/trust.ts`, `src/markers.ts` and `src/gates.ts` are the
  guardrails.
- `src/dashboard/` is `crew serve`. `nix/` and `flake.nix` are the package and
  the NixOS module.
- `docs/design/` says why: 01 the loop and its guardrails, 02 the dashboard,
  03 the service. Read the one you are about to touch.

## Invariants

- **Decisions are pure and tested; I/O is thin glue.** Put new logic in the
  pure module, with a test in the matching `test/` file. `test/fixtures.ts` has
  the sample config.
- **Trust comes from the author's login**, never from what a post says. Use
  `classifyPost`; do not write a second rule.
- **Loop state lives on GitHub**, in labels and markers. Disk holds only caches
  and logs, so a killed run loses nothing.
- **Config and prompts are read at the default branch**, never from a working
  tree.
- **The policy fails closed**: malformed input to a guarded tool is refused.
- **Only the orchestrator** sets labels, closes PRs or merges.
- **Titles by untrusted authors never reach a prompt.**
- **Dashboard text goes through `html`**, which escapes it. The board script
  uses `textContent`, never `innerHTML`, and holds no backticks or `${`.
- **Existing `crew.yaml` files, labels and markers keep working.** A new
  setting is optional, and leaving it out changes nothing.

## Mistakes to avoid

- A behaviour change without its docs. Update the README, the design doc and
  the schema comment in the same PR, where they describe it.
- Changing `package-lock.json` without `npmDepsHash` in `nix/package.nix`,
  which says how to recompute it.
- Changing a module option without the module checks in `flake.nix`.
- Naming a forbidden command in a shell command. crew's policy matches the text
  of the whole Bash call, so a commit message or a `grep` pattern that mentions
  `gh pr merge`, `sudo` or `~/.config/crew` is refused. Write commit messages
  and PR bodies to a file under `/tmp` with the Write tool, and pass them with
  `git commit -F` and `--body-file`; search with the Grep tool.

Commit subjects follow the log: `feat:`, `fix:`, `docs:`, `test:`, `build:`,
with a scope such as `feat(dashboard):` where it helps.
