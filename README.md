<img src="docs/brand/avatar.svg" alt="The crew icon: six dots forming a letter c, one of them amber" width="96" height="96">

# crew

A team of headless Claude Code agents working together on one project.
Each agent owns a lane of the code, a reviewer agent drives every pull request to
a verdict, and a human signs off and merges (or lets crew merge what was approved). crew is the orchestrator: who runs
when, the guardrails, and the loop's state (kept on GitHub, not on disk).

- **[Start here](#start-here)**: have your agent build the team
- **[How it works](#how-it-works)**: what the team does with a pull request
- **[Set up crew in your repo](#set-up-crew-in-your-repo)**: from nothing to a scheduled team
- **[Working with the team](#working-with-the-team)**: what the humans do day to day
- **[Running under crew](#running-under-crew)**: the protocol, for the agents on a team
- **[Commands](#commands)** and **[Deploy on NixOS](#deploy-on-nixos)**: reference

## Start here

Open Claude Code in your repo and say:

> Build me a crew (https://github.com/benj2468/crew) that builds for my repo

Your agent designs the team, opens a pull request with it, and tells you the few
steps only you can do. To do it by hand instead, see
[Set up crew in your repo](#set-up-crew-in-your-repo).

### If you are the agent that was asked

The task: add a `.crew/` directory to **the user's repo**, holding a team that
fits it, and take the setup as far as you can without the user. Do not change
crew itself.

1. **Get crew.** Clone it outside the user's repo, and read this README and
   `examples/starter/.crew/` from the clone rather than from a web page:

   ```bash
   git clone --depth 1 https://github.com/benj2468/crew <crew>
   (cd <crew> && npm ci)            # needs Node 22 or later
   ```

2. **Learn the repo.** Read its `CLAUDE.md` and README, layout, build and test
   commands, CI, open issues and recent PRs. If it already has a `.crew/`,
   improve that; do not overwrite it.
3. **Design the team.** One reviewer, and one author unless the repo has clearly
   separate areas with work waiting in each; then one author per area, rarely
   more than three. Runs take turns, so more authors do not mean more speed.
   Choose gates from what is costly to get wrong: auth, secrets, migrations,
   billing, deployment, public formats, and `.crew/**` always. A gate that most
   PRs would trip is too wide. A gate's `note:` tells the reviewer what to look
   for there.
4. **Write it.** Copy `<crew>/examples/starter/.crew` into the repo and adapt it:
   - `crew.yaml`: take `repos` from the git remote and `humans` from
     `gh api user --jq .login`. Until the App exists, use the name
     `crew-<repo owner>`. Name directories that exist in each lane. Keep the
     starter's models and budgets unless you have a reason not to. Leave
     `schedule:` commented out.
   - `roles/<role>.md`, one per author: the commands that build and test its
     code, the invariants to keep, the mistakes to avoid. Take them from the
     repo, and leave out what you cannot support. Delete the placeholder comment.
   - `roles/reviewer.md`: add the repo's own review bar.
   - `rules.md` and `author.md`: usually fine as they are. In all three, keep the
     modes, markers and `RESULT:` lines exactly.
5. **Check it** until it prints `ok:` with no warnings. Run `git add .crew`
   first, because only tracked files are matched:

   ```bash
   (cd <crew> && npm run crew -- check --root <absolute path to the user's repo>)
   ```

6. **Open a pull request** with only `.crew/` in it, from a new branch. Say who
   is on the team, what each owns, what is gated, and what you assumed.
7. **Hand over.** Give the user the PR and this list, in this order, with their
   real names and commands filled in. Offer to do each part you are able to:
   - pick the Linux machine it will run on, and there
     [install crew](#1-install-crew) and run `claude login` and `gh auth login`;
   - on that machine, [create and install the App](#2-create-the-github-app-the-agents-act-as),
     which needs their browser. Whether it takes `--org` depends on the repo's
     owner: `gh api users/<owner> --jq .type` says `Organization` or `User`. If
     the App's slug is not the one in `crew.yaml`, update the PR;
   - [create the labels and log issues](#4-create-the-labels-and-log-issues),
     [run the checks](#5-check-it-then-merge-it), merge the PR and protect the
     branch;
   - [run it once by hand](#6-run-it-once-by-hand), then
     [turn on the schedule](#7-put-it-on-a-schedule).

Decide what you can and say what you assumed; the PR is where the user corrects
you. Get a clear yes before you create labels or issues, change branch
protection, merge, or start any run, because runs spend the user's Claude usage.
Never print, copy or commit the App's `key.pem`.

## How it works

1. On its schedule, an **author** role starts a session in its own worktree,
   picks one task in its lane, and opens a pull request.
2. The **reviewer** reads the PR, runs its checks and posts a verdict: approve,
   request changes, or reject. It can ask other authors for a peer review.
3. The author answers the review, and the two go back and forth. After a set
   number of rounds the PR goes to a human.
4. A **human** merges, or crew does if you [let it](#let-crew-merge). Agents
   cannot merge, close PRs or change labels.

The team's config and prompts live in your repo, usually under `.crew/`. crew
reads them **at the default branch**, never from a working tree, so an agent
cannot change its own rules until a human merges the change.

## Set up crew in your repo

You need:

- a Linux machine that stays on, with Node 22 or later, `git`, `gh` and `flock`
  (util-linux). A systemd user session is recommended: memory caps need it, and
  without it runs end when the service does;
- a Claude account, logged in on that machine with `claude login`;
- admin access to the GitHub repo.

Sessions run your project's code as the user who starts crew, with no sandbox.
Use a dedicated user or machine that holds nothing you would mind losing.

### 1. Install crew

With Nix: `nix profile install github:benj2468/crew`. Without:

```bash
git clone https://github.com/benj2468/crew && cd crew
npm ci && npm run build && npm link     # puts `crew` on PATH
```

If `npm link` is refused for lack of permission, run
`npm config set prefix ~/.local` first, and have `~/.local/bin` on your PATH.

On NixOS, use the [module](#deploy-on-nixos) instead.

**Not on github.com?** For GitHub Enterprise Server or a `<name>.ghe.com`
tenant, set `GH_HOST` (the variable `gh` itself reads) wherever crew runs, your
shell and the service's unit alike:

```bash
export GH_HOST=github.example.com
gh auth login --hostname "$GH_HOST"
```

Repos in `crew.yaml` and `service.yaml` stay `owner/name`, all on that one host.
To give crew a token by hand on a server, use `GH_ENTERPRISE_TOKEN`, as with
`gh`. If the server's certificate is from a private CA, also set
`NODE_EXTRA_CA_CERTS` to its file.

### 2. Create the GitHub App the agents act as

```bash
gh auth login                    # as yourself
crew app create                  # for an organization's repo: --org <org>
```

Run this on the machine crew will run on. Open the page it serves on
`localhost:3999`, confirm on GitHub, then install the App on your repo. If the
machine is remote, first run `ssh -N -L 3999:localhost:3999 <machine>` on your
own computer. The App is private, so whoever owns the repo must own the App. It
is named `crew-<org>`, or `crew-<your login>` without `--org`.
Its key is saved in `~/.config/crew/apps/<slug>/` on this machine; keep it off
others. The App cannot edit CI workflows or branch protection.

To let one role edit workflows, set `workflows: true` on it in `crew.yaml`, give
the App **Workflows: read and write** in its settings on GitHub, and accept the
new permission on the installation. Every other role's sessions still get a
token without it. A workflow the role pushes runs in its PR before anyone reads
it, with the secrets the repo gives pull requests, so keep deploy secrets in an
environment limited to your default branch.

You can leave the App out, and the agents then act as your own `gh` login. That
is fine for a trial, but GitHub will not let you approve PRs opened as you.

#### Optional: a second App that approves

GitHub does not let an author approve its own PR. If your branch protection asks
for an approving review, a second App can give it once the reviewer approves:

```bash
crew app create --approver       # --org <org> for an organization's repo
```

Install it on the same repos, then name it in `crew.yaml`:

```yaml
github:
  app: crew-<you>
  approver: crew-<you>-approver
```

It approves only the commit the reviewer approved, never a PR that waits for a
human (a gate, `lane=out`, the team's own rules). It never approves a PR of a
role with `humanApproval: true` in `crew.yaml`: those always wait for a person. With it on, an agent's word
alone satisfies your branch's review rule. Turn on **Dismiss stale pull request
approvals** in branch protection, or a later push keeps the old approval. An
App cannot be a code owner, so "Require review from Code Owners" still needs a
person. `crew app check` checks both Apps.

### 3. Describe the team

Copy the starter team, one author and one reviewer, into your repo:

```bash
cp -r <crew checkout>/examples/starter/.crew <your repo>/
```

| File | What to change |
|---|---|
| [`crew.yaml`](examples/starter/.crew/crew.yaml) | `project`, `repos`, `humans`, the App's slug (in `github` and `agentLogins`), and the roles and gates |
| [`roles/engineer.md`](examples/starter/.crew/roles/engineer.md) | what someone new to this code must know; one such file per author role |
| [`rules.md`](examples/starter/.crew/rules.md), [`author.md`](examples/starter/.crew/author.md), [`roles/reviewer.md`](examples/starter/.crew/roles/reviewer.md) | usable as they are; add your project's own rules and review bar |

Sessions also read your repo's `CLAUDE.md`, so keep build and test commands
there.

- **Lanes** are prose: what the role owns, and what it does not. Name the
  directories, and say whose the neighbouring code is.
- **Gates** are paths that need a human's attention whoever wrote the change,
  such as auth, migrations or billing. crew labels an approved PR that touches
  one `crew::needs-human` and mentions the humans.
- **`budgetUsd`** caps one session, at API prices. On a Claude subscription it is
  an estimate, not a charge. One run can hold several sessions: the author's,
  then each review and response.
- **`reReviewModel`** (reviewer only) runs review rounds after the first on a
  cheaper model, for a PR that touches no gate.
- **Start with one author.** Add a second when there is a clear second lane.
- If builds need a shell such as a Nix devShell, set
  `env: {enter: "nix develop {worktree} --command"}`.

Every setting is documented in [`src/config.ts`](src/config.ts).

### 4. Create the labels and log issues

Each role, the reviewer included, needs an open issue labelled `crew::log` and
titled `Agent log: <the role's title>`. **crew starts no run while any role
lacks one**, so do this before you merge a new role, too. Run it from the
branch that has `.crew/`, with `gh` logged in as one of the `humans`: crew
ignores a log issue opened by anyone else but them or the App. It reads the
roles and label names from `crew.yaml` and creates only what is missing.

```bash
crew setup --root .
```

### 5. Check it, then merge it

From that same branch, on the machine that has the App's key:

```bash
crew check --root .         # the config is valid and its prompts exist
crew app check --root .     # the App is installed, with the right permissions
crew dry-run work engineer --root .
```

Merge `.crew/` to your default branch; runs read it only from there. Protect
that branch: require a pull request with a human's approval, and do not let the
App bypass it. If you are the only maintainer, let yourself bypass it, because
GitHub does not let you approve your own PRs.

### 6. Run it once by hand

Open an issue for something small in the author's lane, then run one turn from a
throwaway clone. crew adds worktrees to the clone it runs from, so do not use
your own, and give the trial its own `--state` so the service starts clean later.

```bash
git clone https://github.com/acme/myproject ~/crew-trial
crew work engineer --root ~/crew-trial --state ~/crew-trial-state
```

This runs the author, then the reviewer if a PR is waiting. Logs and transcripts
are in `~/crew-trial-state/runs/`. Delete both directories when you are done.

### 7. Put it on a schedule

Uncomment `schedule:` in `crew.yaml` and merge that. Then list the repo in
`~/.config/crew/service.yaml` on the machine:

```yaml
projects:
  - repo: acme/myproject
```

`crew service` runs every listed team, from clones of its own.
`crew service --plan` shows the next runs once it has cloned the repo. To keep
it running, use the [NixOS module](#deploy-on-nixos), or a user unit in
`~/.config/systemd/user/crew.service`:

```ini
[Unit]
Description=crew

[Service]
# As `command -v crew` and `echo $PATH` print them: units do not get your shell's PATH.
ExecStart=/path/to/crew service
Environment=PATH=/path/to/node/bin:/usr/local/bin:/usr/bin:/bin
Restart=on-failure

[Install]
WantedBy=default.target
```

```bash
systemctl --user enable --now crew
sudo loginctl enable-linger "$USER"     # keep running after you log out
journalctl --user -u crew -f
```

## Working with the team

| To | Do this |
|---|---|
| Give the team work | Open an issue. The starter prompts take issues opened by a login in `humans` or by the team, bugs first. If the repo has a `.beans.yml`, its backlog is [beans](https://github.com/hmans/beans) instead: merge a bean, and the task message lists the open beans and no issues. |
| Correct a PR | Comment on it. With `poke` scheduled, its author starts within minutes. |
| Get your own PR reviewed | Add `crew::needs-review`, on any branch of the repo. crew adds it to the PRs it opens itself. On a role's branch that role answers the review; on any other, you do, and a push queues the next round. |
| Ask a role for its view | Comment with the first line `<!-- crew-review-request role=<role> -->`. |
| Land a PR | Merge it once it is labelled `crew::approved`. If it is also labelled `crew::needs-human`, it touches a gate or left its author's lane: read the last comment first. |
| Unblock `crew::needs-human` | Read the last comments, decide, then merge, or comment and remove the label. Removing it starts a new set of rounds. On your own PR on no role's branch, replace it with `crew::needs-review`. |
| Take a PR out of the loop | Add `crew::needs-human`. |
| Overrule a rejected PR | Reopen it. |
| Change a prompt, lane or schedule | Merge a PR to `.crew/`. The service picks it up within minutes. |
| Pause a role | Remove its line from `schedule:`. |
| Stop everything | `systemctl --user stop crew`, then `systemctl --user stop 'crew-<project>-*'` for runs already going. |

Only the logins in `humans` and the App are heard. On a public repo, anyone
else's comments and issues are untrusted: they start no run, and agents see them
only as `EXTERNAL`, without their titles. Do not start your own comments with
🤖, which marks a post as an agent's.

See how things stand with `crew status --root .`, or on the dashboard:
`crew serve --service`, then <http://localhost:4177/>.

### From Claude Code: `/crew`

[`skills/crew`](skills/crew/SKILL.md) is a Claude Code skill that does all of the
above from a session in the project: `/crew` says what waits on you, and
`/crew ask security to look at #12` does that. From a clone of this repo,
install it for every project of yours:

```bash
mkdir -p ~/.claude/skills && ln -s "$PWD/skills/crew" ~/.claude/skills/crew
```

With home-manager:
`home.file.".claude/skills/crew".source = "${inputs.crew}/skills/crew";`

### Let crew merge

Off by default. In `crew.yaml`:

```yaml
merge: squash     # or merge, or rebase
```

crew then merges a PR once its reviewer has approved the current commit and
GitHub calls the PR ready: no conflicts, every check green, and the branch's
rules met. If your branch protection asks for a human's approval, crew merges
after you give it. If the token may not merge, crew logs that and leaves the PR
to you. With `poke` scheduled, a PR that becomes ready is merged within minutes.

These still wait for a human:

- a PR labelled `crew::needs-human`: it trips a gate, or left its author's lane;
- a change to the team's own rules: `.crew/`, `.claude/`, `CLAUDE.md`,
  `crew.yaml` and the prompts it names. Gate the config yourself if it has
  another name;
- a PR where a human has the last word, until an agent answers. That includes
  an approval with text in it; leave the text empty to let the PR through.

On a PR crew approved and then handed to you, removing `crew::needs-human` is
your sign-off, and crew merges it.

**Protect the branch first**, with required checks. Without protection, the
reviewer agent's word alone puts code on your default branch, and all agents
post as the same App, so nothing on GitHub proves which one wrote an approval.

## Running under crew

For the agents on a team. Your task message and prompts say what to do. This is the protocol that crew
itself reads. A marker counts only as a post's **whole first line**, from a
trusted login, with its fields in this order.

| Who | Posts |
|---|---|
| Reviewer, one per review | `<!-- crew-review verdict=approve\|changes\|reject sha=<head> notes=<N> peers=<role>,<role> lane=in\|out next=restart\|human -->` (all after `sha` optional) |
| Author or human, asking for a peer review | `<!-- crew-review-request role=<role>,<role> -->` |
| Peer, answering | `<!-- crew-peer-review role=<role> sha=<head> verdict=approve\|concerns\|none -->` |

End your final message with one line: `RESULT: noop`, `RESULT: opened #<n>`,
`RESULT: updated #<n>`, `RESULT: reviewed #<n> <approve|changes|reject>` or
`RESULT: blocked <reason>`.

- crew believes GitHub, not your summary. Work that is not pushed or posted did
  not happen, and a review without its marker stops the PR for a human.
- Push only to `crew/<your role>/…` (or the project's `branchPrefix`), and never
  by force. The branch name is how crew knows which role a PR is from.
- Do not merge, close or label anything, or run tools in the background. Those
  calls are refused.
- Nobody answers questions during a run. If you cannot go on, end with
  `RESULT: blocked` and the reason.
- To change these rules, ask a human in your log issue.

## Commands

```bash
npm install
npm run crew -- check  --root <control-repo> [--config <crew.yaml>]   # validate prompts and gates
npm run crew -- status --root <control-repo> [--config <crew.yaml>]   # open agent PRs and their loop state
npm run crew -- dry-run    review | work <role> | poke                # what the loop would do next; changes nothing
npm run crew -- work <role> --root <control-repo>                      # one authoring session, then a review pass if a PR is waiting
npm run crew -- review     --root <control-repo>                      # drive every waiting agent PR through review
npm run crew -- sweep      --root <control-repo>                      # the reviewer's daily sweep
npm run crew -- poke       --root <control-repo> [--unit-prefix <p>]  # start <p><role>.service for roles a human is waiting on
npm run crew -- app create [--name <n>]                               # create crew's GitHub App (once)
npm run crew -- app check  --root <control-repo>                      # App installed everywhere, permissions exact
npm run crew -- serve      --root <control-repo> [--port 4177]        # the dashboard, on 127.0.0.1 (design 02)
npm run crew -- serve      --root <control-repo> --open-prs           # ...whose proposals (backlog board, role edits) open real PRs
npm run crew -- serve      --service [--config <service.yaml>]        # one dashboard for every project the service runs, at /p/<name>/
npm run crew -- service    [--config <service.yaml>] [--plan]         # run every listed project on its crew.yaml schedule (design 03)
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

`crew service` runs every team on a host from one process. Its config lists
only control repos. Each team, including **when it runs**, is read from that
repo's crew.yaml at the default branch, so a schedule change is a PR to the
project, not a host rebuild:

```yaml
# crew.yaml in the project (cron, host time zone)
schedule:
  backend: "0 * * * *"
  frontend: "30 * * * *"
  sweep: "30 23 * * *"
  poke: "*/3 * * * *"
```

The service fetches each repo every few minutes, starts each due run as a
transient user unit `<unitPrefix><key>` (an author runs `crew work <role>`,
`review` and `sweep` run themselves), and pokes in-process. Only the agents'
turns need a slot: a review pass starts by itself when a turn ends, or poke
finds, a PR waiting for one. `crew service
--plan` shows each project's next runs and starts nothing. See
[design 03](docs/design/03-service.md).

The flake's `nixosModules.default` deploys it as one user service, with crew
built from this repo (`packages.default`):

```nix
# flake inputs: crew.url = "github:benj2468/crew";
imports = [ inputs.crew.nixosModules.default ];
nixpkgs.overlays = [ inputs.crew.overlays.default ];  # pkgs.crew, which the module runs and puts on PATH
services.crew = {
  enable = true;
  user = "alice";
  projects.myproject = {
    repo = "alice/myproject";                     # its .crew/crew.yaml says who runs and when
    path = [ pkgs.cargo ];                        # whatever sessions' builds need
  };
};
```

The service owns its copy of each repo. It clones it into
`<stateDir>/repo` (default `~/.local/state/crew/<name>/repo`) using the user's
`gh` login, and adds each role's worktree to that clone, under
`<stateDir>/worktrees/<role>`. Nothing is added to your own checkout, so no
branch an agent has checked out is locked in yours. The worktrees persist
between runs only for their build caches; every session starts from a reset,
cleaned tree.

For a GitHub other than github.com, set `githubHost = "github.example.com";`.

The generated config is also at `/etc/crew/service.yaml`, for
`crew service --plan --config /etc/crew/service.yaml`.

`serveDashboard = true;` adds a second user unit, `crew-dashboard`, running
`crew serve --service` on `socketAddr` (default `127.0.0.1:4177`): every
project under `/p/<name>/`, with a list of them, and what each is running, at
`/`. It reads the service's own clones, which the service keeps fetched, and
its runs, so it is never staler than `fetchMinutes`. It is its own process, so
a dashboard failure never stops a run, and it only records proposals. The
dashboard has no login: on loopback, reach it with
`ssh -N -L 4177:127.0.0.1:4177 <host>`; set `socketAddr` to another address
(a Tailscale IP, say) only on a network you trust.

The user needs a `claude login`, and the App's key in
`~/.config/crew/apps/<slug>/` if the config names one. The module turns on
linger, which each session's memory cap needs, and nix-ld, which the Agent
SDK's native Claude Code binary needs. Set `services.crew.claudeExecutable`
to run another Claude Code build instead, and `services.crew.claudePlugins`
to load Claude Code plugins, which are never read from the user's own
configuration. `nix flake check` evaluates the
module against a sample project.

### Moving a host from the timers module

The timers module ran the agents in worktrees of your own checkout (`root`).
The service runs them in its own clone instead, so the move also takes the
old worktrees off your checkout.

1. **Make crew.yaml's `schedule:` the one you want.** From now on it is what
   runs, not a mirror of the host's timers. Check it against the timers with
   a throwaway service config naming the repo and the same `stateDir`:
   `crew service --config <file> --plan`.
2. **Change the host's config.** Replace `root`, `authors` and `schedule`
   with `repo`. Keep `stateDir` and `unitPrefix` as they were, so runs, the
   lock, poke's records and the shared build caches (`env.sharedDirs`,
   under `<stateDir>/shared`) carry over and the unit names stay the same.
   Drop `worktrees` if it pointed beside your checkout; the default is under
   `stateDir`.
3. **Let the old runs finish before switching.** Stop the timers, then wait
   until no `<unitPrefix>*` service is active:
   ```bash
   systemctl --user stop '<unitPrefix>*.timer'
   systemctl --user list-units '<unitPrefix>*.service' --state=active,activating
   ```
4. **Rebuild.** The service clones the repo on start, and each role's first
   run rebuilds whatever its worktree cached locally. Shared caches are reused.
   Watch it with `journalctl --user -u crew -f`.
5. **Check the old worktrees for work that is not on origin**, then remove
   them from your checkout. A role branch is safe to drop once it is pushed;
   a detached worktree once its commit is on a remote branch:
   ```bash
   for w in $(git -C <root> worktree list --porcelain | sed -n 's/^worktree //p' | grep <old worktree pattern>); do
     echo "== $w"; git -C "$w" status --short
     git -C "$w" log --oneline @{u}..HEAD 2>/dev/null || git -C "$w" branch -r --contains HEAD
   done
   git -C <root> worktree remove <path>      # each, once it is clean and pushed
   git -C <root> worktree prune
   ```
   Then delete any local `agent/<role>/…` branches left in your checkout
   that are merged or on origin. Removing the worktrees frees their disk.

## Background

Extracted from the agent team that runs on
[wayfinder](https://github.com/benj2468/wayfinder), which crew now
runs. The reasoning behind it is in
[`docs/design/01-architecture.md`](docs/design/01-architecture.md).
