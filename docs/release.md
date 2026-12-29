# Release verification

## Verified live

- Claude, Codex, Antigravity and OpenCode: M1 connection, mode/model/effort, streaming, cancellation, deny/allow command permissions, outside-workspace edit, MCP invocation and process cleanup. Antigravity failed the outside-edit gate and is restricted accordingly; see `docs/providers.md`.
- Claude and OpenCode parallel edits in separate worktrees, followed by Codex read-only review. Original branch/index/files stayed unchanged until Apply; exactly the expected files were staged. See `docs/engine.md`.
- Claude/Codex `quota/status` and Antigravity `agy usage --json`, including reset fields. Claude 5-hour and weekly limits were verified through a live ACP session; OpenCode has no quota API.

## Verified with the fake agent and temporary homes

- Type checking and all unit, Git and UI tests.
- Every built-in theme at 80 and 140 columns, resize, `NO_COLOR`, escape/bidi removal, keyboard focus timing, model selection in three key presses plus search text, and live agent inspection with task state and transcript updates.
- Plan and custom-team validation, manual/automatic permission rules, queued prompts, persistent direct agent chats, lead-driven automatic recovery with a retry cap, scheduling, conflict handling, Apply/discard, crash history, first run, doctor, MCP script tools, imports, and secret redaction across stderr chunks.
- First-run confirmation with zero, one and all provider catalogs, and interactive zero-provider setup.
- Demo startup without accounts and recording generation.

## Packaging

- `npm pack --dry-run`: 38 intended files only.
- Packed tarball installed in a clean project with `bun add`.
- Both `quietcrew` and `qc` binaries installed.
- Packed `--demo` launched and exited cleanly with a fresh home and no provider accounts.
- Distribution is through npm (`quietcrew` 0.1.3) and the matching GitHub `v0.1.3` tag and release.
- Tracked files contain no home paths or tokens. Git refs use a GitHub noreply identity.

## Independent review

A fresh read-only Claude CLI reviewer audited the core engine and UI without implementation context. Its findings drove fixes for tool-server path trust, run revalidation, cancellation/merge ordering, secret redaction, config preservation, recovery lifecycle, per-task model/effort selection, concurrent runs, shared non-Git folders, conflict resolution, and Bun startup isolation. Follow-up verification reviews were also read-only. Regression coverage now includes 86 unit tests, 18 Git tests and 31 UI tests, all passing, plus the live engine gate.

## Not tested

- Windows (explicitly out of scope).
- Every provider/model combination and every vendor CLI setting.
- Interactive macOS terminal behavior; CI is configured for Linux and macOS but this local run used Linux.
- Real third-party MCP services and real build scripts (the same test MCP server was verified in all four providers).
- Legal permission to drive subscription-backed CLIs for a public tool; the README plainly marks this unconfirmed and recommends checking with Anthropic.

Quietcrew is distributed through npm and GitHub releases. The current package and tag are `quietcrew` 0.1.3 and `v0.1.3`.
