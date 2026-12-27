import { describe, expect, test } from "bun:test";
import {
  assertProviderAccess,
  codexConfig,
  versionAtLeast,
} from "../../src/providers.ts";

describe("provider safety", () => {
  test("Antigravity is limited to read tasks unless explicitly allowed", () => {
    expect(() => assertProviderAccess("antigravity", "read")).not.toThrow();
    expect(() => assertProviderAccess("antigravity", "edit")).toThrow(
      "allow_unsupervised",
    );
    expect(() =>
      assertProviderAccess("antigravity", "edit", true),
    ).not.toThrow();
  });

  test("custom providers are unsupervised by default", () => {
    expect(() => assertProviderAccess("custom-acp", "edit")).toThrow(
      "allow_unsupervised",
    );
    expect(() => assertProviderAccess("custom-acp", "edit", true)).not.toThrow();
  });

  test("Codex uses the current per-project strict approval migration", () => {
    const config = codexConfig("/tmp/project");
    expect(config.approvals_reviewer).toBe("user");
    expect(config.sandbox_mode).toBe("workspace-write");
    expect(config.projects["/tmp/project"]?.trust_level).toBe("untrusted");
    expect("approval_policy" in config).toBe(false);
  });
});

describe("versionAtLeast", () => {
  test("compares numeric CLI versions", () => {
    expect(versionAtLeast("codex-cli 0.180.0", "0.166.0")).toBe(true);
    expect(versionAtLeast("codex-cli 0.160.1", "0.166.0")).toBe(false);
    expect(versionAtLeast("2.1.358 (Claude Code)", "2.1.327")).toBe(true);
  });
});
