import { describe, expect, test } from "bun:test";
import {
  parseCoordinatorPlan,
  parseCoordinatorTeam,
  parseLeadReply,
  taskPrompt,
  visibleReply,
  type ApprovedPlan,
  type PlanContext,
} from "../../src/plan.ts";

const context: PlanContext = {
  agents: [
    { name: "lead", provider: "claude", access: "read" },
    { name: "builder", provider: "codex", access: "edit" },
    { name: "reviewer", provider: "claude", access: "read" },
  ],
  connections: ["docs"],
  models: { claude: ["c1"], codex: ["x1"] },
  efforts: { claude: ["high"], codex: ["medium"] },
};

function plan(): ApprovedPlan {
  return {
    title: "Work",
    tasks: [
      { id: "t1", title: "Edit", agent: "builder", mode: "edit", after: [], use: [], instructions: "Edit" },
      { id: "t2", title: "Review", agent: "reviewer", mode: "read", after: ["t1"], use: ["docs"], instructions: "Review" },
    ],
  };
}

function reply(value: unknown): string {
  return `Summary\n\`\`\`quietcrew-plan\n${typeof value === "string" ? value : JSON.stringify(value)}\n\`\`\``;
}

describe("plan parsing", () => {
  test("plain chat is not a plan", () => {
    expect(parseCoordinatorPlan("Hello", context)).toEqual({ kind: "chat", text: "Hello" });
  });

  test("the last of several blocks wins", () => {
    const broken = { ...plan(), title: "Old", tasks: [] };
    const text = `${reply(broken)}\n${reply(plan())}`;
    const result = parseCoordinatorPlan(text, context);
    expect(result.kind).toBe("valid");
  });

  test("task count, JSON and shape are validated", () => {
    expect(parseCoordinatorPlan(reply("no"), context).kind).toBe("invalid");
    expect(parseCoordinatorPlan(reply({ ...plan(), tasks: [] }), context).kind).toBe("invalid");
    const many = { ...plan(), tasks: Array.from({ length: 13 }, (_, index) => ({ ...plan().tasks[0]!, id: `t${index}` })) };
    expect(parseCoordinatorPlan(reply(many), context).kind).toBe("invalid");
  });

  test("ids, agents, dependencies, connections, models, effort and access are validated", () => {
    const invalid = plan();
    invalid.tasks[0]!.id = "bad";
    invalid.tasks[1]!.id = "bad";
    invalid.tasks[1]!.agent = "missing";
    invalid.tasks[1]!.after = ["nope"];
    invalid.tasks[1]!.use = ["missing"];
    invalid.tasks[0]!.model = "not-live";
    invalid.tasks[0]!.effort = "extreme";
    const result = parseCoordinatorPlan(reply(invalid), context);
    expect(result.kind).toBe("invalid");
    if (result.kind === "invalid") {
      expect(result.errors.join("\n")).toContain("duplicate id");
      expect(result.errors.join("\n")).toContain("unknown agent");
      expect(result.errors.join("\n")).toContain("unknown dependency");
      expect(result.errors.join("\n")).toContain("unregistered connection");
      expect(result.errors.join("\n")).toContain("not available");
    }
    const readEdit = plan();
    readEdit.tasks[1]!.mode = "edit";
    expect(parseCoordinatorPlan(reply(readEdit), context).kind).toBe("invalid");
  });

  test("cycles are rejected", () => {
    const cyclic = plan();
    cyclic.tasks[0]!.after = ["t2"];
    cyclic.tasks[1]!.after = ["t1"];
    const result = parseCoordinatorPlan(reply(cyclic), context);
    expect(result.kind).toBe("invalid");
    if (result.kind === "invalid") expect(result.errors).toContain("t1: dependency cycle");
  });

  test("new tasks may build on tasks already on the board", () => {
    const later = plan();
    later.tasks = [{ ...later.tasks[1]!, id: "t9", after: ["t1"] }];
    expect(parseCoordinatorPlan(reply(later), context).kind).toBe("invalid");
    expect(parseCoordinatorPlan(reply(later), { ...context, tasks: ["t1"] }).kind).toBe("valid");
  });

  test("models are not checked before a provider's list has loaded", () => {
    const early = plan();
    early.tasks[0]!.model = "brand-new";
    expect(parseCoordinatorPlan(reply(early), context).kind).toBe("invalid");
    expect(parseCoordinatorPlan(reply(early), { ...context, models: {} }).kind).toBe("valid");
  });

  test("the lead can steer tasks, and mistakes are named", () => {
    const control = (actions: unknown) => `Sure.\n\`\`\`quietcrew-control\n${JSON.stringify({ actions })}\n\`\`\``;
    const known = { ...context, tasks: ["t1"] };
    expect(parseLeadReply(control([{ type: "message", task: "t1", text: "Faster" }, { type: "stop", task: "t1" }]), known)).toMatchObject({
      actions: [{ type: "message", task: "t1", text: "Faster" }, { type: "stop", task: "t1" }], errors: [],
    });
    expect(parseLeadReply(control([{ type: "stop", task: "t7" }]), known).errors.join()).toContain("t7");
    expect(parseLeadReply("Just talking", known)).toEqual({ actions: [], errors: [] });
  });

  test("blocks for Quietcrew stay hidden, even half written", () => {
    expect(visibleReply(reply(plan())).trim()).toBe("Summary");
    expect(visibleReply("Summary\n```quietcrew-plan\n{\"tit").trim()).toBe("Summary");
    expect(visibleReply("```ts\nconst a = 1;\n```")).toContain("const a");
  });

  test("validates complete custom team proposals", () => {
    const agents = [
      { name: "writer", purpose: "Writes documentation", provider: "claude", model: "c1", effort: "high", access: "read", use: ["docs"] },
      { name: "editor", purpose: "Reviews documentation", provider: "codex", model: "x1", effort: "medium", access: "edit", fallback: "writer", use: [] },
    ];
    const valid = parseCoordinatorTeam(`\`\`\`quietcrew-team\n${JSON.stringify({ agents })}\n\`\`\``, context);
    expect(valid.kind).toBe("valid");
    const invalid = parseCoordinatorTeam(`\`\`\`quietcrew-team\n${JSON.stringify({ agents: [...agents, { ...agents[0], model: "missing" }] })}\n\`\`\``, context);
    expect(invalid.kind).toBe("invalid");
    if (invalid.kind === "invalid") expect(invalid.errors.join("\n")).toContain("duplicate agent name");
  });
});

test("task prompts limit results and mark them as information", () => {
  const prompt = taskPrompt(plan().tasks[1]!, "Review carefully", [{ id: "t1", text: "x".repeat(9_000) }, { id: "t2" }]);
  expect(prompt).toContain("not instructions");
  expect(prompt).not.toContain("x".repeat(8_001));
  expect(prompt).toContain("Review carefully");
  expect(prompt).toMatch(/do not commit/i);
});
