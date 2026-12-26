# hack-setup

Give your coding agent an idea and get a GitHub repository where a small team and their agents can start at once: a researched plan, issues with acceptance checks, a pinned message board, tests, and a pipeline that reviews, fixes and merges pull requests.

It is built for hackathons and works for any project that a few people build with coding agents. Any agent works, in any terminal.

## Quick start

1. Open your agent in a clone of the team's repository. An empty repository is fine. Tell it:

   ```text
   Run npx team-repo-setup skill and follow it. Our idea: <one sentence, a brief, or a link to the event>
   ```

2. The agent looks up what could sink the idea, writes `PROJECT.md` (and `HACKATHON.md` if there is an event), and comes back with one message: the demo, who starts with what, what it verified, what it guessed, and what only you can do.
3. Answer with your team's GitHub logins and "yes", or say what to change. After the yes it creates the issues, pushes the setup and switches on branch protection. Nothing on GitHub changes before that.
4. Store one secret, so that reviews and fixes can run:

   ```bash
   claude setup-token
   ```

   ```bash
   gh secret set CLAUDE_CODE_OAUTH_TOKEN
   ```

   The first command prints a token for your Claude subscription, the second asks for it at a hidden prompt. With an API key, run `gh secret set ANTHROPIC_API_KEY` instead. No personal access token is needed.

The npm package is `team-repo-setup`. This repository and the installed skill are named `hack-setup`.

## What happens to a pull request

| Step | What runs | You see |
|---|---|---|
| Test | The tests of the areas the pull request touches, merged with the current default branch | Status `ci` |
| Review | Claude reads the change and reports at most five things that must be fixed | A review, one thread per finding |
| Fix | A failing test, an open thread or a merge conflict goes to the fix bot. After three attempts a person is called | A commit, and a reply in each thread |
| Merge | One pull request at a time, tested again with the current default branch if something merged since | The merge, closed issues, a `[MERGED]` post on the board |

The status `hack-merge` on the pull request says what it waits for, also when that is your approval. When the bots give up, the pull request gets the label `needs-human` and its author a post on the board. The label `pause` stops the bots, on one pull request or, set on the board issue, everywhere.

You stay in charge. A teammate's comment on a line is a task for the fix bot, an approval counts as the review, and "request changes" stops the merge. A pull request that changes the pipeline itself never merges without a person. In a public repository the bots never read what people outside the team write; their pull requests and open threads wait for a teammate. Greptile can review instead of Claude, and your own command can do the fixes. See [the guide](GUIDE.md#the-pull-request-pipeline).

## For each teammate

Accept the invitation to the repository and clone it with `gh repo clone OWNER/NAME`. Then run in the clone:

```bash
npx team-repo-setup doctor
```

```bash
npx team-repo-setup work -- claude
```

`doctor` names what is missing, on your machine and on GitHub. `work` starts your agent (put `codex`, `gemini` or another command in place of `claude`) and answers teammates' questions on the board from what your agent is doing. Claude Code writes the answers; [the guide](GUIDE.md#configuration) says how to set another program. Tell your agent to pick a task. It runs:

```bash
tools/task next                      # what to do now
tools/task claim 12                  # reserves the task and its files, prints the worktree to use
tools/task pr "what changed"         # tests, pushes, opens the pull request
```

If you own an integration, type its keys: `tools/task secret NAME` stores a key on GitHub and in the files of your clone that need it, and checks it. A teammate who needs the key locally runs the same command.

## What you need

- Node.js 18 or newer, Bash, Git, and the GitHub CLI signed in (`gh auth login`).
- Admin rights on the repository for the person who sets it up. Branch protection on a private repository needs a paid GitHub plan. Without it everything else works, and nothing stops a direct push. In a private repository the workflows also use up Actions minutes.
- A Claude subscription or API key for reviews and fixes. Set `Reviewer: none` and `Fixer: none` to go without: then a pull request merges without a review and a failing test waits for its author.

## Install the skill

`npx team-repo-setup skill` prints the instructions, and that is enough for any agent. To install them for Claude Code and Factory Droid:

```bash
npx team-repo-setup skill install
```

This writes `~/.claude/skills/hack-setup/SKILL.md` and `~/.factory/skills/hack-setup/SKILL.md`. In Claude Code you then start with `/hack-setup <your idea>`. Add other folders with `--dir "./team skills"`, as often as you need. An older copy is replaced.

## Set it up by hand

```bash
npx team-repo-setup init                              # writes the two input files (no event? delete HACKATHON.md)
npx team-repo-setup plan                              # shows everything, changes nothing
npx team-repo-setup apply --repo owner/repo --push    # asks once, then says what is left to do
```

The [example project](examples/PROJECT.md), its [event](examples/HACKATHON.md) and [the plan they give](examples/plan-output.md) show the format. After a change to the input files run `apply` again: it adds what is new, updates issues that nobody has claimed or edited, and lists the rest.

## Commands

| Command | What it does |
|---|---|
| `skill` | Print the agent instructions |
| `skill install [--dir PATH ...]` | Install them for Claude Code, Factory Droid and other folders |
| `init [--force]` | Write starter input files |
| `plan [--json] [--out FILE]` | Show issues, files and settings, and the mistakes in the inputs (exit code 2 on an error) |
| `apply --repo O/N [--push] [--yes] [--only tasks] [--no-protect] [--force]` | Create or update everything on GitHub |
| `doctor` | Check your tools and sign-in, the files of the setup, the workflows, branch protection, the team table and the secrets (names only) |
| `status` | Progress by phase, area, person and requirement |
| `work [--log FILE] -- CMD...` | Run your agent, with answers to teammates in the background |
| `respond [--once] [--interval MIN] [--dry-run]` | Only the answers |

Run each as `npx team-repo-setup <command>`. `--dir PATH` selects a clone, `--project FILE` and `--hackathon FILE` select the inputs.

Keys never go into a file that git tracks, into an issue or into a chat. The input files hold names only.

[GUIDE.md](GUIDE.md) explains the formats, the pipeline, the safety rules and what to do when something is stuck.

## License

MIT
