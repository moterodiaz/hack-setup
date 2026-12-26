# Optional context adapters

The responder answers from `.hack/status.md`, the git state and the shared inbox `.git/hack-setup/inbox.md`. If your
terminal or agent can tell more, put an executable script here that prints it. The responder runs the scripts in this
folder of the main checkout and uses the first 4 KB of each, with secrets removed. It never runs those in a worktree,
because a branch can come from somebody else. What a script prints counts even when it fails.

Adapters are local to your machine. Keep personal scripts out of git with `.git/info/exclude`.
