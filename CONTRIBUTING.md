# Contributing

Thank you for improving Quietcrew.

## Setup

Use Bun 1.3.14 or newer and Node.js 22 or newer.

```sh
bun install
bun run typecheck
bun run test
```

Run `bun run demo` for the account-free UI. Tests must use temporary folders and a temporary home; never read or change a contributor's real configuration.

## Design rules

- Keep the UI quiet: thin rounded panels, one accent plus one colour per agent, and one settings popup instead of new screens.
- `src/ui` never spawns processes or runs Git. Engine files never import from `src/ui`.
- All colours come from `src/ui/theme.ts`; all key bindings come from `src/ui/keys.ts`.
- Never invent provider model IDs, option IDs or CLI flags. Read them from the installed provider.
- Read-only commands, tests and builds run without asking; everything else needs approval. Do not weaken permission, project-agent, secret-redaction, or branch-safety rules to make a test pass.
- Use exact dependency versions.
- Do not include personal paths, account names, email addresses, tokens, or live transcripts in commits.

## Tests

`bun run test` runs unit, Git and UI groups concurrently. Add coverage for each changed rule. UI tests use OpenTUI's `testRender` and mock keys at 80 and 140 columns where layout is affected.

`bun run probe` and `bun run probe:engine` use real provider subscriptions. Run them only when provider behavior changes, with tiny prompts. CI never runs live provider tests.

## Commits and pull requests

Keep commits focused and explain observed test results honestly, including skipped checks. Do not name an AI as author or co-author. Do not create repositories, push, publish packages, update global packages, or delete unrelated user files without the owner's approval.
