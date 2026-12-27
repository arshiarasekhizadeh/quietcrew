# Connections and setup verification

M4 verification uses temporary homes and directories. No real configuration is read or modified by the tests.

- First-run save-after-confirmation and doctor: **PASS** with zero, one and all providers using isolated provider catalogs.
- Zero-provider interactive first run in a pseudo-terminal: **PASS**; config saved, and doctor subsequently detected all four simulated CLI executables.
- The same `qc_probe` MCP server: **PASS** in Claude, Codex, Antigravity and OpenCode during the live M1 probes. See `docs/providers.md`.
- Script-tool MCP server: **PASS**; tool listing and invocation work, and shell metacharacters remain literal arguments.
- Import: **PASS**; environment, header, argument and URL secrets are not copied.
- Secret leakage: **PASS** with a fake secret split across two stderr chunks; neither the log nor rendered event contains the secret.
- Config safety: **PASS** for last-good reload, comments and unknown fields, reserved keys, and project-agent restrictions.
