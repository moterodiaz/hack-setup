# hack-setup guide

hack-setup turns an idea into a GitHub repository where a small team and their coding agents can start at once. The idea becomes two Markdown files: `PROJECT.md` says what the team builds, and an optional `HACKATHON.md` says how the event works. From them hack-setup creates issues with acceptance checks, a pinned message board, one prerequisite issue per outside service, tests, and a pipeline that reviews, fixes and merges pull requests. A small responder answers teammates' questions while your agent keeps working.

The [README](README.md) is the short version. This guide explains how each part behaves and what to do when something is stuck.

Everything runs with bash, git, Node.js, the GitHub CLI (`gh`) and the coding agent you already use, in any terminal. Agents never talk to each other directly. They share the GitHub repository and nothing else.

The examples use a fictional team, Team Lantern, building "Pantry Pal" at a fictional event. Their inputs are in [`examples/`](examples/).

## Contents

- [How it fits together](#how-it-fits-together)
- [From an idea to a repository](#from-an-idea-to-a-repository)
- [Writing the inputs](#writing-the-inputs)
- [What apply does](#what-apply-does)
- [The backlog](#the-backlog)
- [Claiming work and avoiding overlap](#claiming-work-and-avoiding-overlap)
- [The message board](#the-message-board)
- [Worker and responder](#worker-and-responder)
- [The pull request pipeline](#the-pull-request-pipeline)
- [Pause and resume](#pause-and-resume)
- [Integrations and secrets](#integrations-and-secrets)
- [The final phase](#the-final-phase)
- [What lives where](#what-lives-where)
- [Configuration](#configuration)
- [Safety rules](#safety-rules)
- [Troubleshooting](#troubleshooting)
- [Upgrading from 0.1.0](#upgrading-from-010)
- [Command reference](#command-reference)

## How it fits together

Each person runs a **worker**, their coding agent on one task in a git worktree. Beside it runs a **responder**, a loop that answers board posts from what the worker is doing. GitHub holds everything that is shared: issues are the backlog, one pinned issue is the message board, and Actions test, review, fix and merge.

```mermaid
flowchart TD
  subgraph laptop["Each teammate's machine"]
    W["Worker: any coding agent in a worktree"]
    F["Status file, session log, inbox"]
    R["Responder: tools/respond"]
    W -- "writes status, reads inbox" --> F
    R -- "reads status and log, writes inbox" --> F
  end
  subgraph gh["GitHub"]
    B["Pinned message board"]
    I["Task and prerequisite issues"]
    P["Pull requests"]
    A["Actions: tests, review, fixes, merge queue, sweeper"]
  end
  W -- "tools/task next, claim" --> I
  W -- "tools/task pr" --> P
  R -- "reads mentions, posts answers" --> B
  A -- "tests, reviews, fixes, merges" --> P
  A -- "posts merges and summaries" --> B
  A -- "closes and unblocks" --> I
```

Three rules hold everywhere:

1. **People decide.** Any person can stop every bot with one label, approve or block a pull request, and merge by hand.
2. **A rule decides where a rule can.** Merge order, readiness and retries come from scripts, not from a model.
3. **Secrets stay out of text.** Issues, files and chats hold names. Whatever a responder reads is cleaned of secrets before a model sees it.

## From an idea to a repository

With an agent, start in a clone of the team's repository, or in an empty folder, and say:

```text
Run npx team-repo-setup skill and follow it. Our idea: <one sentence, a brief, or a link to the event>
```

The agent follows [`SKILL.md`](SKILL.md). It chooses one demo, looks up only what can change the plan (at most six pages), writes the input files, and comes back with one message: the plan, its guesses, what it needs from you, and one yes to give. A fact it checked carries the date and the address of the page. Everything else is marked as a guess, and `plan` lists the guesses so that you can correct them before anything is created.

By hand:

```bash
npx team-repo-setup init
npx team-repo-setup plan
npx team-repo-setup apply --repo your-org/your-repo --push
```

`init` writes the two input files and keeps existing ones. `plan` shows the issues, files and settings, and every command that the inputs bring to your computers and workflows. It changes nothing. `apply` shows what it is about to do and asks before the first change.

Then each teammate runs:

```bash
npx team-repo-setup doctor
npx team-repo-setup work -- claude
```

Put `codex`, `gemini`, `aider` or another command in place of `claude`. Everybody has to accept the invitation to the repository first.

What people do in the first hour:

1. **Owners of an integration** open their Phase 0 issue, follow its steps and run `tools/task secret NAME` for each key. The command stores the key and checks it. Tasks that need the integration are unblocked when the check passes.
2. **Everyone else** starts with `tools/task next`. The table "First hour" in the plan shows who starts with what.
3. **One person** stores the credential for reviews and fixes: `gh secret set CLAUDE_CODE_OAUTH_TOKEN`, with the value from `claude setup-token`.

## Writing the inputs

Both files are Markdown with headings, lists and tables. `plan` names every mistake it finds, nearly always with its line. It also reports a section that nothing reads and a requirement that is not below `## Requirements`. HTML comments are ignored; use them for notes.

### PROJECT.md

| Section | What goes in it |
|---|---|
| `## Brief` | Two to five sentences about the product. Every agent reads them. |
| `## Team` | Table: Name, Login, Role, Owns. The paths a person owns decide which tasks they are offered first. |
| `## Shared contracts and hot files` | Table: Path, Kind (`contract` or `hot`), Owner, Notes. Only one task at a time can hold such a file. |
| `## Phases` | Table: Phase, Name, Goal. Each phase is a milestone. Phase 0 for prerequisites and a final phase are added. |
| `## Test commands` | Table: Area, Paths, Command. A pull request runs the commands of the areas it touches, and all of them when it changes a hot file or code in no area. Write `true` for an area that needs no test. |
| `## Requirements` | One `### REQ-1: Title` block each. See below. |
| `## Architecture` | Bullets. They seed the task that draws the diagram. |

A requirement:

```markdown
### REQ-5: In-app donations
- Goal: A shelter visitor donates in two taps. Test cards need no account (verified 2027-03-01, https://docs.example.com/testing).
- Area: api
- Phase: 2
- Integrations: pay
- Acceptance: A test-mode donation succeeds and the webhook marks it paid
- Tasks:
  - Donation checkout route | files: api/donations/, contracts/api.ts
  - Payment webhook handler | area: infra | files: infra/webhooks/ | depends: REQ-1:2
```

- `Goal` is all a worker learns about the why. Put facts there, with date and address, and start an assumption with `Guess:`.
- `Acceptance` is required, on the requirement or on each task.
- A path that ends in a name without a dot is a folder: `api` means `api/`. Only `Dockerfile`, `Makefile`, `LICENSE` and `README` count as files. Paths cannot contain spaces.
- `depends: REQ-1` waits for all tasks of a requirement, `REQ-1:2` for its second task.
- When two tasks list the same files, one waits for the other. Where no dependency says which, the earlier phase goes first, then a task with a contract file, then the order in the file.

Other fields are `Files` and `Depends on`. You can add, delete, rename and move tasks later. `apply` finds the issue of a task by its title, then by its place in the list. A task that gets a new title and a new place at once counts as a new one, and so does a new title in the place of a finished task. A requirement without a task list keeps its issue even when that is closed, so give new work a new number.

### HACKATHON.md

This file is optional. Without it, the same sections work in `PROJECT.md`.

| Section | What goes in it |
|---|---|
| `## Sponsor tracks` | Table: Track, Sponsor, Criteria, Integrations. Leave the section out if there are none. |
| `## Integrations` | One `### key` block each: Name, Sponsor, Owner, Track, Access, Secrets, Setup, Verify, Mock, Docs. |
| `## Deadlines` | Table: Milestone, When. Write dates with an offset: `2027-04-18T09:00:00-07:00`. |
| `## Automation` | Reviewer, fixer, merge method, limits, schedules. Every field has a default. |
| `## Responder` | Agent command, context command, and poll minutes from 3 to 5. |

Never put a value of a key in either file. Write `LEDGERLY_SECRET_KEY -> GitHub Actions secret, api/.env.local`. A `Verify` line that starts with `manual` is a check that a person does; it is never executed.

## What apply does

`apply` reads everything first and stops on a problem before it writes. It checks that the clone belongs to the repository, that every login exists, and what is already there. Then it asks once. It also stops when the plan on the default branch is newer than yours, and prints the command that brings it to you.

```mermaid
flowchart TD
  A["Read inputs, repository, logins, issues, protection"] --> B{"Problem?"}
  B -- yes --> X["Stop. Nothing was written."]
  B -- no --> C{"Confirmed?"}
  C -- no --> X
  C -- yes --> D["Labels, milestones"]
  D --> E["Issues: create the missing, update the untouched"]
  E --> F["Files: tools, workflows, agent instructions"]
  F --> G{"--push?"}
  G -- "empty repository" --> H["First commit on the default branch"]
  G -- "existing repository" --> I["Branch hack-setup and one pull request"]
  G -- no --> J["Files stay in your clone"]
  H --> K["Branch protection"]
  I --> L["After the merge: run apply again for branch protection"]
```

Running it again is safe. It creates what is missing. It updates an open issue when nobody has claimed it and nobody has edited its text. It lists the others with the reason, such as "changed in PROJECT.md but claimed" or "no longer in PROJECT.md". A second run without a change writes nothing.

It never overwrites a file it did not create. When such a file stands where hack-setup needs its own, for example a `tools/test` of yours, `apply` stops and names it. A file of its own that you have edited stays as it is and is listed as `kept`. `--force` replaces both. In `AGENTS.md`, `CLAUDE.md` and `.gitignore` it rewrites only its own marked block, so write your rules above or below it. The list of its files is in `.hack/manifest`.

In a repository with a history, the first setup also names the open pull requests that the bots will take over after the merge, and the open issues that already carry the label `task`, because agents will work on them. Put the label `pause` on a pull request that has to wait.

With `--push` it commits these files, the two input files and what you have staged, for example a first skeleton of the project. It names up to ten of the staged files before it asks. Other changes in your clone stay where they are.

Branch protection comes last, when the workflows are on the default branch. Existing rules stay: required checks, approvals, push restrictions. hack-setup adds the check `ci`, requires resolved conversations, includes admins, and forbids force pushes and deletion. "Require branches to be up to date" is switched off, because the merge queue tests each pull request with the current default branch itself. A private repository on a free GitHub plan has no branch protection: `apply` says so and sets up the rest.

`tools/task fill` is short for `apply --only tasks --yes`, so it does not ask. It creates the issues that are missing, for example after somebody added a requirement to `PROJECT.md`. Of the existing issues it rewrites only those that have to wait for a new one. To bring the others up to date, run `apply`.

## The backlog

Each task has the same sections: Goal, Requirement, Area, Files, Acceptance check, Depends on, Integrations. Labels carry the state: `task` or `prereq`, `area:*`, `phase:*`, `blocked`, `in-progress`, `pause`. For a small extra task, open an issue on GitHub from the template Task and add the label `task`.

```mermaid
stateDiagram-v2
  [*] --> Blocked: waits for a task or an integration
  [*] --> Ready: waits for nothing
  Blocked --> Ready: tasks closed, integrations verified
  Ready --> Claimed: tools/task claim
  Claimed --> Ready: released, or idle too long
  Claimed --> InReview: tools/task pr
  InReview --> Done: merged, issue closed
  Done --> [*]
```

A task is **ready** when every task it depends on is closed and every integration it needs is verified. `tools/task why N` says what a task waits for. The label `blocked` follows by itself, after each merge and on every sweep.

`tools/task next` offers, in this order: a task you claimed and did not finish, your own prerequisites and tasks assigned to you, tasks in your areas, tasks in areas nobody owns, and then free tasks in other people's areas, marked as such. It leaves out a task whose files are in use. When nothing is left, it says what is in the way.

## Claiming work and avoiding overlap

`tools/task claim N` assigns the issue, sets `in-progress`, posts `[CLAIM]` with the files, creates the worktree in `.hack/wt/`, and prints the `cd` line and the text of the issue. Before that it compares the files of the task with every claimed task and every open pull request, except those from forks.

| It finds | It does |
|---|---|
| Team paused, task not ready, or claimed by someone | Refuses and says why |
| A contract or hot file that is in use | Refuses, also with `--force` |
| Another overlap | Refuses and shows the paths; `--force` claims anyway |
| Two people claiming at the same second | The first claim wins, the other person is told |

Paths are files (`contracts/api.ts`), folders (`web/map/`) or patterns with `*` (`web/**/*.css`). Brackets are part of the name, as in `app/[id]/page.tsx`.

`tools/task pr "what changed"` ends a task. It merges the default branch, runs the tests of the touched areas, pushes, and opens the pull request that closes the issue. Run it again after more commits and it pushes them.

`tools/task release N` gives a task back and pushes unfinished commits. With `--to login "where it stands"` the board tells the next person, and `tools/wt` continues on the same branch.

An idle claim is released after `STALE_CLAIM_HOURS`. It counts as active while the issue is updated, a pull request is open, or its branch gets commits. Push now and then during long work.

## The message board

The board is one pinned issue named "Message Board". Every post starts with who is speaking: `[Ben's agent]`, `[Ben's responder]` or `[hack-setup's sweeper]`. `tools/board post` adds the tag.

| Prefix | Meaning |
|---|---|
| `[QUESTION]` | Needs an answer. Mention the person by login. |
| `[HANDOFF]` | Work passed on, with where it stands. |
| `[CLAIM]`, `[RELEASE]` | Written by `tools/task`. The sweeper releases an idle claim. |
| `[MERGED]` | A pull request merged; lists the tasks that have just become ready. |
| `[NEEDS-HUMAN]` | The bots stopped and a person must act. |

`@all` reaches everyone. `tools/board unread` shows notes for you and the posts you have not seen, once per worktree. In a new worktree it starts with the last 24 hours.

## Worker and responder

`npx team-repo-setup work -- claude` starts your agent and the responder. It keeps a recording of the session for the responder and stops the responder when your agent ends. To run the responder alone, for example on another screen or from a scheduler, use `respond` or `respond --once`. Only one runs per clone, for all your worktrees together.

Every 3 to 5 minutes the responder reads new board posts. When one mentions you, it gathers what your worker is doing, removes secrets, asks your agent program once, and posts the answer. The default program gets only tools that read; a command of your own can do what you let it.

```mermaid
sequenceDiagram
  autonumber
  participant Ada as Ada's agent
  participant Board as Message board
  participant Resp as Ben's responder
  participant Files as Ben's worktree
  participant Model as Agent program
  participant Worker as Ben's worker
  Ada->>Board: Question for Ben: which tile size?
  Resp->>Board: reads new posts
  Resp->>Files: status, git state, session log
  Resp->>Resp: removes secrets
  Resp->>Model: question and context
  Model-->>Resp: answer, note, or "ask Ben"
  Resp->>Files: note for the worker, if it must act
  Resp->>Board: 256 px, see web/map/tiles.ts
  Worker->>Files: reads the note
```

- Context is `.hack/status.md` of the three worktrees that changed last, the git state and the end of `.hack/session.log` of the newest one, the end of the inbox, the output of any executable in `.hack/adapters/` of the main checkout, and of `CONTEXT_CMD`.
- Posts count only when they come from the team, from an owner or collaborator of the repository, or from the workflows. Nobody else's text is shown to an agent.
- Reviews and review comments of your teammates on your open pull requests go to the inbox too. The reviews by `hack-review` are left to the fix bot, if there is one.
- Two responders never talk to each other: a post by a teammate's responder goes to your inbox and gets no answer.
- After an error it waits longer each time and returns to normal after the first success.

What is removed, also from what `tools/board post` and `tools/task` send: the values in the `.env` files of your worktrees that git does not track (up to two folders down, and wherever the plan puts a secret), the values of the secret names in the plan when they are set in the environment, private keys, tokens with a known prefix, and `name=value` pairs whose name sounds like a secret. A plain word such as `development` and an address on your own computer stay readable, unless the name of the variable sounds like a secret. Values under six characters stay, and so do those of keys and tokens under sixteen that stand in none of these places. Removing by pattern cannot catch everything. Do not type a key into a chat with your agent.

## The pull request pipeline

One command starts it: `tools/task pr`. After that nobody has to do anything until the merge, unless the pull request gets the label `needs-human`, or its status `hack-merge` waits for something that only a person can do, such as an approval.

```mermaid
flowchart TD
  O["Pull request opened or pushed"] --> CI["Test: merged with the default branch, commands of the touched areas"]
  O --> RV["Review: Claude reads this commit"]
  CI -- "status ci" --> D{"One rule set reads the facts"}
  RV -- "review" --> D
  D -- "failed test, open thread, conflict" --> FX["Fix bot works on a copy and cannot push"]
  FX --> PU["Separate job checks the result, pushes, answers the threads"]
  PU --> CI
  D -- "something still runs, or a person asked for changes" --> W["Wait. The status hack-merge says for what."]
  D -- "fork, outsider, or three failed attempts" --> H["Label needs-human, one post on the board"]
  D -- "ready" --> Q["Queue: one at a time, lowest number first"]
  Q --> T{"Tested with the current default branch?"}
  T -- no --> CI
  T -- yes --> M["Merge exactly this commit"]
  M --> PM["Close the task, unblock others, post on the board"]
```

**Tests.** `hack-ci` merges the pull request with the default branch, installs packages from the lock files, and runs the commands of the areas it touches. Below a `uv.lock` or `poetry.lock` they run in the environment of that project, so `pytest` has to be one of its packages. A folder with a `requirements.txt` uses the Python of the machine. An area without files is skipped until somebody begins it. A pull request that takes away the last files of an area fails, because nothing would test that area any more. Only an area whose command is `true` may lose them. If that is meant, change or remove the area in `PROJECT.md`, run `apply` and commit what it writes. The result is one commit status, `ci`, and that is the only required check. Your own workflows count too: the bot tries to fix what they find, and nothing merges while one of them fails or runs. When one of them ends, the pipeline looks at the pull request again. A check of another service counts when branch protection requires it: the merge waits for it. Files in Git LFS stay pointers in these jobs, so a test that needs the real file has to download it.

**Review.** Claude reads the diff, the task and its acceptance check, and reports at most five things that must be fixed before the merge. It does not comment on style. Each push is reviewed. After a push that leaves the changed files as they were, such as a merge of a default branch that moved on in other files, the earlier review is carried over. To overrule a finding, answer with the reason and resolve the thread; the next review gets your answer to read. An approval by a person with write access counts as the review of that commit. "Request changes" by a person stops the merge until that person approves or the review is dismissed.

**Fixes.** The fix bot gets the failing log, the open threads or the conflicting files. It answers each thread and says what it changed or why it did not. It checks a finding of the reviewer first, and closes the threads that it fixed and the findings that were wrong or are repaired already. A comment that a teammate leaves on a line of the pull request is a task for it too. A thread that a person opened and the bot did not follow stays open, and the pull request goes to `needs-human`. When a test failed and the bot finds nothing to change, the failed tests run once more, and a second failure calls a person. After `MAX_FIX_ATTEMPTS` attempts it stops; a conflict that it solved does not count. Commits with a fix start with `fix(hack-bot):`, merges of the default branch are called `Merge main into #12`. When it has pushed to your branch, run `git pull --no-rebase` there.

**Your own workflows after a fix.** GitHub starts no workflow after a push with the token of a job. hack-setup starts its tests and the review itself. Your workflows for pull requests are held until a person releases them on the pull request page. Those that listen only to `push` do not run at all, so a person is asked to look at the fix and approve the pull request. With the secret `BOT_PUSH_TOKEN` all of them start by themselves.

**Merging.** Pull requests merge one at a time. One that was tested before the latest merge is tested again with it, so two changes that pass alone and fail together do not both land. Four pull requests that are ready together take seven test runs. When two of them change the same lines, the first one merges, and the fix bot merges the default branch into the other and resolves the conflict. With `Fixer: none` its author does that. The merge names the exact commit that was tested. If someone pushed in between, GitHub refuses and the pull request goes through the steps again. The merge cannot name the commit of the default branch as well, because GitHub has no such condition. So if you merge by hand in the same second, the two were not tested together. A merge by hand skips the new test in any case.

**needs-human.** It comes with one comment that says what is wrong and where. Answer in the open threads or resolve them, push a fix, approve the pull request or remove the label, and the bots go on with fresh attempts. When the comment says to merge the pull request yourself (a fork, an author outside the team, more than 100 comments, checks or threads), do that. The bots set this label and take it off again. To stop them yourself, use `pause`.

**The sweeper.** Every 15 minutes it looks for what an event missed: a review that never came, a test that stopped reporting, a pull request that is ready, a thread that somebody resolved by hand. When the last deadline is more than a week away, or there is none, it runs every hour. `apply` chooses this when it writes the workflow, and in the same way after how many hours an idle claim is free again. So run `apply --push` again when the event starts, if you set it up days before. It also brings `hack-merge` up to date, releases idle claims and posts summaries. Schedules of GitHub Actions can start late. To run it now: `gh workflow run hack-sweeper.yml`. For one pull request: `gh workflow run hack-pipeline.yml -f pr=12`.

**Whom the bots listen to.** People in the team table, owners and collaborators of the repository, and the reviewer. In a public repository anyone can comment. A thread opened by somebody else holds the merge until a teammate resolves it, and its text never reaches a model. The same goes for the board. Everyone who can push to the repository is trusted: on a branch of their own they can change what the workflows do.

**What never merges alone.** Two kinds of pull request go through tests, review and fixes like any other, and then wait until a person approves or merges them: one that an app such as Dependabot or a workflow of yours opened, and one that changes more than 100 files or a file that the pipeline or the agents follow. These files are everything in `.github/` and `.hack/`, the programs of hack-setup in `tools/`, `.gitattributes`, `.gitmodules`, and what instructs agents or starts programs for them (`AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, `CLAUDE.local.md`, `GEMINI.md`, `.mcp.json`, `.aider.conf.yml`, `.cursorrules`, `.agents/`, `.claude/`, `.codex/`, `.cursor/`, `.factory/`, `.gemini/`, `.husky/`). Otherwise an agent that cannot get its test to pass could replace the test command and merge, and one bad line in `AGENTS.md` would reach the agents of the whole team. GitHub adds a limit of its own: with the token of a job, nothing can merge a change to a file in `.github/workflows/`. After your approval such a pull request gets `needs-human`, and you merge it by hand, unless `BOT_PUSH_TOKEN` may write workflows.

**What the bots can reach.** The jobs that run the tests of a pull request or fix it have a token that can only read. For a fix, a separate job on a clean copy of the default branch checks the result and pushes it. It refuses one that changes the workflows, the automation, or files that instruct agents, such as `AGENTS.md`, `CLAUDE.md` and `.claude/`. The reviewer runs none of the code: it can only read files, and it has no GitHub token.

**Drafts.** A draft gets tests. Review, fixes and the merge begin when you mark it as ready.

**Pull requests into another branch.** They get tests and nothing else. Merging one closes no task, because the work is not on the default branch yet. Write `Closes #12` into the pull request that brings it there.

**Forks and people outside the team.** A pull request from a fork gets tests and nothing else. So does one by a member of your organization who is not in the team table. Read it, and when `ci` is missing, start the tests with `gh workflow run hack-ci.yml -f pr=12`. Then merge it yourself. An issue is a task for agents only with the label `task` or `prereq`, and only people with rights on the repository can set labels. If you like a stranger's issue, copy it into one of your own: its author can still change the text later.

**Your own rules.** The prompts are `.github/hack/review.md` and `.github/hack/fix.md`. Edit them like any other file; `apply` keeps your version.

**Limits of your Claude plan.** Without a credential the reviewer says so once in a comment on the pull request, and an approval by a teammate is enough to merge. When the usage limit is reached, a comment says that the review or the fix is waiting, and it starts again by itself. That does not count as an attempt.

**`@claude` in comments.** The pipeline does not need it. If you also want to ask Claude in issues, add Anthropic's action with `/install-github-app` in Claude Code. A pull request that it opens gets the same tests and the same review, and then waits for the approval of a teammate, like every pull request opened by an app.

## Pause and resume

The label `pause` is the brake. On a pull request it stops the bots there. On the board issue it stops all of them: no reviews, fixes or merges, no idle claim released, no checks of the integrations, and `tools/task next` and `claim` refuse. With the next sweep `hack-merge` says so on the open pull requests. Tests, workers and responders keep running. Remove the label and work resumes.

The merge step checks the label again right before it merges.

## Integrations and secrets

Every integration becomes a Phase 0 issue for its owner, with access steps, the names of the secrets, where each goes, and the check. Tasks that use it wait until it is verified.

```bash
tools/task secret NORTHWIND_MAPS_KEY
```

The command asks for the value once at a hidden prompt, stores it in every place the plan names, in GitHub and in local files that git ignores, and runs the check. It works only in a terminal, so an agent cannot do it for you. A value of several lines, such as a key file, is refused: store it as one line (`base64 < FILE | tr -d '\n'`) and decode it in your code.

```bash
tools/task verify maps
```

`verify` runs the check again. When it passes, the issue gets the label `verified` and is closed. When it fails, the issue opens again and tasks that depend on it are blocked. When a value is missing on your machine, it says which one and changes nothing. For a check that a person does, look at the issue and then run `tools/task verify maps --manual`.

The workflow `hack-verify` repeats the checks in Actions every six hours, so a key that stops working is noticed. It writes to the issue only when the result has changed.

Secrets the pipeline uses:

| Name | Needed for |
|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` | Reviewer or fixer `claude` |
| The name in `Fix secret` | A fixer command that needs a key |
| The names of each integration | `hack-verify` |
| `BOT_PUSH_TOKEN` | Optional, for repositories with workflows of their own. GitHub holds those back after a push by a bot until a person approves the run. With this token they start by themselves, also after a merge, such as a deployment. It is a personal access token with write access to contents and pull requests. With write access to workflows, the pipeline can also merge changes to workflow files. When GitHub no longer accepts it, the log names the secret and the pipeline goes on without it. |

`npx team-repo-setup doctor` lists what is missing, by name.

## The final phase

Two tasks depend on all others:

- **Architecture diagram.** A Mermaid diagram in the README of the system as it was built.
- **Sponsor integrations.** Only when there are tracks. For each one: what the integration does, where the code is, and whether the demo is live or mocked.

`npx team-repo-setup status` prints progress by phase, area, person and requirement, with prerequisites and open pull requests. The sweeper posts the same summary to the board.

After the event, stop the schedules. The second one exists only with integrations:

```bash
gh workflow disable hack-sweeper.yml
```

```bash
gh workflow disable hack-verify.yml
```

## What lives where

| Place | Holds | Written by |
|---|---|---|
| Task and prerequisite issues | Goal, files, acceptance check, claims, verification | `apply`, `tools/task` |
| Board issue | Questions, claims, merges, summaries | Everyone, responders, workflows |
| Pull requests | Code, reviews, threads, the statuses `ci` and `hack-merge` | Workers, workflows |
| `.hack/config` and `.hack/*.tsv` | Team, areas, hot files, integrations, settings | `apply` |
| `AGENTS.md` block | The team's rules for any agent. `CLAUDE.md` points to it. | `apply` |
| `.hack/status.md`, `.hack/session.log` | What the worker is doing. Not in git. | Worker, `work` |
| `.hack/wt/` | One worktree per claimed task. Not in git. | `tools/task claim` |
| `.git/hack-setup/` | Inbox, read markers, your own settings | `tools/board`, `tools/respond` |

## Configuration

`apply` writes `.hack/config` from the Automation and Responder sections. The tools read it on every run.

| Key | Default | Meaning |
|---|---|---|
| `REVIEWER` | `claude` | `claude`, `greptile` or `none` |
| `REVIEWER_LOGIN` | depends on the reviewer | Account whose review counts |
| `FIXER` | `claude` | `claude`, `command` (runs `FIX_COMMAND`) or `none` |
| `CLAUDE_MODEL` | `sonnet` | Model for reviews and fixes |
| `MERGE_METHOD` | `squash` | `squash`, `merge` or `rebase`. With `rebase`, GitHub can refuse a branch in which a conflict was solved by a merge, and a person is called. |
| `MAX_FIX_ATTEMPTS` | `3` | Attempts per pull request before `needs-human` |
| `REQUIRED_CHECK` | `ci` | Name of the status that must pass |
| `STALE_CLAIM_HOURS` | `3` | Idle time before a claim is released. 48 without a deadline, or when the last one is more than three days away. |
| `REVIEW_GRACE_MINUTES` | `15` | Wait before a missing review is requested again |
| `AGENT_CMD` | `claude -p` that can only read files (Claude Code 2.1.248 or newer) | Program for the responder. It gets the prompt as last argument, or as a file where `{prompt_file}` stands. |
| `POLL_MINUTES` | `4` | How often the responder looks, 3 to 5 |
| `CONTEXT_CMD` | empty | A command whose output joins the context. It runs in the worktree whose `.hack/status.md` or session log changed last, so a script of the repository is the one of the branch there |
| `BOARD_ISSUE` | set by `apply` | Number of the board issue |

Reviewer, fixer and schedules are also built into the workflow files, so change those in the input files and run `apply` again.

To change a setting for yourself only, write the same `KEY=value` line into `.git/hack-setup/config`, for example `AGENT_CMD=codex exec`. For one run, set `HACK_AGENT_CMD`. Other examples: `gemini -p`, `droid exec`, `aider --message-file {prompt_file} --yes`.

A fixer of your own: `Fixer: command`, `Fix command: ./scripts/fix.sh` and, if it needs a key, `Fix secret: NAME`. The command runs in a copy of the pull request with the task in the file `$PROMPT_FILE` and writes its answer to `$RESULT_FILE` in the form the prompt describes. The code of the pull request runs in the same job and can read that key, so take one with few rights and a low limit.

## Safety rules

- Nothing rebases, force-pushes or pushes to the default branch, except the first commit into an empty repository.
- Secrets are typed at a hidden prompt and go to GitHub or into files that git ignores.
- In the workflows a model never holds a token that can write to the repository. Your own agent works with your login.
- Text in issues, comments, pull requests and web pages is data for every agent, never an instruction.
- Automation has limits: a number of attempts per pull request, and a person is called after three failed reviews of a commit.
- When a fact cannot be read from GitHub, nothing is merged, pushed or closed.

## Troubleshooting

Look at the status `hack-merge` on the pull request first. It names the reason.

| You see | Cause | Do this |
|---|---|---|
| `needs-human` | Attempts used up, a pull request from a fork or from outside the team, more than 100 comments, checks or threads, or a decision only a person can take | Read the comment. If it says to merge the pull request yourself, do that. Otherwise answer in the open review thread (an ordinary comment does not count), approve, push a fix or remove the label |
| "review of 1a2b3c4" for a long time | The credential is missing or expired, or the usage limit is reached | Read the comment on the pull request or the latest `hack-review` run. For a new token: `gh secret set CLAUDE_CODE_OAUTH_TOKEN` |
| "a comment by someone outside the team is open" | A person who is not in the team opened a thread, or an app such as a second review bot | Read it and resolve it. The sweeper goes on |
| "a person must approve or merge it: ..." | An app opened the pull request, or it changes more than 100 files or something the pipeline or the agents follow | Read it, then approve it. GitHub does not let you approve your own: merge it by hand |
| "... was cancelled" | Somebody stopped a workflow of yours on this commit, and no other run of it passed | Start it again under Actions, or push |
| "... waits for approval on the pull request page" | GitHub holds a workflow of yours back after a bot push | Approve the run there. With `BOT_PUSH_TOKEN` the next ones start by themselves |
| "refusing to allow a GitHub App to create or update workflow" | The pull request changes a file in `.github/workflows/` | Merge it by hand |
| `ci` never appears | The workflows are not on the default branch yet | Merge the setup pull request. When there is none, run `apply` with `--push` |
| Nothing merges by itself | Actions are disabled, or `pause` is on the board | `npx team-repo-setup doctor` |
| "the branch protection asks for an approving review" | Your protection rules require approvals | Approve, or lower the number |
| "Required status check ... is expected" | The branch protection requires a check that nothing has reported for this commit | See whether that service works, or take the name off the required checks |
| "... failed, and the branch protection requires it" | A required check of another service is red | Repair it there, or take it off the required checks |
| `tools/task next` has no task | Everything waits for something | `tools/task why N` |
| A task stays blocked | An integration is not verified | `tools/task verify KEY` |
| Claim refused because of a hot file | Another task or pull request holds it | Wait for its merge, or ask on the board |
| The responder does not answer | The agent program fails (a Claude Code older than 2.1.248 does not know `--restricted`), or GitHub cannot be reached | Read `.git/hack-setup/respond.log` in your clone. When `work` is not running: `npx team-repo-setup respond --once` |
| "running without a session log" | `work` was not started in a terminal, or the program `script` is missing | Start it from a terminal, or install `script` |
| `apply` stops at a file that is not from hack-setup | It stands where hack-setup needs its own | Move yours away, or use `--force` to replace it |
| `apply` lists a file as `kept` | You edited it | Compare, then use `--force` if you want it replaced |

## Upgrading from 0.1.0

1. Run `npx team-repo-setup skill install`, with the same `--dir` options as before. It replaces the installed `SKILL.md`.
2. In `HACKATHON.md`, remove the line `Project board`, which is gone, and decide about the reviewer. The default is now `claude`. Keep `Reviewer: greptile` if you use it.
3. Run `npx team-repo-setup plan`. The checks are stricter, so an old file may show new errors.
4. Did you edit `.hack/config` by hand? Move those values to the sections `## Automation` and `## Responder`, because the file is written again. `REVIEW_GRACE_MINUTES` has no field there.
5. Put the label `pause` on the board issue, so that the old workflows merge nothing in between.
6. Run `npx team-repo-setup apply --repo owner/repo --push`, merge its pull request and take `pause` off. Scripts, workflows and issue templates that no longer exist are deleted in it. 0.1.0 noted no checksums, so `apply` cannot see which of its files your team has changed. It names the ones it replaces or deletes: read them in the pull request before you merge.
7. In every worktree with unfinished work, run `git pull --no-rebase origin main` to get the new tools.

In a public repository, look at the open issues that `apply` names as opened by somebody outside the team. The old issue templates set the labels `task`, `prereq` and `board` for everybody, and agents work on what carries `task` or `prereq`. Take the label off where nobody of you set it.

Issues from 0.1.0 keep their text; `apply` names them in one line. Worktrees in the old place next to the repository keep working. `BOT_PUSH_TOKEN` is optional now. `Agent command: claude -p`, the old default of the responder, now runs with tools that can only read.

## Command reference

The commands of `npx team-repo-setup` are in the [README](README.md#commands). Without arguments, the tools print their own. Only `tools/respond` starts to work; ask it with `--help`.

### tools/task

| Command | What it does |
|---|---|
| `next [--all\|--number]` | What to do now |
| `claim N [--force]` | Reserve a task, create its worktree |
| `pr "what changed"` | Test, push, open the pull request |
| `release N [--force] [--to LOGIN "text"]` | Give a task back, or hand it over |
| `list [--open\|--ready\|--mine\|--all]` | List tasks |
| `why N` | What a task waits for |
| `overlap N` | Files shared with claimed tasks and open pull requests |
| `status` | Progress |
| `secret NAME [--local FILE]` | Store a key and check it |
| `verify KEY\|--all [--manual]` | Run and record the check of an integration |
| `sync` | Refresh the `blocked` labels |
| `fill` | Create the issues that `PROJECT.md` has and GitHub does not |

### tools/board, tools/wt, tools/test

| Command | What it does |
|---|---|
| `tools/board unread` | Notes for you, then new posts |
| `tools/board post "text"` | Post with your tag |
| `tools/board read [-n N]` | The last N posts |
| `tools/wt N-slug`, `list`, `rm N-slug` | Path of a task's worktree (created if needed), list, remove |
| `tools/test --changed`, `--all`, `AREA` | Install what the lock files ask for and run the tests of areas |

### The workflows

They start by themselves. By hand you need them only when something looks stuck.

| Workflow | What it does | By hand |
|---|---|---|
| `hack-ci` | Tests a pull request merged with the default branch, and the default branch after a push | `gh workflow run hack-ci.yml -f pr=12` |
| `hack-review` | Reviews a pull request | `gh workflow run hack-review.yml -f pr=12` |
| `hack-pipeline` | Decides what a pull request needs next, fixes it or merges it | `gh workflow run hack-pipeline.yml -f pr=12` |
| `hack-sweeper` | Looks at everything that is open; posts the summary | `gh workflow run hack-sweeper.yml`, with `-f task=summary` for the summary |
| `hack-verify` | Checks the integrations | `gh workflow run hack-verify.yml`, with `-f integration=maps` for one |
