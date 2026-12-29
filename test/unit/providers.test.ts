import { describe, expect, test } from "bun:test";
import { splitModelId } from "../../src/acp.ts";
import {
  assertProviderAccess,
  codexConfig,
  normalizeUsage,
  versionAtLeast,
} from "../../src/providers.ts";

test("Antigravity names that carry an effort become a model and an effort", () => {
  const models = ["gemini-4-neon", "claude-opus-5-5", "odd-high"];
  expect(splitModelId("gemini-4-neon-xhigh", models)).toEqual({ model: "gemini-4-neon", effort: "xhigh" });
  expect(splitModelId("claude-opus-5-5", models)).toEqual({ model: "claude-opus-5-5" });
  expect(splitModelId("odd-high", models)).toEqual({ model: "odd-high" });
  expect(splitModelId("gone-high", models)).toEqual({ model: "gone-high" });
});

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

describe("usage limits", () => {
  test("normalizes Codex meters", () => {
    const usage = normalizeUsage("codex", {
      pools: [{ poolId: "plan", meters: [{ meterId: "monthly", label: "30d limit", usedPercent: 2, resetsAt: "2027-01-26T14:18:55.000Z" }] }],
    });
    expect(usage[0]?.percentRemaining).toBe(98);
    expect(usage[0]?.label).toBe("30d limit");
    expect(usage[0]?.resetsAt).toContain("2027-01-26");
  });

  test("normalizes Antigravity buckets and empty Claude pools", () => {
    const usage = normalizeUsage("antigravity", {
      command: { data: { groups: [{ name: "Gemini", buckets: [{ window: "5h", remaining_fraction: 0.5, reset_time: "2026-12-27T19:14:29Z" }] }] } },
    });
    expect(usage[0]?.percentRemaining).toBe(50);
    expect(usage[0]?.label).toBe("Gemini 5h");
    expect(normalizeUsage("claude", { pools: [] })[0]?.error).toBe("no active limits reported");
  });

  test("read-only Codex uses the read-only sandbox", () => {
    expect(codexConfig("/tmp/project", "read").sandbox_mode).toBe("read-only");
  });
});

describe("versionAtLeast", () => {
  test("compares numeric CLI versions", () => {
    expect(versionAtLeast("codex-cli 0.180.0", "0.166.0")).toBe(true);
    expect(versionAtLeast("codex-cli 0.160.1", "0.166.0")).toBe(false);
    expect(versionAtLeast("2.1.358 (Claude Code)", "2.1.327")).toBe(true);
  });
});
