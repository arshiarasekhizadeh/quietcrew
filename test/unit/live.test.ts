import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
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

  test("a claimed run rejects concurrent work synchronously", async () => {
    const backend = Object.create(LiveBackend.prototype) as LiveBackend;
    (backend as any).runController = new AbortController();
    await expect(backend.run({ title: "Second", tasks: [] }, () => undefined)).rejects.toThrow("already active");
  });

  test("non-git shared folders return an empty diff instead of failing", async () => {
    const backend = Object.create(LiveBackend.prototype) as any;
    backend.sharedNoGit = true;
    backend.sharedRun = true;
    expect(await backend.diff()).toBe("");
    expect(await backend.diffStat("/tmp/non-git")).toBe("");
  });

  test("providers without effort options do not get a synthetic default", async () => {
    const backend = Object.create(LiveBackend.prototype) as any;
    backend.catalogs = { claude: { models: ["live"] } };
    const models = await backend.models();
    expect(models.claude[0].efforts).toEqual([]);
  });

  test("opening a stored non-git shared run restores its diff mode", async () => {
    const backend = Object.create(LiveBackend.prototype) as any;
    const directory = await mkdtemp(join(tmpdir(), "quietcrew-no-git-run-"));
    try {
      await backend.openRun({
        id: "shared", cwd: directory, mode: "shared", originalBranch: "", originalCommit: "",
        mainBranch: "", mainPath: directory, tasks: [], status: "unfinished", createdAt: new Date().toISOString(),
      });
      expect(backend.sharedNoGit).toBe(true);
      expect(await backend.diff()).toBe("");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("auto mode approves requests only while explicitly enabled", async () => {
    const backend = Object.create(LiveBackend.prototype) as any;
    backend.mcp = {};
    backend.allowedRunActions = new Map();
    const agent: AgentConfig = {
      name: "builder", about: "Build", provider: "codex", access: "edit", use: [], instructions: "Build",
      path: "builder.md", hash: "", project: false, warnings: [],
    };
    const request = {
      sessionId: "s",
      toolCall: { toolCallId: "command", kind: "execute", rawInput: { command: ["ls"] } },
      options: [],
    };
    backend.config = { auto_mode: true };
    expect(await backend.permission(agent, "edit", "/tmp/project", request, undefined)).toBe("allow");
    backend.config.auto_mode = false;
    expect(await backend.permission(agent, "edit", "/tmp/project", request, undefined)).toBe("deny");
  });

  test("direct agent chats reuse one session and prefix instructions once", async () => {
    const backend = Object.create(LiveBackend.prototype) as any;
    backend.config = { coordinator: "lead" };
    backend.directSessions = new Map();
    backend.directFirstPrompts = new Map();
    backend.activeSessions = new Set();
    backend.sessionStreams = new Map();
    const session = {};
    let starts = 0;
    const prompts: string[] = [];
    backend.startAgentSession = async () => {
      starts += 1;
      return session;
    };
    backend.prompt = async (_session: unknown, prompt: string) => {
      prompts.push(prompt);
      return "ok";
    };
    backend.agents = [{
      name: "builder", about: "Build", provider: "codex", access: "edit", use: [], instructions: "Build carefully",
      path: "builder.md", hash: "", project: false, warnings: [],
    }];
    await backend.sendToAgent("builder", "First", () => undefined);
    await backend.sendToAgent("builder", "Second", () => undefined);
    expect(starts).toBe(1);
    expect(prompts[0]).toContain("Build carefully");
    expect(prompts[1]).toBe("Second");
  });

  test("automatic recovery follows the lead decision", async () => {
    const backend = Object.create(LiveBackend.prototype) as any;
    backend.config = { auto_mode: true };
    const skipped: string[] = [];
    backend.activeScheduler = {
      snapshot: () => [{ id: "t1", title: "QA", agent: "qa-release", state: "failed", error: "repeat", attempt: 1, after: [], use: [], mode: "read", instructions: "QA" }],
      fallbackFor: () => undefined,
      skip: (id: string) => skipped.push(id),
    };
    backend.ensureCoordinator = async () => ({});
    backend.prompt = async () => '{"action":"skip","reason":"repeat failure"}';
    let notice = "";
    backend.eventHandler = (text: string) => { notice = text; };
    await backend.recover("t1");
    expect(skipped).toEqual(["t1"]);
    expect(notice).toContain("repeat failure");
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
