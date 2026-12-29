import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { agentForTask, assertRunnablePlan, LiveBackend, availableProviders, roleFromAgent, toolServerModulePath } from "../../src/live.ts";
import type { PlanContext } from "../../src/plan.ts";
import type { AgentConfig } from "../../src/config.ts";

const context: PlanContext = {
  agents: [{ name: "reviewer", provider: "claude", access: "read" }],
  connections: [],
  models: { claude: ["live"] },
  efforts: { claude: ["high"] },
};

describe("live run validation", () => {
  test("keeps unassigned installed providers available in the model picker", () => {
    expect(availableProviders(
      [{ provider: "opencode" }],
      { providers: {} },
      ["codex", "antigravity"],
    )).toEqual(["codex", "antigravity", "opencode"]);
  });

  test("rejects access violations and cycles before starting", () => {
    expect(() => assertRunnablePlan({
      title: "Unsafe",
      tasks: [{ id: "t1", title: "Edit", agent: "reviewer", mode: "edit", after: [], use: [], instructions: "Edit" }],
    }, context)).toThrow("read-only");
    expect(() => assertRunnablePlan({
      title: "Cycle",
      tasks: [
        { id: "t1", title: "One", agent: "reviewer", mode: "read", after: ["t2"], use: [], instructions: "One" },
        { id: "t2", title: "Two", agent: "reviewer", mode: "read", after: ["t1"], use: [], instructions: "Two" },
      ],
    }, context)).toThrow("cycle");
  });

  test("uses approved task model and effort overrides", () => {
    expect(agentForTask(
      { model: "agent-model", effort: "low" },
      { id: "t1", title: "Task", agent: "a", mode: "read", after: [], use: [], instructions: "Task", model: "task-model", effort: "high" },
    )).toEqual({ model: "task-model", effort: "high" });
  });

  test("script server resolves from Quietcrew, not the opened project", () => {
    expect(toolServerModulePath).toEndWith("src/tool-server.ts");
    expect(toolServerModulePath).not.toBe(join(tmpdir(), "untrusted-project", "src/tool-server.ts"));
    expect(existsSync(toolServerModulePath)).toBe(true);
  });

  test("providers without effort options do not get a synthetic default", async () => {
    const backend = Object.create(LiveBackend.prototype) as any;
    backend.catalogs = { claude: { models: ["live"] } };
    const models = backend.models();
    expect(models.claude[0].efforts).toEqual([]);
  });

  test("auto mode approves requests only while explicitly enabled", async () => {
    const backend = Object.create(LiveBackend.prototype) as any;
    backend.mcp = {};
    backend.allowedActions = new Map();
    const agent: AgentConfig = {
      name: "builder", about: "Build", provider: "codex", access: "edit", use: [], instructions: "Build",
      path: "builder.md", hash: "", project: false, warnings: [],
    };
    const request = {
      sessionId: "s",
      toolCall: { toolCallId: "command", kind: "execute", rawInput: { command: ["rm", "x"] } },
      options: [],
    };
    backend.config = { auto_mode: true };
    expect(await backend.permission(agent, "edit", "/tmp/project", "t1", request, undefined)).toBe("allow");
    backend.config.auto_mode = false;
    expect(await backend.permission(agent, "edit", "/tmp/project", "t1", request, undefined)).toBe("deny");
  });

  test("missing model and effort remain unset rather than becoming config values", () => {
    const agent: AgentConfig = {
      name: "lead",
      about: "Lead",
      provider: "claude",
      access: "read",
      use: [],
      instructions: "Lead",
      path: "lead.md",
      hash: "",
      project: false,
      warnings: [],
    };
    const role = roleFromAgent(agent);
    expect(role.model).toBeUndefined();
    expect(role.effort).toBeUndefined();
  });
});
