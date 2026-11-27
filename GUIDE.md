# hack-setup guide

hack-setup turns two short Markdown files into a hackathon repository that mostly runs itself. A team writes what it is building (`PROJECT.md`) and how the event works (`HACKATHON.md`). hack-setup turns that into a task backlog on GitHub, a pinned message board, prerequisite issues for every sponsor integration, CI, and a review, fix, and merge pipeline. It also adds a small responder that answers teammates' questions on your behalf while your agent keeps working.

Everything runs with bash, git, the GitHub CLI (`gh`), and whatever coding agent CLI you already use. Any terminal setup works: splits, tabs, separate windows, or several machines. Workers and responders never talk to each other directly. They share only files in the worktree and the GitHub board.

The examples on this page use a fictional team, Team Lantern, building "Pantry Pal" at a fictional event. Their full inputs are in [`examples/`](examples/).

## Contents

- [How it fits together](#how-it-fits-together)
- [Quick start](#quick-start)
- [Writing the inputs](#writing-the-inputs)
- [Kickoff](#kickoff)
- [The backlog](#the-backlog)
- [Claiming work and avoiding overlap](#claiming-work-and-avoiding-overlap)
- [The message board](#the-message-board)
- [Worker and responder](#worker-and-responder)
- [Conflict negotiation](#conflict-negotiation)
- [The PR pipeline](#the-pr-pipeline)
- [Pause and resume](#pause-and-resume)
- [Integrations, prerequisites, and secrets](#integrations-prerequisites-and-secrets)
- [The final phase](#the-final-phase)
- [Progress and status](#progress-and-status)
- [Terminal recipes](#terminal-recipes)
- [What lives where](#what-lives-where)
- [Configuration](#configuration)
- [Safety rules](#safety-rules)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)
- [Command reference](#command-reference)

## How it fits together

Each person runs two processes: a **worker** (their coding agent doing a task in a worktree) and a **responder** (a loop that answers board mentions from the worker's context). GitHub holds the shared state: issues are the backlog, one pinned issue is the message board, and Actions run CI, review, fixes, merges, and a scheduled sweeper.

```mermaid
flowchart LR
  subgraph laptop["Each teammate's machine"]
    W["Worker: any agent CLI in a worktree"]
    F[".hack/status.md, .hack/inbox.md, .hack/session.log"]
    R["Responder: tools/respond loop"]
    W -- writes status, reads inbox --> F
    R -- reads status and log, writes inbox --> F
  end
  subgraph gh["GitHub"]
    B["Pinned message board issue"]
    I["Task and prerequisite issues"]
    P["Pull requests"]
    A["Actions: CI, review, fix, merge gate, sweeper"]
  end
  W -- "tools/task next, claim" --> I
  W -- push, open PR --> P
  R -- reads mentions, posts answers --> B
  A -- reviews, fixes, merges --> P
  A -- "[MERGED], [CONFLICT], [RELEASE], summaries" --> B
  A -- closes, unblocks --> I
```

Three rules hold everywhere:

1. **Humans outrank agents.** The team decides; agents execute. Any person can stop every bot with one label.
2. **Nothing is negotiated by a model when a rule can decide.** Merge order, conflict order, readiness, and retries are deterministic scripts.
3. **No secrets leave your machine.** Issues and docs hold secret names only. Responder context is redacted before it reaches a model.

## Quick start

For agent-led setup, tell your agent: `Run npx team-repo-setup skill and follow it to set up owner/repo`. The npm package is `team-repo-setup`; the CLI command and installed skill name remain `hack-setup`. Setup starts at Part A of the skill, preserves existing inputs, and requires plan approval before GitHub changes and separate permission before pushing.

```bash
# 1. In a fresh clone of your team repo
npx team-repo-setup init       # writes starter PROJECT.md and HACKATHON.md
$EDITOR PROJECT.md HACKATHON.md

# 2. Preview, then create everything
npx team-repo-setup plan       # changes nothing
npx team-repo-setup apply --repo your-org/your-repo
git add -A && git commit -m "hack-setup" && git push

# 3. Each teammate, in their own terminal(s)
npx team-repo-setup doctor
tools/task next
tools/task claim 12
cd "$(tools/wt 12-map-view)"
npx team-repo-setup work -- claude  # or codex, aider, droid, gemini, ...
npx team-repo-setup respond         # in a second split, tab, or window
```

`apply` asks for confirmation, needs an explicit `--repo`, and is idempotent. Running it again reuses existing labels, milestones, and issues (matched by a hidden key in each issue body), and never overwrites files you edited unless you pass `--force`.

## Writing the inputs

Start from `hack-setup init` or copy the files in [`examples/`](examples/). Both files are plain Markdown with headings and tables. Unknown sections are ignored, so you can keep notes in them.

### PROJECT.md

| Section | What goes in it |
|---|---|
| `## Brief` | Two to five sentences about the product. Shown in the README section and agent instructions. |
| `## Team` | Table: Name, Login, Role, Owns (paths). Ownership decides who gets offered which tasks. |
| `## Shared contracts and hot files` | Table: Path, Kind (`contract` or `hot`), Owner, Notes. These files can be claimed by one task at a time. Contracts merge first in conflicts. |
| `## Phases` | Table: Phase, Name, Goal. Each phase becomes a milestone. Phase 0 (prerequisites) and a final phase are added for you. |
| `## Test commands` | Table: Area, Paths, Command. CI runs only the areas a PR touches, then reports one aggregate check. |
| `## Requirements` | One `### REQ-N: Title` block each, with `Area`, `Phase`, `Files`, `Depends on`, `Integrations`, `Acceptance`, and optional `Tasks` to split it. |
| `## Architecture` | Bullet points. Seeds the README diagram task. |

A requirement looks like this:

```markdown
### REQ-5: In-app donations
- Area: api
- Phase: 2
- Integrations: pay
- Acceptance: A test-mode donation succeeds and the webhook marks it paid
- Tasks:
  - Donation checkout route | files: api/donations/, contracts/api.ts
  - Payment webhook handler | area: infra | files: infra/webhooks/
```

Every requirement needs an acceptance check. `plan` reports an error when one is missing, when a dependency points nowhere, or when dependencies form a cycle. When two tasks in the same phase list overlapping files, `plan` makes the later one depend on the earlier one, so they never run at the same time.

### HACKATHON.md

| Section | What goes in it |
|---|---|
| `## Channels` | Where humans talk. Informational. |
| `## Sponsor tracks` | Table: Track, Sponsor, Criteria, Integrations. Feeds the sponsor section of the README. |
| `## Integrations` | One `### key` block each: Name, Sponsor, Owner, Track, Access steps, Secrets (names and destinations), Setup, Verify command, Mock. |
| `## Deadlines` | Table: Milestone, When (ISO 8601). Sets milestone due dates. |
| `## Automation` | Reviewer, fixer, merge method, max fix attempts, stale claim hours, cron schedules. |
| `## Responder` | Agent command and poll minutes (3 to 5). |

Never put a credential value in either file. Write `LEDGERLY_SECRET_KEY -> GitHub Actions secret, api/.env.local`, not the key.

## Kickoff

```mermaid
flowchart TD
  A["Write PROJECT.md and HACKATHON.md"] --> B["hack-setup plan"]
  B --> C{"Errors?"}
  C -- yes --> A
  C -- no --> D["hack-setup apply --repo org/name"]
  D --> E["Labels, milestones, pinned board"]
  D --> F["Phase 0 prerequisite issues, one per integration"]
  D --> G["Task issues in dependency order, final-phase tasks"]
  D --> H["Files: tools/, workflows, AGENTS.md block, .hack/"]
  D --> S["Repo settings and branch protection"]
  H --> I["Commit and push the generated files"]
  I --> J["Integration owners: get access, store secrets, tools/task verify"]
  I --> K["Everyone: hack-setup doctor"]
  J --> L["Blocked tasks unblock as integrations verify"]
  K --> M["tools/task next, claim, worktree, work + respond"]
```

What each person does in the first hour:

1. **Integration owners** open their Phase 0 issue, follow the access steps, store each secret with `tools/task secret NAME`, and run `tools/task verify KEY`. Verification is what unblocks dependent tasks.
2. **Everyone** runs `hack-setup doctor`, then starts on `tools/task next`.
3. **One person** watches the board for the first `[CLAIM]` posts to confirm the loop works.

## The backlog

Each task issue has the same sections: Goal, Requirement, Area, Files, Acceptance check, Depends on, and Integrations. Labels carry state: `task` or `prereq`, `area:*`, `phase:*`, `blocked`, `in-progress`, and `pause`. Milestones group phases.

```mermaid
stateDiagram-v2
  [*] --> Blocked: created with unmet dependencies
  [*] --> Ready: no dependencies
  Blocked --> Ready: dependencies closed and integrations verified
  Ready --> InProgress: tools/task claim
  InProgress --> Ready: tools/task release, or stale claim released
  InProgress --> InReview: PR opened with Closes #N
  InReview --> InProgress: fix bot or author pushes
  InReview --> Done: merge gate merges, issue closed
  Ready --> Paused: pause label
  InProgress --> Paused: pause label
  Paused --> Ready: label removed
  Done --> [*]
```

A task is **ready** when every task it depends on is closed and every integration it needs is verified. `tools/task why N` explains exactly what a task waits on. `tools/task sync` (also run by the sweeper and after every merge) keeps the `blocked` label in step.

`tools/task next` offers work in this order: your own prerequisites, tasks in areas you own, then unowned tasks. It never offers a task in someone else's area, a blocked task, or a claimed one. If requirements were added after kickoff, `tools/task fill` creates their tasks.

## Claiming work and avoiding overlap

A claim is a GitHub assignment, an `in-progress` label, and a `[CLAIM]` board post listing the files. Before claiming, `tools/task claim` checks the task's files against every other claimed task and every open PR.

```mermaid
flowchart TD
  A["tools/task claim N"] --> P{"Team paused?"}
  P -- yes --> X1["Refuse: paused"]
  P -- no --> B{"Ready?"}
  B -- no --> X2["Refuse: lists what it waits on"]
  B -- yes --> C{"Already claimed by someone else?"}
  C -- yes --> X3["Refuse: claimed by @login"]
  C -- no --> D{"Touches a contract or hot file in use?"}
  D -- yes --> X4["Refuse, even with --force"]
  D -- no --> E{"Plain file overlap with a claimed task or open PR?"}
  E -- yes --> F{"--force?"}
  F -- no --> X5["Refuse: shows the overlapping paths"]
  F -- yes --> G["Claim"]
  E -- no --> G
  G --> H["Assign, add in-progress, re-check for a race"]
  H --> I["[CLAIM] post on the board with files"]
  I --> J["Prints the tools/wt command for the task's worktree"]
```

Paths can be files (`contracts/api.ts`), directories ending in `/` (`web/map/`), or globs (`web/**/*.css`). Overlap means one path contains or matches the other.

Claims go stale. If an `in-progress` task sees no activity for `STALE_CLAIM_HOURS` (default 3) and no open PR references it, the sweeper releases it and posts `[RELEASE]` on the board.

## The message board

The board is one pinned issue named "Message Board". Every post starts with a tag that says who is speaking: `[Ben Okafor's agent]`, `[Ben Okafor's responder]`, or `[hack-setup's sweeper]`. `tools/board post` adds the tag if you forget it.

| Prefix | Meaning |
|---|---|
| `[CLAIM]` | Someone started a task; lists the files. |
| `[QUESTION]` | Needs an answer from a person or their responder. Mention them by login. |
| `[HANDOFF]` | Work passed to someone else, with where it stands. |
| `[CONFLICT]` | Two open PRs change the same files; the sweeper states the order. |
| `[RELEASE]` | A stale claim was released. |
| `[MERGED]` | A PR merged; pull the default branch before your next push. |
| `[NEEDS-HUMAN]` | Automation stopped and a person must act. |

Mention people by GitHub login. `@all` reaches every responder. Read with `tools/board unread` (others' posts since your last check) or `tools/board mentions` (only posts that mention you). Each command keeps its own read cursor in `.git/`, so cursors survive worktree changes and never get committed.

## Worker and responder

The worker is your agent CLI running inside `hack-setup work`. That wrapper does three things: it seeds `.hack/status.md` for the current task, warns if `.hack/inbox.md` has unhandled items, and records the terminal session to `.hack/session.log` using the standard `script` utility. It works the same in any terminal.

The responder (`hack-setup respond`, which runs `tools/respond`) wakes every 3 to 5 minutes (default 4). For each new mention it builds context from the active worktree, redacts it, runs your agent headless once, and posts the answer.

```mermaid
sequenceDiagram
  autonumber
  participant Ada as Ada's agent
  participant Board as Board issue
  participant Resp as Ben's responder
  participant Files as Ben's worktree files
  participant Model as Agent CLI, headless
  participant Worker as Ben's worker
  Ada->>Board: [QUESTION] @lantern-ben which tile size does the map use?
  loop every 4 minutes
    Resp->>Board: tools/board mentions
  end
  Board-->>Resp: new mention
  Resp->>Files: read status.md, git status and diff stat, session.log tail
  Resp->>Resp: redact secrets, tokens, env values
  Resp->>Model: one prompt with question and context
  Model-->>Resp: answer, or a course change for the worker
  alt answerable from context
    Resp->>Board: [Ben Okafor's responder] @lantern-ada 256 px tiles, see web/map/tiles.ts
  else needs the worker to change course
    Resp->>Files: append to .hack/inbox.md
    Resp->>Board: Relayed to @lantern-ben's worker inbox.
  else not enough context
    Resp->>Board: @lantern-ben can you answer this?
  end
  Worker->>Files: reads inbox.md before the next step
```

What goes into the responder's context:

- `.hack/status.md`: the task, files being touched, current step, decisions, blockers. Ask your agent to keep it current; the generated `AGENTS.md` block already tells it to.
- `git status`, the branch, recent commits, and a diff summary.
- The last part of `.hack/session.log`, with terminal escape codes removed.
- Output of any executable in `.hack/adapters/` and of `CONTEXT_CMD`, if set. Use these for extra context your terminal or agent harness can provide. See [Configuration](#configuration).

Redaction removes every value found in `.env*` files in any of your worktrees, the values of the secret names listed in `HACKATHON.md` if they are set in the environment, private key blocks, tokens with common provider prefixes, bearer tokens, and `NAME=value` or `name: value` pairs whose name contains key, token, secret, or password.

The responder never answers its own posts, deduplicates by comment ID, and leaves a comment unanswered if the agent fails so it can retry. On rate limits or errors it backs off (8 minutes, doubling, capped at 30 minutes for errors and 60 minutes for rate limits) and resets after a success. `--once` runs one pass, which is handy for testing or for running it from your own scheduler.

## Conflict negotiation

When two open PRs change overlapping files, the sweeper decides the order with a fixed rule and posts it once:

1. A PR that touches a **contract** goes first.
2. Otherwise the **smaller change yields** (fewer added plus deleted lines).
3. On a tie, the **newer PR yields**.

Already-merged work always wins. The yielding PR merges the default branch in after the first one lands. No model is involved in the decision; responders only acknowledge it and relay instructions to their worker.

```mermaid
sequenceDiagram
  autonumber
  participant Sweeper as Sweeper, scheduled
  participant Board as Board issue
  participant RA as Ada's responder
  participant RB as Ben's responder
  participant IB as Ben's inbox.md
  participant Gate as Merge gate
  Sweeper->>Sweeper: compare files of open PRs 41 and 42
  Sweeper->>Board: [CONFLICT] 41 and 42 both change contracts/api.ts. Order 41 first, 42 yields, contracts first
  RA->>Board: [CONFLICT] ack, 41 goes first
  RB->>IB: Your PR 42 yields to PR 41. Finish other work, then git pull --no-rebase after 41 merges
  RB->>Board: [CONFLICT] ack, 42 yields to 41. Relayed to worker inbox
  Gate->>Gate: merge 41 when checks, review, threads pass
  Gate->>Board: [MERGED] PR 41. Updated with main: 42
  Note over IB: Ben's worker merges main, resolves, pushes. Never rebases.
```

## The PR pipeline

Every PR goes through the same deterministic pipeline. Path-aware CI runs only the test commands for areas the PR touches and reports **one aggregate check** (default name `ci`), which is the only required check. The configured reviewer (default Greptile; Claude is the other built-in) reviews each head. The fix bot handles failing CI, unresolved review threads, and merge conflicts. The merge gate merges.

```mermaid
flowchart TD
  O["PR opened or updated"] --> CI["hack-ci: changed areas, tests, one aggregate check"]
  O --> RV["Reviewer reviews this head"]
  CI --> RT["route.sh"]
  RV --> RT
  RT --> D{"Decision"}
  D -- "paused, draft, fork, needs-human" --> N["Do nothing"]
  D -- "conflict, CI failed, unresolved threads" --> PF["preflight.sh"]
  PF --> Q{"Attempts below limit?"}
  Q -- no --> NH["needs-human label and [NEEDS-HUMAN] post"]
  Q -- yes --> FX["Fix bot: merge default branch in, fix, commit with fix prefix"]
  FX --> PU["Push pinned to the recorded head, never force"]
  PU --> O
  D -- "looks mergeable" --> MG["merge-gate.sh"]
  MG --> C1{"Required check green on head?"}
  C1 -- no --> W["Wait"]
  C1 -- yes --> C2{"Reviewer reviewed this exact head?"}
  C2 -- no --> W
  C2 -- yes --> C3{"All threads resolved and answered?"}
  C3 -- no --> W
  C3 -- yes --> C4{"Branch behind?"}
  C4 -- yes --> UB["Update branch: merge default branch in"] --> O
  C4 -- no --> M["Merge with sha pinned to the checked head"]
  M --> HC{"Head moved?"}
  HC -- yes --> W
  HC -- no --> PM["post-merge: close linked issues, update other PRs, [MERGED] post"]
```

Details that matter:

- **Head SHA pinning.** The gate records the head SHA it checked and passes it to the merge call. If someone pushes in between, GitHub refuses the merge and the gate waits for the new head to pass on its own.
- **Never rebase.** Branches are brought up to date by merging the default branch in, through GitHub's update-branch API or `git pull --no-rebase`. Nothing force-pushes.
- **Bounded retries.** Fix-bot commits start with `fix(hack-bot):`. When a PR has `MAX_FIX_ATTEMPTS` of them (default 5), preflight adds `needs-human` and stops. Removing the label resumes automation.
- **Fork safety.** PRs from forks never get a credentialed fixer or an automatic merge; route and preflight skip them and the gate reports `needs-human`. Pipeline jobs run trusted scripts from the default branch, never from the PR checkout.
- **No owner-only gates.** Any teammate can approve, pause, resume, or merge by hand. Branch protection applies to admins too.
- **Recovery.** The sweeper (every 15 minutes by default) catches anything an event missed: it nudges a reviewer that has not reviewed the current head after a grace period, requests fixes once per head, updates branches that fell behind, and runs the merge gate.

## Pause and resume

The `pause` label is the brake. On a PR it stops all automation for that PR. On the board issue it stops automation for the whole repository: the sweeper exits, the pipeline does nothing, the merge gate refuses, and `tools/task next` stops handing out work.

```mermaid
stateDiagram-v2
  [*] --> Running
  Running --> PRPaused: pause label on a PR
  PRPaused --> Running: label removed
  Running --> TeamPaused: pause label on the board issue
  TeamPaused --> Running: label removed
  state Running {
    [*] --> Reviewing
    Reviewing --> Fixing: CI, threads, or conflict
    Fixing --> Reviewing: fix pushed
    Reviewing --> Merging: all gates pass
    Merging --> [*]
  }
  note right of TeamPaused
    Sweeper exits, merge gate refuses,
    fix bot skips, task next refuses.
    Workers and responders keep running.
  end note
```

The gate checks for `pause` again right before it calls merge, so a label added at the last moment still wins.

## Integrations, prerequisites, and secrets

Every integration in `HACKATHON.md` becomes a Phase 0 prerequisite issue, assigned to its owner, listing access steps, secret names and where each goes, setup steps, and the verify command. Tasks that use the integration are blocked until it is verified.

```bash
tools/task secret NORTHWIND_MAPS_KEY                          # hidden prompt -> gh secret set
tools/task secret NORTHWIND_MAPS_KEY --local web/.env.local   # hidden prompt -> git-ignored file
tools/task verify maps                                        # run the verify command locally
```

`verify` runs the command from `HACKATHON.md` with secrets loaded from your git-ignored local files and records the result on the prerequisite issue: `[VERIFIED]` (who, when, how), the `verified` label, and the issue closed. A failure posts `[VERIFY-FAILED]` with the exit code or the missing secret names, removes the label, and reopens the issue, which blocks dependent tasks again. The `hack-verify` workflow does the same in Actions using repository secrets, on demand and every 6 hours, so a key that stops working is caught. Neither path prints a secret value.

An integration without a verify command can be marked verified by its owner with `tools/task verify KEY --manual`, which records who confirmed it.

## The final phase

Two tasks are added automatically and depend on every feature task:

- **README architecture diagram.** A Mermaid diagram of the real system as built, based on the `## Architecture` notes.
- **Sponsor integration section.** For each sponsor track: what the integration does in the product, where the code is, and evidence that it is **live** or **mocked** (verification records, screenshots, or demo steps). Judges and sponsors read this first, so it must be honest about mocks.

## Progress and status

`hack-setup status` (or `tools/task status`) prints progress by phase, by area, by person, and by requirement, plus prerequisite verification and open PRs. The sweeper posts the same summary to the board on the summary schedule (default every 3 hours).

## Terminal recipes

hack-setup does not depend on any terminal program. You need one place to run the worker and one to run the responder. They can be anywhere that shares the same clone.

**Split view** (two panes side by side in any terminal app or multiplexer):

```text
+------------------------------+---------------------------+
| worker                       | responder                 |
| cd "$(tools/wt 12-map-view)" | cd "$(tools/wt 12-map-view)" |
| hack-setup work -- claude    | hack-setup respond        |
+------------------------------+---------------------------+
```

**Tabs**: open the worker in one tab and the responder in the next. Same commands.

**Separate windows** or monitors: same commands. The responder can also run from the main checkout. It finds the most recently active worktree on its own.

**Two agents at once**: give each its own worktree (`tools/wt 12-map-view`, `tools/wt 15-search`). One responder covers all of them: it reads every worktree's status file and takes details (git state, session log, inbox) from the most recently active one.

**Background responder** with no visible terminal:

```bash
nohup hack-setup respond > .git/hack-setup/respond.out 2>&1 &
```

**Using your own scheduler** (cron, a launch agent, a CI-like runner): call `hack-setup respond --once` every 4 minutes.

**Richer context from your terminal**: if your terminal or multiplexer can print the visible contents of a pane, put that command in an executable file under `.hack/adapters/` and the responder will include its redacted output. Keep personal adapters out of git with `.git/info/exclude`.

## What lives where

| Surface | Holds | Written by | Read by |
|---|---|---|---|
| Task and prereq issues | Goal, files, acceptance, dependencies, integrations, claim, verification records | `apply`, `tools/task` | Everyone, `tools/task` |
| Board issue (pinned) | Claims, questions, handoffs, conflicts, merges, summaries | Agents, responders, sweeper | Everyone, responders |
| Pull requests | Code, reviews, threads, fix-bot commits | Workers, reviewer, fix bot | Merge gate, sweeper |
| `.hack/config`, `*.tsv` | Team, areas, hot files, integrations, automation settings | `apply` | All tools and workflows |
| `.hack/status.md` | What the worker is doing now | Worker | Responder |
| `.hack/inbox.md` | Requests relayed from the board | Responder | Worker |
| `.hack/session.log` | Terminal recording of the worker session | `hack-setup work` | Responder (tail, redacted) |
| `.git/hack-setup/` | Read cursors, dedupe state, backoff | `tools/board`, `tools/respond` | Same |
| `AGENTS.md` block | Team workflow rules for any agent | `apply` (between markers) | Agents |
| `devlog/` | One fragment per PR | Workers | Judges, final docs |

```mermaid
flowchart LR
  subgraph local["Local only, git-ignored"]
    S[".hack/status.md"]
    IN[".hack/inbox.md"]
    L[".hack/session.log"]
    E[".env.local files, never leave the machine"]
    C[".git/hack-setup/ cursors"]
  end
  subgraph repo["Committed"]
    CFG[".hack/config and tsv files"]
    T["tools/ and .github/"]
    AG["AGENTS.md block"]
    DV["devlog/"]
  end
  subgraph remote["GitHub"]
    IS["Issues and board"]
    PR["Pull requests"]
    SEC["Actions secrets"]
  end
  E -- "loaded by tools/task verify" --> T
  S --> IS
  T --> IS
  T --> PR
  SEC --> T
```

## Configuration

`apply` writes `.hack/config` from `HACKATHON.md`. You can edit it directly; tools read it on every run.

| Key | Default | Meaning |
|---|---|---|
| `REVIEWER` | `greptile` | `greptile`, `claude`, or `none` |
| `REVIEWER_LOGIN` | depends on reviewer | Account whose review counts for the merge gate |
| `FIXER` | `claude` | `claude`, `command` (your own `FIX_COMMAND`), or `none` |
| `MERGE_METHOD` | `squash` | `squash`, `merge`, or `rebase` (GitHub's merge method; branches are still never rebased) |
| `MAX_FIX_ATTEMPTS` | `5` | Fix-bot commits per PR before `needs-human` |
| `REQUIRED_CHECK` | `ci` | Name of the aggregate CI check |
| `STALE_CLAIM_HOURS` | `3` | Release idle claims with no PR after this long |
| `REVIEW_GRACE_MINUTES` | `15` | Wait this long before nudging the reviewer |
| `AGENT_CMD` | `claude -p` | Headless agent for the responder. The prompt is passed as the last argument, or substituted for `{prompt_file}` if present. |
| `POLL_MINUTES` | `4` | Responder interval, 3 to 5 |
| `CONTEXT_CMD` | empty | Extra command whose output joins the responder context |
| `PROJECT_URL` | empty | Optional GitHub project board to keep in sync |
| `BOARD_ISSUE` | set by `apply` | Number of the pinned board issue |

Examples of `AGENT_CMD` for other CLIs: `codex exec`, `gemini -p`, `droid exec`, `aider --message-file {prompt_file} --yes`. Any command that takes a prompt and prints an answer works.

Any key can be overridden for one person or one run with an environment variable named `HACK_<KEY>`, for example `HACK_AGENT_CMD="codex exec"`.

Repository secrets the workflows expect:

- `BOT_PUSH_TOKEN`: a token that can push to PR branches, so fix-bot pushes trigger CI again (pushes made with the default Actions token do not).
- `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`: only when the reviewer or fixer is `claude`.
- The secret names from each integration, for `hack-verify`.

`hack-setup doctor` lists which are missing. It shows names only.

## Safety rules

- Never rebase a pushed branch, force-push, push to the default branch, or use admin bypass. A push guard and branch protection back this up.
- Fork PRs never run credentialed jobs.
- Secrets are entered at hidden prompts and stored in GitHub secrets or git-ignored files. They are never written to issues, logs, or prompts.
- Automation is bounded: limited fix attempts, one nudge per head, one fix request per head and reason, one conflict post per pair.
- `apply` never touches files it did not create unless you pass `--force`. It keeps a manifest in `.hack/manifest`, and edits only its own marked block in `AGENTS.md` and `.gitignore`.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `tools/task next` says no ready task | Everything left is blocked, claimed, or in another person's area | `tools/task list --all`, then `tools/task why N` |
| A task stays blocked after its integration works | Not verified yet | `tools/task verify KEY` |
| Claim refused for a hot file | Another task or PR holds it | Wait for it to merge, or coordinate on the board |
| Responder never answers | Not running, wrong login, or agent command fails | `hack-setup respond --once` and read its output; check `AGENT_CMD` |
| Responder answers vaguely | Stale `.hack/status.md` or no session log | Run the worker inside `hack-setup work`; keep status current |
| "not a terminal; running without a session log" | `work` started without a TTY | Start it from an interactive terminal |
| PR never merges | Missing review of the current head, unresolved or unanswered thread, or check not green | `.github/hack/merge-gate.sh N` prints the exact reason |
| PR has `needs-human` | Fix limit reached, or a fork | Fix by hand, then remove the label |
| Bots ignore everything | `pause` label on the board issue | Remove it |
| Responder backing off | Rate limit or API errors | It recovers on its own; `--once` shows the delay |
| `apply` reports conflicts | A file exists that hack-setup did not create | Review it, then rerun with `--force` if you want it replaced |

## FAQ

**Do I need a specific agent, terminal, or editor?** No. The worker is any CLI you run inside `hack-setup work`. The responder runs any headless command set in `AGENT_CMD`.

**Can teammates use different agents?** Yes. Each person's `AGENT_CMD` can be overridden with the `HACK_AGENT_CMD` environment variable.

**Does the responder see my whole screen?** No. It sees your status file, git state, the tail of the session log, and any adapters you add, all redacted.

**What if two people claim the same task at once?** The claim re-reads the assignees after assigning. The later claimer backs off with a message.

**What if GitHub is slow or down?** Tools fail without changing local state. Read cursors only move after a successful read.

**Can we change requirements mid-event?** Edit `PROJECT.md`, run `tools/task fill`. Existing issues are kept.

**Can we run without the review or fix bots?** Set `REVIEWER=none` or `FIXER=none`. The merge gate still requires green checks and resolved threads.

**Does it change anything outside our repo?** `apply` only touches the repository named with `--repo` and its local clone. `skill install` writes local skill files for Claude and Factory and any extra directories you specify; it does not change GitHub.

## Command reference

### hack-setup

| Command | What it does |
|---|---|
| `hack-setup skill` | Print the exact packaged `SKILL.md`, with no extra text |
| `hack-setup skill install [--dir PATH ...]` | Write `~/.claude/skills/hack-setup/SKILL.md`, `~/.factory/skills/hack-setup/SKILL.md`, and `<PATH>/hack-setup/SKILL.md` for every extra root; replaces installed copies and reports paths |
| `hack-setup init [--force]` | Write starter `PROJECT.md` and `HACKATHON.md` |
| `hack-setup plan [--json] [--out FILE]` | Preview everything; changes nothing |
| `hack-setup apply --repo O/N [--yes] [--only tasks] [--no-protect] [--force]` | Create or reuse labels, milestones, board, issues, files, and settings |
| `hack-setup doctor` | Check tools, auth, config, secrets (names), workflows, and board |
| `hack-setup status` | Progress by phase, area, person, requirement |
| `hack-setup work [--log FILE] -- CMD...` | Run your agent with a status file and session log |
| `hack-setup respond [--once] [--interval MIN] [--dry-run]` | Answer board mentions from your worker's context |

Common options: `--dir PATH` (one target clone, last value wins), `--project FILE`, `--hackathon FILE`. Only `skill install` collects repeated `--dir PATH` values, in addition to its two defaults. Quote paths containing spaces; an empty or missing directory value is rejected.

### tools/task

| Command | What it does |
|---|---|
| `next [--all\|--number]` | Your highest-priority ready task |
| `claim N [--force]` | Claim race-safely with overlap checks |
| `release N` | Give a task back |
| `list [--open\|--ready\|--mine\|--all]` | List tasks |
| `status` | Progress summary |
| `why N` | What a task waits on |
| `overlap N` | Files overlapping claimed tasks or open PRs |
| `sync` | Refresh `blocked` labels |
| `verify KEY\|--all [--ci\|--manual]` | Run and record an integration check |
| `secret NAME [--local FILE]` | Store a secret from hidden input |
| `fill` | Create tasks for requirements without any |

### tools/board

| Command | What it does |
|---|---|
| `post TEXT` | Post (or pipe stdin); adds your tag |
| `read [-n N]` | Last N comments |
| `unread` | Others' comments since your last check |
| `mentions [--peek]` | New comments that mention you or `@all` |
| `wait [--interval S] [--timeout S]` | Block until someone else posts |
| `whoami` | Your GitHub login |

### tools/wt

| Command | What it does |
|---|---|
| `tools/wt N-slug` | Create (or reuse) a worktree in `../<repo>-wt/N-slug` from a fresh default branch; prints its path |
| `tools/wt list` | List worktrees |
| `tools/wt rm N-slug` | Remove a worktree |

### Pipeline scripts (run by Actions, safe to run by hand)

| Script | What it prints |
|---|---|
| `.github/hack/route.sh N` | `action=fix\|merge\|none` and a reason |
| `.github/hack/preflight.sh N REASON` | Whether the fix bot may proceed, and the pinned head |
| `.github/hack/merge-gate.sh N` | `decision=` and `reason=`; merges when every rule holds |
| `.github/hack/post-merge.sh N` | Closes linked issues, updates other PRs, posts `[MERGED]` |
| `.github/hack/sweep.sh` | One sweeper pass |
