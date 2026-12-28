import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { doctorReport, firstRunSetup, openCodeModelWarning } from "../../src/providers.ts";
import { configPaths, loadAgents } from "../../src/config.ts";

async function environment(): Promise<{ root: string; env: NodeJS.ProcessEnv }> {
  const root = await mkdtemp(join(tmpdir(), "quietcrew-home-"));
  return {
    root,
    env: {
      ...process.env,
      HOME: root,
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_STATE_HOME: join(root, "state"),
      XDG_DATA_HOME: join(root, "data"),
    },
  };
}

describe("first run and doctor", () => {
  for (const installed of [[], ["codex"], ["claude", "codex", "antigravity", "opencode"]] as const) {
    test(`works with ${installed.length} providers`, async () => {
      const { root, env } = await environment();
      try {
        const catalogs = Object.fromEntries(installed.map((name) => [name, { models: [`${name}/live-model`], effort: "high" }]));
        const result = await firstRunSetup({ env, installed: [...installed], catalogs, install: false, confirm: async () => true });
        expect(result.saved).toBe(true);
        expect(result.team).toHaveLength(installed.length ? 6 : 0);
        if (installed.length === 1) expect(result.team.every((agent) => agent.provider === "codex")).toBe(true);
        expect(await readFile(configPaths(env).config, "utf8")).toContain("version: 1");
        expect((await loadAgents(root, env)).agents).toHaveLength(result.team.length);
        const report = await doctorReport({ env, installed: [...installed] });
        expect(report.join("\n")).toContain("Config: valid");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }, 20_000);
  }

  test("does not save before confirmation", async () => {
    const { root, env } = await environment();
    try {
      const result = await firstRunSetup({ env, installed: [], catalogs: {}, confirm: async () => false });
      expect(result.saved).toBe(false);
      expect(await Bun.file(configPaths(env).config).exists()).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("doctor names API-key billing risk without printing keys", async () => {
    const { root, env } = await environment();
    try {
      env.OPENAI_API_KEY = "do-not-print-this";
      const report = (await doctorReport({ env, installed: [] })).join("\n");
      expect(report).toContain("OPENAI_API_KEY is set");
      expect(report).not.toContain("do-not-print-this");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

test("OpenCode external/free model warning excludes local Ollama", () => {
  expect(openCodeModelWarning("opencode/model-free")).toBe("This model sends your code to another company");
  expect(openCodeModelWarning("custom/model")).toBe("This model sends your code to another company");
  expect(openCodeModelWarning("ollama/gemma4:latest")).toBe("");
});
