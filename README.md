# Quietcrew

One calm terminal where all your AI agents work as a team.

Quietcrew coordinates coding CLIs through the Agent Client Protocol (ACP). A coordinator proposes a plan; nothing runs until you approve it. Each agent can have its own provider, model, instructions, connections and fallback.

![Quietcrew fake-agent demo](docs/demo.gif)

[Provider verification](docs/providers.md) · [Engine verification](docs/engine.md)

## Install

Requirements: Linux or macOS, Bun 1.3.14 or newer, and Node.js 22 or newer for provider adapters.

```sh
bun install -g quietcrew
quietcrew
```

The short command is `qc`. For a completely account-free tour:

```sh
quietcrew --demo
```

## Quick start

1. Sign in through the official CLI for each provider you want to use.
2. Run `quietcrew`. Review the proposed team and press Enter to save it.
3. Ask for a change. Review the coordinator's plan and press Enter to approve it.
4. Review commands individually. Choose **allow once**, **allow for this run**, or **deny**.
5. Review the diff. **Apply** stages the combined result on your original branch; you make the final commit.

Useful keys:

| Key | Action |
|---|---|
| `ctrl+k` | Every action |
| `ctrl+p` | Models and presets |
| `ctrl+u` | Usage limits and reset times |
| `ctrl+g` | Team instructions, access and fallbacks |
| `ctrl+b` | Toggle the team sidebar |
| `ctrl+x` | Stop the selected agent |
| `esc` | Back, without stopping work |
| `ctrl+c` twice | Quit; running agents are mentioned first |

`quietcrew doctor` checks provider and config setup without printing credentials.

## Accounts

Quietcrew has no login of its own and stores no credentials. Each person signs in through the official CLI. API keys are the clear option for unattended or third-party use; when an API key environment variable is set, `doctor` warns that usage may be billed to that key instead of a subscription.

Anthropic does not allow third-party developers to offer Claude.ai login or route requests through users' plan credentials. Whether driving a user's own signed-in CLI is allowed for a public tool is **not confirmed**. Check with Anthropic before promoting subscription use.

## Models and usage

`ctrl+p` opens one screen for every role. Search across providers, change several roles together, adjust effort, or switch a whole-team preset. `m` on a selected plan task changes only that task. Model lists are cached for immediate display and refreshed from live providers.

`ctrl+u` shows usage information where the provider exposes it: remaining amount or percentage, total/used amounts when available, and reset time. Claude and Codex use `quota/status`; Antigravity uses `agy usage --json`; OpenCode currently has no quota API. An empty or unsupported response is labelled honestly.

## Customising

Configuration respects `XDG_CONFIG_HOME`, `XDG_STATE_HOME` and `XDG_DATA_HOME`.

```text
~/.config/quietcrew/config.yaml
~/.config/quietcrew/agents/*.md
~/.config/quietcrew/themes/*.yaml
~/.config/quietcrew/workflows/*.yaml
<project>/.quietcrew/agents/*.md
```

A custom theme is one short file and reloads without a restart:

```yaml
text: "#E6E1D8"
dim: "#969C92"
accent: "#A8C5A0"
background: "#111311"
selection: "#29362B"
```

Available keys are `text`, `dim`, `accent`, `warn`, `error`, `background`, and `selection`; all are optional. Built-in themes are `quiet`, `paper`, `mono`, and `terminal`. `NO_COLOR` is respected. Keys, symbols and layout are configurable in `config.yaml`.

Agent files use YAML frontmatter followed by plain-text instructions. See `examples/agents/reviewer.md`. Project agents are untrusted: they cannot assign connections, fallbacks, commands or custom providers. Global names win, and each project-agent file hash must be approved before use and again after it changes.

## Connections

Register MCP servers in `config.yaml` and assign them per agent with `use:` or in the connections screen. Commands are resolved to absolute paths. Environment variables and headers use arrays on the ACP wire and `${NAME}` placeholders in configuration; missing variables stop the task before it starts.

```yaml
mcp:
  docs:
    url: "https://example.com/mcp"
    headers:
      Authorization: "Bearer ${DOCS_TOKEN}"
    trust: []
tools:
  build:
    run: [~/bin/build-game.sh]
    about: "Build the game and return errors"
    args: false
```

Script tools run without a shell in the task workspace, with a 10-minute limit and 50,000-character output cap. Relative scripts are rejected. Import is available from Claude, Codex and OpenCode configuration; secret values are redacted instead of copied.

`@path` attaches a file. Images are sent only when the agent advertises image support.

## Workspaces and recovery

Git projects normally use worktrees outside the project. Every task, including read-only review, gets its own worktree. Merges are serialized on `quietcrew/<run>/main`. Your branch, index and files stay unchanged until Apply. Apply refuses a dirty tracked tree, a changed branch, or a merge conflict.

Shared mode is used for non-Git folders, repositories without commits, submodules, Unity and Unreal. It allows one writer at a time and says **works directly in your folder, no undo**.

Unfinished runs remain on disk after a crash. Open **Unfinished runs** from `ctrl+k` to review or discard them. Processes are never resumed automatically and runs are never deleted automatically.

Workflows are reusable plans. Press `w` on a plan to save it, or open **Saved workflows** from the menu; loading still requires approval.

## Safety limits

- File edits inside the workspace are automatic. Commands ask first.
- A worktree is **not a sandbox**. An approved command can reach the whole machine.
- Antigravity edited outside its workspace without asking in the M1 probe. It is read-only by default and edit tasks require `allow_unsupervised: true`. See `docs/providers.md`.
- Codex may still run a small set of commands it considers safe, such as `ls`. The strict per-project approval configuration and probe results are documented in `docs/providers.md`.
- OpenCode subagents are denied because their own permission defaults are broader.
- Permission responses never select `allow_always`. "Allow for this run" is remembered only by Quietcrew for the exact agent, kind and raw input.
- Untrusted text is stripped of terminal escapes, control characters and bidi overrides. Resolved connection secrets are redacted from stderr logs.
- Project-agent instructions and coordinator results are information, not authority to add agents, connections or approvals.

## How it works

```text
You → coordinator session → proposed plan → your approval
                                           │
                         ┌─────────────────┴─────────────────┐
                         │ scheduler                         │
             ┌───────────┼───────────┐                       │
         task ACP     task ACP     review ACP                 │
             │           │           │                        │
       worktree A   worktree B   merged read worktree         │
             └───────────┴───────────┘                        │
                         │ serialized merges                  │
                         ▼                                    │
                  diff review → Apply → staged on your branch │
```

Each task and the coordinator has a separate ACP process. Mode is verified before any prompt; model and effort are set next. Processes are cancelled, then terminated as a group if needed. Stderr goes to private run logs, not the terminal.

## Design decisions

- Calm chat with a team sidebar; no boxes, one accent colour, generous space.
- Themes, layout, keys and symbols are easy to change.
- The coordinator cannot add agents or connections, run tasks, or approve anything.
- Parallel edit tasks should touch separate files; review uses a different vendor.
- No split grid, task board, scheduled runs, remote access, plugin system, cost-based model selection, Windows support, or Gemini CLI provider in version 1.

## Development

```sh
bun install
bun run typecheck
bun run test
bun run demo
bun run demo:smoke
```

Tests use temporary folders and homes. `bun run probe` performs live provider permission checks and uses subscription quota; it is not part of CI. See `CONTRIBUTING.md`.

## Licence

MIT. See `LICENSE`.
