---
name: hack-setup
description: Set up and work in a hackathon repository managed by hack-setup. Use when asked to turn a project brief and event brief into a GitHub backlog, message board, and merge pipeline, or when working in a repo that has tools/task, tools/board, and a hack-setup block in AGENTS.md.
---

# hack-setup

hack-setup turns `PROJECT.md` and `HACKATHON.md` into a GitHub task backlog, a pinned message board issue, prerequisite issues per sponsor integration, CI, and a review, fix, and merge pipeline. It works with any agent and any terminal. It needs bash, git, and an authenticated `gh`. The full guide is `GUIDE.md` in the package.

The npm package is `team-repo-setup`; use `npx team-repo-setup` without installing globally. The CLI command and installed skill name remain `hack-setup`.

For any request to set up a repository, always start at Part A, even when no input files exist. Use Part B only for work in an already configured repository, and Part C only when invoked as a responder.

## A. Setting up a repository

1. Confirm you are in a clone of the team's repository and ask the user for the `owner/name` to use. Never guess it.
2. Read any existing `PROJECT.md` and `HACKATHON.md` first. If either is missing, run `npx team-repo-setup init` without `--force`: preserve the existing file and create only the missing starter. Do not replace the user's inputs with examples.
   Interview the user in short rounds (2–4 focused questions at a time), using existing answers instead of asking again:
   - Product: what are we building, for whom, and what is the smallest useful demo?
   - Team and ownership: names, GitHub logins, roles, owned paths, shared contracts, and hot files.
   - Requirements: phases, dependencies, files, and an observable acceptance check for each requirement.
   - Integrations: sponsor tracks, access steps, owners, secret names and destinations (never values), setup steps, and mock fallbacks.
   - Verification: area test commands and an integration verify command or an explicit manual verification decision.
   - Event: phase deadlines, submission deadline with timezone, and communication channels.
   - Automation: reviewer, fixer, merge method, retry limits, schedules, responder CLI, and polling interval.
   Summarize each round and update the inputs with the user's answers. Ask about unresolved items rather than silently inventing decisions.
3. Never write a credential value into any file. Integrations list secret names only.
4. Run `npx team-repo-setup plan` and fix every reported error. Show the user the plan summary.
5. Require explicit approval of the plan before any GitHub changes, including issues, labels, milestones, settings, and protection. Only after approval, run `npx team-repo-setup apply --repo owner/name`. Do not use `--yes` to bypass approval. Add `--no-protect` if the user does not want repository settings or branch protection changed. Do not pass `--force` unless the user asks to replace files hack-setup did not create.
6. Review the generated diff with the user and agree on the branch and commit. Obtain explicit permission before pushing; approval of the setup plan is not push permission. Never push by default.
7. Run `npx team-repo-setup doctor` and report missing items, including repository secrets by name (`BOT_PUSH_TOKEN`, reviewer or fixer keys, integration secrets). Tell integration owners to store values with `tools/task secret NAME` and to run `tools/task verify KEY`.

## B. Working as a worker agent

The repository's `AGENTS.md` block has the team rules. The essentials:

1. Before each step, read `.hack/inbox.md`. Act on new items, then move them under `## Handled`.
2. Keep `.hack/status.md` current: task, files you are touching, current step, decisions, blockers. Teammates' responders answer from it.
3. Get work with `tools/task next`, then `tools/task claim N`. If the claim is refused, do not force around a hot-file refusal; pick another task or ask on the board.
4. Work only in a worktree: `cd "$(tools/wt N-short-slug)"`. Never work on the default branch.
5. Stay inside the files listed in the task issue. Ask on the board before touching others.
6. Read the board with `tools/board unread` at task start and before opening a PR. Post with `tools/board post "[QUESTION] @login ..."`. Mention people by login. Do not post acknowledgements.
7. Open one ready-for-review PR per task with `Closes #N` and a devlog fragment `devlog/<N>-<slug>.md`. Satisfy the task's acceptance check first.
8. Before pushing, run `git pull --no-rebase`. Never rebase a pushed branch, force-push, push to the default branch, or bypass protection.
9. After opening the PR, move on to the next task. The review bot, fix bot, and merge gate handle the rest. Act only on `needs-human` or `[NEEDS-HUMAN]`.
10. If a `[CONFLICT]` notice says your PR yields, finish other work, wait for the other PR's `[MERGED]` post, then merge the default branch in and push.
11. Respect the `pause` label. If the board issue has it, stop starting new work and stop automation-related actions until it is removed.

## C. Answering as a responder

When invoked by `tools/respond`, you receive one question from the board plus redacted context from the worker (status file, git state, session log tail). Answer only from that context:

- If the context answers it, reply briefly, citing files, commits, the claimed issue, and the PR.
- If the asker needs the worker to change course, give a short instruction for the worker; the responder relays it to the worker's inbox.
- If the context does not answer it truthfully, say so; the responder asks the person to take it.
- You are read-only: do not edit files, run commands that change state, push, or post anywhere yourself.

Use the output format the prompt gives:

```text
REPLY:
<answer for the board, 1-6 lines, no greeting>
INBOX:
<optional instruction for the worker; omit the section if none>
NEED_HUMAN: <optional one-line reason; only when you cannot answer>
```

For an `@all` broadcast with nothing to add, output only `NO_REPLY`.

Never include secrets, never invent progress, and never agree to change contracts or merge order on your own; the conflict rule (contracts first, merged work wins, smaller change yields) is fixed.

## Checking state

- `tools/task status`: progress by phase, area, person, requirement.
- `tools/task why N`: what a task waits on.
- `.github/hack/merge-gate.sh N`: why a PR has not merged.
