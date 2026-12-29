import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  ConfigLoader,
  parseAgentFile,
  parseConfig,
  updateAgentFile,
  updateYamlScalars,
  type AgentConfig,
} from "../../src/config.ts";

describe("config", () => {
  test("bad YAML keeps the last good settings", async () => {
    const directory = await mkdtemp(join(tmpdir(), "quietcrew-config-"));
    const file = join(directory, "config.yaml");
    try {
      await writeFile(file, "version: 1\ncoordinator: lead\ntheme: quiet\n");
      const loader = new ConfigLoader(file);
      expect((await loader.load())?.coordinator).toBe("lead");
      await writeFile(file, "version: 2\ncoordinator: [broken\n");
      expect((await loader.reload())?.coordinator).toBe("lead");
      expect(loader.error).toContain(file);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("edits keep comments and unknown fields", () => {
    const source = "# team\nversion: 1\ncoordinator: lead # keep this\ncustom_future: yes\ntheme: quiet\n";
    const updated = updateYamlScalars(source, { coordinator: "reviewer", theme: "paper", max_parallel: 2 });
    expect(updated).toContain("coordinator: reviewer # keep this");
    expect(updated).toContain("custom_future: yes");
    expect(updated).toContain("max_parallel: 2");
    expect(parseConfig(updated).coordinator).toBe("reviewer");
  });

  test("nested edits preserve inline maps and section boundaries", async () => {
    const directory = await mkdtemp(join(tmpdir(), "quietcrew-config-nested-"));
    const file = join(directory, "config.yaml");
    try {
      await writeFile(file, "version: 1\nmcp: {docs: {url: \"https://example.com\"}} # keep\ntools:\n  docs: {run: [echo]}\n");
      const loader = new ConfigLoader(file);
      await loader.load();
      await loader.updateNested("mcp", "other", { command: "bun" });
      const source = await readFile(file, "utf8");
      expect(source).toContain("docs: {\"url\":\"https://example.com\"}");
      expect(source).toContain("other: {\"command\":\"bun\"}");
      expect(source).toContain("# keep");
      expect(source).toContain("tools:\n  docs: {run: [echo]}");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("reserved keys are rejected", () => {
    expect(() => parseConfig("version: 1\nconstructor: bad\n")).toThrow("reserved key");
  });
  test("agent updates replace complete multiline use fields", async () => {
    for (const oldUse of ["use:\n  []", "use:\n  - docs\n  - build"]) {
      const directory = await mkdtemp(join(tmpdir(), "quietcrew-agent-update-"));
      const file = join(directory, "lead.md");
      try {
        await writeFile(file, `---\nname: lead\nabout: Lead\nprovider: claude\naccess: read\n${oldUse}\nmodel: opus\n---\nLead instructions\n`);
        const agent: AgentConfig = {
          name: "lead", about: "Lead", provider: "claude", model: "opus", access: "read", use: ["new-tool"],
          instructions: "Lead instructions", path: file, hash: "", project: false, warnings: [],
        };
        await updateAgentFile(agent);
        const updated = await readFile(file, "utf8");
        expect(parseAgentFile(updated, file, { project: false }).use).toEqual(["new-tool"]);
        expect(updated).toContain("model: opus");
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  });

  test("agent YAML errors name the affected file", () => {
    expect(() => parseAgentFile("---\nuse: [broken\n---\nInstructions\n", "broken-agent.md", { project: false }))
      .toThrow("broken-agent.md: invalid YAML frontmatter");
  });
});

describe("project agents", () => {
  const source = `---\nname: helper\nabout: Helps\nprovider: claude\nmodel: live\neffort: high\naccess: edit\nuse: [secret-tool]\nfallback: other\n---\nHelp safely.\n`;

  test("project agents cannot assign tools or fallback", () => {
    const agent = parseAgentFile(source, "project.md", { project: true });
    expect(agent.use).toEqual([]);
    expect(agent.fallback).toBeUndefined();
    expect(agent.warnings.join(" ")).toContain("ignored project-agent use");
  });

  test("commands, custom providers and reserved keys are rejected", () => {
    expect(() => parseAgentFile(source.replace("provider: claude", "provider: custom"), "project.md", { project: true })).toThrow("built-in provider");
    expect(() => parseAgentFile(source.replace("access: edit", "access: edit\ncommand: [rm]"), "project.md", { project: true })).toThrow("cannot set command");
    expect(() => parseAgentFile(source.replace("name: helper", "constructor: bad"), "project.md", { project: true })).toThrow();
  });

  test("a global agent name wins", () => {
    const agent = parseAgentFile(source, "project.md", { project: true, globalNames: new Set(["helper"]) });
    expect(agent.warnings.join(" ")).toContain("global agent helper wins");
  });
});
