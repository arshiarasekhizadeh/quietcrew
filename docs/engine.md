# Engine verification

M3 live run in a temporary Git repository. No local paths or transcripts are recorded.

- Result: **PASS**
- Parallel edits: Claude and OpenCode, each in its own worktree
- Review: Codex in a read-only worktree created from the merged run branch
- Retries used: none
- Before Apply: original branch, index and files unchanged
- Apply: exactly claude.txt and opencode.txt staged
- Processes: all agent process groups exited

## Live settings

- opencode: mode quietcrew; model tff/kimi-k3.1-pro; effort default
- claude: mode default; model opus; effort high
- codex: mode read-only; model gpt-6-luna; effort medium
