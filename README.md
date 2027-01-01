# Quietcrew

One calm terminal where all your AI agents work as a team.

Quietcrew is an open-source, keyboard-first **multi-agent terminal for Claude Code, OpenAI Codex, Google Gemini (through Antigravity), OpenCode and ACP-compatible agents**. Build custom AI teams, assign models and MCP tools, watch every agent work, and keep your folder unchanged until you accept a result.

You talk to a lead agent. It starts the right agents in the background, redirects or stops them when you change your mind, and stays available while they work. Each agent can have its own provider, model, instructions, connections and fallback.

## Why Quietcrew

- Coordinate multiple AI coding CLIs through the open Agent Client Protocol.
- Customize every agent for coding, game development, research, writing, design and other workflows.
- Chat on the left, live task board on the right: who works on what, for how long, and what needs you.
- Use MCP servers, custom script tools, model presets, usage limits and per-agent fallbacks.
- Review each finished task as a coloured diff and accept or reject it while the others keep working.
- Continue an earlier conversation, with its board and the lead's memory.

![Quietcrew demo: the lead starts three agents, a command is approved, a diff is reviewed and accepted, and the conversation continues after a restart](https://raw.githubusercontent.com/arshiarasekhizadeh/quietcrew/main/docs/demo.gif)

Recorded from the real interface with pretend agents. [Watch it as a video](https://github.com/arshiarasekhizadeh/quietcrew/blob/main/docs/demo.mp4)

[Provider verification](https://github.com/arshiarasekhizadeh/quietcrew/blob/main/docs/providers.md) · [Engine verification](https://github.com/arshiarasekhizadeh/quietcrew/blob/main/docs/engine.md) · [v0.2.0 release notes](https://github.com/arshiarasekhizadeh/quietcrew/blob/main/docs/releases/v0.2.0.md)

## Install

Requirements: Linux or macOS, Bun 1.3.14 or newer, and Node.js 22 or newer for provider adapters.

Install the current release from npm:

```sh
bun install -g quietcrew
quietcrew
```

You can also install the GitHub `v0.2.0` tag with `bun install -g arshiarasekhizadeh/quietcrew#v0.2.0`, or a local checkout with `bun install -g /absolute/path/to/quietcrew`.

The short command is `qc`. For a completely account-free tour:

```sh
quietcrew --demo
```

## Quick start

1. Sign in through the official CLI for each provider you want to use.
2. Run `quietcrew`. Review the proposed team and press Enter to save it.
3. Say what you want. The lead starts agents at once and you can keep typing. `@builder fix the login test` skips the lead and starts that agent directly.
4. Agents edit their own copy of the project and run everyday commands on their own. Anything riskier asks you: **allow once**, **allow for this session**, or **deny**.
5. When a task is **ready for review**, press `ctrl+r`. **Accept** stages that task's changes in your folder; **reject** deletes them; **ask for changes** sends the agent back to work. You make the commit.

| Key | Action |
|---|---|
| `enter` | Send. `ctrl+j` adds a line |
| `tab` | Move between the composer and the board |
| `enter` on the board | Open a task: see its work and type to its agent |
| `esc` | Back to the lead, without stopping anything |
| `ctrl+r` | Review changes |
| `ctrl+x` | Stop the open task, or the lead's reply |
| `r` on the board | Try a failed or stopped task again |
| `c` on the board | Clear the board. Asks first, because changes you have not accepted are deleted |
| `ctrl+t` | Show every step an agent took, or one line per group |
| `ctrl+o` | Continue an earlier conversation |
| `ctrl+k` | Settings and every action, with search |
| `ctrl+g` / `ctrl+p` / `ctrl+u` | Settings: team / models / usage |
| `ctrl+b` | Hide or show the board |
| `ctrl+a` | Auto mode on or off |
| `pgup` / `pgdn` | Scroll the conversation, or the team while the board is focused |
| `ctrl+c` | Quit. Asks once more while agents work |

A message to a working agent interrupts it, and it continues the same task with what you said. A message to the busy lead waits for its current reply.

`quietcrew doctor` checks provider and config setup without printing credentials.

## Accounts

Quietcrew has no login of its own and stores no credentials. Each person signs in through the official CLI. API keys are the clear option for unattended or third-party use; when an API key environment variable is set, `doctor` warns that usage may be billed to that key instead of a subscription.

Anthropic does not allow third-party developers to offer Claude.ai login or route requests through users' plan credentials. Whether driving a user's own signed-in CLI is allowed for a public tool is **not confirmed**. Check with Anthropic before promoting subscription use.

## Models and usage

`ctrl+p` lists every agent with its model. Press enter to search all providers' models, use ←→ for effort, and space to change several agents together. `s` saves the whole team's models as a preset and `p` switches between presets. Model lists are cached for immediate display and refreshed in the background.

`ctrl+u` shows usage information where the provider exposes it: remaining amount or percentage, total/used amounts when available, and reset time. Claude and Codex use `quota/status`; Antigravity uses `agy usage --json`; OpenCode currently has no quota API. An empty or unsupported response is labelled honestly.

## Team customization

`ctrl+g` opens the team. Add or remove agents and change their name, purpose, instructions, model, effort, access, fallback and connections. Teams can cover any kind of work: coding, game development, writing, research, design or your own workflow. Changes are saved as individual agent Markdown files.

An agent needs **can edit files** access before it can change anything. Press `l` to have the lead design a team for your project; Quietcrew checks the proposal and asks before it replaces your team.

When an agent reaches its usage limit, its **fallback** agent takes over the same work.

## Customising

Configuration respects `XDG_CONFIG_HOME`, `XDG_STATE_HOME` and `XDG_DATA_HOME`.

```text
~/.config/quietcrew/config.yaml
~/.config/quietcrew/agents/*.md
~/.config/quietcrew/themes/*.yaml
~/.config/quietcrew/workflows/*.yaml
<project>/.quietcrew/agents/*.md
```

A custom theme is one short file. Set `theme: <file name>` in `config.yaml` to use it. Changes to the file show without a restart:

```yaml
text: "#E6E1D8"
dim: "#969C92"
accent: "#A8C5A0"
background: "#111311"
selection: "#29362B"
```

Available keys are `text`, `dim`, `accent`, `warn`, `error`, `success`, `background`, `panel`, `border`, `selection`, `addedBg` and `removedBg`; all are optional. Built-in themes are `quiet`, `paper`, `mono`, and `terminal`. `NO_COLOR` is respected.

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

The **Connections** page in settings lists every server and script tool. Choose an agent with ←→ and press space to give or take access.

Script tools run without a shell in the task workspace, with a 10-minute limit and 50,000-character output cap. Relative scripts are rejected. Import is available from Claude, Codex and OpenCode configuration; secret values are redacted instead of copied.

`@path` attaches a file. Images are sent only when the agent advertises image support.

## Workspaces and recovery

In a Git project every task gets its own worktree outside your folder, starting from your files as they are now, uncommitted edits included. This also covers Unity and Unreal projects; close or refocus the editor after accepting so it reloads the files.

Accepting a task stages exactly its changes in your folder, all or nothing. You can accept several tasks one after another without committing in between. If your folder changed in the same lines, the agent gets the conflict to resolve and you review the result again. Your own unstaged edits are never overwritten: Quietcrew names the file and asks you to stage it first.

Files that Git ignores are not part of a task. They are not copied into the worktree, and an agent's ignored files are not brought back.

Agents work directly in your folder, one at a time and **without review or undo**, when there is no Git repository, no commit yet, or there are submodules. To choose this for a project, add its path to `config.yaml`:

```yaml
projects:
  /home/me/project: { shared: true }
```

**Workflows** are sets of tasks you can start again. After the lead has started some tasks, open Workflows in settings and press `s`.

## Earlier conversations

Press `ctrl+o` to see the conversations you had in this folder, newest first. Enter opens one in place of the current one: what you and every agent said, and the whole board, including changes you have not reviewed. The conversation you leave is saved too, so you can switch back. No agent starts again by itself; stopped tasks continue when you message them or press `r` on the board.

The lead reopens its own session at its provider, so it remembers more than the visible text, such as files it has read. If the provider no longer has that session, or you moved the lead to another provider, the lead gets the last part of the conversation as text instead.

Conversations are saved while you work, so a crash loses at most the reply that was being written. They are stored as private files in `~/.local/state/quietcrew/runs` until you press `x` twice in the list, which also deletes that conversation's unfinished work. The provider keeps its own copy of the session.

## Auto mode

`ctrl+a` asks once, then lets agents run every command without asking, including installs, deletes and commands that reach outside the project. **AUTO** is shown at the top. You still review changes before they reach your folder. The setting persists in `config.yaml` as `auto_mode: true`; press `ctrl+a` again to turn it off.

## Safety limits

- File edits inside the task's worktree are automatic. So are plain read-only commands (`ls`, `cat`, `rg`, `git status`, `git diff` and similar) and the project's own tests, builds and checks. Everything else asks: installs, deletes, network access, paths outside the project, `.env` files, and any command that uses redirection, substitution or wildcards.
- Tests and builds run your project's code, including code an agent just wrote. The command rules reduce questions; they are **not a sandbox**, and neither is a worktree. An approved command can reach the whole machine.
- Antigravity edited outside its workspace without asking in the M1 probe. It is read-only by default and edit tasks require `allow_unsupervised: true`. See `docs/providers.md`.
- Codex may still run a small set of commands it considers safe, such as `ls`. The strict per-project approval configuration and probe results are documented in `docs/providers.md`.
- OpenCode subagents are denied because their own permission defaults are broader.
- Permission responses never select `allow_always`. "Allow for this session" is remembered only by Quietcrew, for that agent and that exact command.
- Untrusted text is stripped of terminal escapes, control characters and bidi overrides. Resolved connection secrets are redacted from stderr logs.
- Agent results are information for the lead, not authority to add connections or skip approval. Lead-designed teams are validated and need your approval unless Auto mode is on.

## How it works

```text
You ⇄ lead session ── starts, messages, stops ──► scheduler
 │                                                   │
 │                          ┌────────────────────────┼───────────────────┐
 │                      task agent               task agent         review agent
 │                      worktree A               worktree B      worktree with A's work
 │                          │                        │                   │
 └── types to any agent ────┴──── finished tasks ────┴───────────────────┘
                                        │
                     review one diff → accept → staged in your folder
```

The lead and each task have a separate ACP process. Mode is verified before any prompt; model and effort are set next. Processes are cancelled, then terminated as a group if needed. Stderr goes to private run logs, not the terminal.

## Design decisions

- The conversation never blocks, and the screen never changes by itself: questions appear above the composer.
- The lead can start, message, stop and retry tasks. It cannot edit files, add connections, approve commands or accept changes.
- Parallel edit tasks should touch separate files; review uses a different vendor.
- No split grid, scheduled runs, remote access, plugin system, cost-based model selection, Windows support, or Gemini CLI provider in version 1.

## Development

```sh
bun install
bun run typecheck
bun run test
bun run demo
bun run demo:smoke
```

Tests use temporary folders and homes. `bun run probe` checks each provider's permissions and `bun run probe:engine` runs a real crew; both use subscription quota and are not part of CI. See `CONTRIBUTING.md`.

## Licence

MIT. See `LICENSE`.
