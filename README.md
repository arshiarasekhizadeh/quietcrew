# Quietcrew

One calm terminal where all your AI agents work as a team.

Quietcrew is an open-source, keyboard-first **multi-agent terminal for Claude Code, OpenAI Codex, Google Gemini (through Antigravity), OpenCode and ACP-compatible agents**. Build custom AI teams, assign models and MCP tools, inspect live agent work, and keep Git worktrees unchanged until you apply the result.

A coordinator proposes a plan and approval is required by default; optional Auto mode can approve plans and commands explicitly. Each agent can have its own provider, model, instructions, connections and fallback.

## Why Quietcrew

- Coordinate multiple AI coding CLIs through the open Agent Client Protocol.
- Customize every agent for coding, game development, research, writing, design and other workflows.
- Watch current tasks, commands and live transcripts in a calm keyboard-driven TUI.
- Use MCP servers, custom script tools, model presets, usage limits and per-agent fallbacks.
- Review parallel worktree changes before applying them, or run fully automatically with explicit Auto mode.

<video src="https://github.com/user-attachments/assets/2d3150fe-fdff-4678-b54c-f4805bac4e47" controls="controls"></video>

[Open the demo in a new tab](https://github.com/arshiarasekhizadeh/quietcrew/releases/download/v0.1.2/demo.mp4)

[Provider verification](https://github.com/arshiarasekhizadeh/quietcrew/blob/main/docs/providers.md) · [Engine verification](https://github.com/arshiarasekhizadeh/quietcrew/blob/main/docs/engine.md) · [v0.1.3 release notes](https://github.com/arshiarasekhizadeh/quietcrew/blob/main/docs/releases/v0.1.3.md)

## Install

Requirements: Linux or macOS, Bun 1.3.14 or newer, and Node.js 22 or newer for provider adapters.

Install the current release from npm:

```sh
bun install -g quietcrew
quietcrew
```

You can also install the GitHub `v0.1.3` tag with `bun install -g arshiarasekhizadeh/quietcrew#v0.1.3`, or a local checkout with `bun install -g /absolute/path/to/quietcrew`.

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
| `ctrl+o` | Agents, current work and live transcripts |
| `ctrl+a` | Enable or disable automatic approvals |
| `ctrl+u` | Usage limits and reset times |
| `ctrl+g` | Full team editor and lead-designed teams |
| `ctrl+b` | Toggle the team sidebar |
| `ctrl+x` | Stop the selected agent |
| `esc` | Back, without stopping work |
| `ctrl+c` twice | Quit; running agents are mentioned first |

Enter always accepts and clears your prompt. If the coordinator or a run is busy, the prompt is queued and sent when the current work finishes. `ctrl+x` stops active work and clears queued prompts.

`quietcrew doctor` checks provider and config setup without printing credentials.

## Accounts

Quietcrew has no login of its own and stores no credentials. Each person signs in through the official CLI. API keys are the clear option for unattended or third-party use; when an API key environment variable is set, `doctor` warns that usage may be billed to that key instead of a subscription.

Anthropic does not allow third-party developers to offer Claude.ai login or route requests through users' plan credentials. Whether driving a user's own signed-in CLI is allowed for a public tool is **not confirmed**. Check with Anthropic before promoting subscription use.

## Models and usage

`ctrl+p` opens one screen for every role. Search across providers, change several roles together, adjust effort, or switch a whole-team preset. `m` on a selected plan task changes only that task. Model lists are cached for immediate display and refreshed from live providers.

`ctrl+u` shows usage information where the provider exposes it: remaining amount or percentage, total/used amounts when available, and reset time. Claude and Codex use `quota/status`; Antigravity uses `agy usage --json`; OpenCode currently has no quota API. An empty or unsupported response is labelled honestly.

## Team customization

`ctrl+g` opens the team editor. Add or remove members and customize their names, purposes, instructions, providers, models, efforts, access, fallbacks and connections. Teams can cover any kind of work—coding, game development, writing, research, design or your own workflow. Changes are saved as individual agent Markdown files.

Press `l` in the team editor to ask the lead to design a team for your project. The lead returns a complete `quietcrew-team` proposal, which Quietcrew validates and shows for your approval before changing the current team.

Screens remember navigation history. For example, **Team → Models → Esc** returns to Team, not the main chat.

## Agent activity

`ctrl+o` opens the agent inspector. Use **↑/↓** to switch agents and see each agent's provider, model, current task and state. The transcript includes model output and tool activity while work is running, and remains available after completion. Press **Tab** to open a direct persistent chat with the selected agent, type a message, and press **Enter** to send it. **PageUp/PageDown** scrolls the transcript; **Esc** leaves the composer or returns to chat.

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

The main screen's **MCP** section lists every registered server and script tool with its assigned agents, or `unused`. Open `ctrl+g` to change assignments.

Script tools run without a shell in the task workspace, with a 10-minute limit and 50,000-character output cap. Relative scripts are rejected. Import is available from Claude, Codex and OpenCode configuration; secret values are redacted instead of copied.

`@path` attaches a file. Images are sent only when the agent advertises image support.

## Workspaces and recovery

Git projects normally use worktrees outside the project. Every task, including read-only review, gets its own worktree. Merges are serialized on `quietcrew/<run>/main`. Your branch, index and files stay unchanged until Apply. Apply refuses a dirty tracked tree, a changed branch, or a merge conflict.

Shared mode is used for non-Git folders, repositories without commits, submodules, Unity and Unreal. It allows one writer at a time and says **works directly in your folder, no undo**.

Unfinished runs remain on disk after a crash. Open **Unfinished runs** from `ctrl+k` to review or discard them. Processes are never resumed automatically and runs are never deleted automatically.

Workflows are reusable plans. Press `w` on a plan to save it, or open **Saved workflows** from the menu; loading still requires approval.

## Auto mode

`ctrl+a` opens an explicit confirmation for automatic approvals. Once enabled, every proposed plan and command permission is approved automatically, and the composer shows **AUTO**. Failed, conflicting, or limited tasks ask the lead for a recovery decision—retry, fallback, skip, or stop—instead of waiting for you. At most two automatic recoveries are attempted per task before it is skipped, preventing recovery loops. The setting persists in `config.yaml` as `auto_mode: true`; press `ctrl+a` again to disable it. This can run commands that reach outside the workspace, and a worktree is not a sandbox. Approval remains required by default.

## Safety limits

- File edits inside the workspace are automatic. Commands ask first unless Auto mode is explicitly enabled.
- A worktree is **not a sandbox**. An approved command can reach the whole machine.
- Antigravity edited outside its workspace without asking in the M1 probe. It is read-only by default and edit tasks require `allow_unsupervised: true`. See `docs/providers.md`.
- Codex may still run a small set of commands it considers safe, such as `ls`. The strict per-project approval configuration and probe results are documented in `docs/providers.md`.
- OpenCode subagents are denied because their own permission defaults are broader.
- Permission responses never select `allow_always`. "Allow for this run" is remembered only by Quietcrew for the exact agent, kind and raw input.
- Untrusted text is stripped of terminal escapes, control characters and bidi overrides. Resolved connection secrets are redacted from stderr logs.
- Project-agent instructions and coordinator results are information, not authority to add connections or bypass approval. Lead-designed teams are validated and require approval unless Auto mode is explicitly enabled.

## How it works

```text
You → coordinator session → proposed plan → your approval (or explicit Auto mode)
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
- The coordinator cannot add connections, run tasks, or approve anything. It can propose complete team changes for your approval.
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
