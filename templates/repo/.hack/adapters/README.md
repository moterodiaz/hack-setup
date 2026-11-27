# Optional context adapters

The responder reads `.hack/status.md`, git state, and the `hack-setup work` session log. Those work in
every terminal. If your terminal or agent harness can expose more, drop an executable script here.
The responder runs each one from the active worktree and adds its output (first 4 KB, redacted) to the
context. A failing adapter is skipped.

Examples of what an adapter can print:
- your multiplexer's "capture pane" output for the worker pane, if it has such a command
- the tail of your agent harness's transcript file

Adapters are local to your machine. Keep personal scripts out of git with `.git/info/exclude`.
