import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../../src/ui/App.tsx";
import { builtInThemes } from "../../src/ui/theme.ts";
import { TestBackend, planReply } from "./helpers.tsx";

const originalError = console.error;
beforeAll(() => {
  console.error = (...args: unknown[]) => {
    // Native OpenTUI events intentionally do not use React's DOM-oriented act scheduler.
    if (typeof args[0] === "string" && args[0].includes("act(...)")) return;
    originalError(...args);
  };
});
afterAll(() => {
  console.error = originalError;
});

const openCleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (openCleanups.length) await openCleanups.pop()?.();
});

async function renderApp(backend = new TestBackend(), theme = "quiet", width = 100, height = 30, cwd?: string) {
  const setup = await testRender(<App backend={backend} initialTheme={theme} cwd={cwd} />, { width, height });
  // OpenTUI native key, resize and stream events are outside React's act scope.
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  openCleanups.push(() => setup.dispose());
  await setup.flush();
  return { setup, backend };
}

describe("responsive chat", () => {
  for (const theme of builtInThemes) {
    for (const width of [80, 140]) {
      test(`${theme} renders at ${width} columns`, async () => {
        const { setup } = await renderApp(new TestBackend(), theme, width);
        const frame = setup.captureCharFrame();
        expect(frame).toContain("What should we make together?");
        expect(frame).toContain("ctrl+k menu");
        expect(frame).not.toContain("┌");
        if (width === 80) expect(frame).toContain("6 agents");
        if (width === 140) {
          expect(frame).toContain("TEAM");
          expect(frame).toContain("reviewer");
          expect(frame).toMatch(/fake\/claude {2,}/);
        }
      });
    }
  }

  test("small terminals show a resize message and recover", async () => {
    const { setup } = await renderApp(new TestBackend(), "quiet", 80, 30);
    setup.resize(50, 10);
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("make the window larger");
    setup.resize(100, 30);
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("What should we make together?");
  });

  test("shows the working directory and registered MCP connections", async () => {
    const { setup } = await renderApp(new TestBackend(), "quiet", 100, 30, "/workspace/my-game");
    await setup.waitForFrame((frame) => frame.includes("docs (unused)"));
    const frame = setup.captureCharFrame();
    expect(frame).toContain("/workspace/my-game");
    expect(frame).toContain("MCP");
    expect(frame).toContain("docs (unused)");
  });
});

describe("composer", () => {
  test("ctrl+j inserts a newline and enter submits the full draft", async () => {
    const backend = new TestBackend();
    const { setup } = await renderApp(backend, "quiet", 100);
    await setup.mockInput.typeText("first line");
    setup.mockInput.pressKey("j", { ctrl: true });
    await setup.mockInput.typeText("second line");
    await setup.flush();
    expect(backend.sent).toEqual([]);
    expect(setup.captureCharFrame()).toContain("second line");
    setup.mockInput.pressEnter();
    await setup.flush();
    expect(backend.sent).toEqual(["first line\nsecond line"]);
    expect(setup.captureCharFrame()).toContain("Describe a change. The coordinator plans first.");
    expect(setup.captureCharFrame()).toContain("lead · claude · high");
  });

  test("accepts and clears a queued prompt while the coordinator is busy", async () => {
    const backend = new TestBackend();
    backend.defer();
    const { setup } = await renderApp(backend, "quiet", 100);
    await setup.mockInput.typeText("first prompt");
    setup.mockInput.pressEnter();
    await setup.flush();
    await setup.mockInput.typeText("second prompt");
    setup.mockInput.pressEnter();
    await setup.flush();
    expect(backend.sent).toEqual(["first prompt"]);
    expect(setup.captureCharFrame()).toContain("1 queued");
    expect(setup.captureCharFrame()).toContain("Describe a change. The coordinator plans first.");
    backend.finish("first reply");
    await Bun.sleep(60);
    await setup.flush();
    expect(backend.sent).toEqual(["first prompt", "second prompt"]);
  });
});

describe("transcript scrolling", () => {
  test("page up scrolls long agent output while the composer stays visible", async () => {
    const backend = new TestBackend(Array.from({ length: 80 }, (_, index) => `line ${index}`).join("\n"));
    const { setup } = await renderApp(backend, "quiet", 100, 24);
    await setup.mockInput.typeText("long reply");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("line 79"));
    for (let index = 0; index < 20; index += 1) setup.mockInput.pressKey("\u001b[5~");
    await setup.flush();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("line 0");
    expect(frame).toContain("lead · claude · high");
  });
});

describe("models", () => {
  test("a role model can be changed in three key presses plus search text", async () => {
    const { setup } = await renderApp(new TestBackend(), "quiet", 140);
    setup.mockInput.pressKey("p", { ctrl: true });
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("Models");
    setup.mockInput.pressEnter();
    await setup.flush();
    await setup.mockInput.typeText("local");
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("opencode/fake/local");
    setup.mockInput.pressEnter();
    await setup.flush();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("fake/local");
    expect(frame).toContain("What should we make together?");
  });

  test("searches friendly model names as well as provider IDs", async () => {
    const backend = new TestBackend();
    backend.models = async () => ({
      claude: [{ provider: "claude", id: "opus", label: "Opus 5.6", efforts: ["high"] }],
    });
    const { setup } = await renderApp(backend, "quiet", 140);
    setup.mockInput.pressKey("p", { ctrl: true });
    await setup.flush();
    setup.mockInput.pressEnter();
    await setup.flush();
    await setup.mockInput.typeText("5.6");
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("claude/opus · Opus 5.6");
  });

  test("keeps model selections visible beyond the first page", async () => {
    const backend = new TestBackend();
    backend.models = async () => ({
      claude: Array.from({ length: 12 }, (_, index) => ({
        provider: "claude",
        id: `opus-${index}`,
        label: `Opus ${index}`,
        efforts: ["high"],
      })),
    });
    const { setup } = await renderApp(backend, "quiet", 140);
    setup.mockInput.pressKey("p", { ctrl: true });
    await setup.flush();
    setup.mockInput.pressEnter();
    await setup.flush();
    for (let index = 0; index < 8; index += 1) setup.mockInput.pressArrow("down");
    await setup.flush();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("claude/opus-8 · Opus 8");
    expect(frame).toContain("7–12 of 12");
    expect(frame).not.toContain("claude/opus-0 · Opus 0");
  });
});

describe("plan keyboard safety", () => {
  test("typing prevents card focus and approval has a 400 ms guard", async () => {
    const backend = new TestBackend();
    backend.defer();
    const { setup } = await renderApp(backend, "quiet", 140);
    await setup.mockInput.typeText("add");
    setup.mockInput.pressEnter();
    await setup.flush();
    await setup.mockInput.typeText("draft");
    backend.finish(planReply);
    await setup.waitForFrame((frame) => frame.includes("Test plan"));
    expect(setup.captureCharFrame()).toContain("tab to answer");

    setup.mockInput.pressEnter();
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("Test plan");
    setup.mockInput.pressTab();
    setup.mockInput.pressEnter();
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("Test plan");

    await Bun.sleep(430);
    setup.mockInput.pressEnter();
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("This design demo does not execute tasks");
    expect(setup.captureCharFrame()).not.toContain("Test plan");
  });
});

describe("automatic approvals", () => {
  test("requires opt-in and then approves plans automatically", async () => {
    const backend = new TestBackend(planReply);
    let ran = false;
    backend.run = async (plan) => {
      ran = true;
      return plan.tasks.map((task) => ({ ...task, state: "done", attempt: 0 }));
    };
    const { setup } = await renderApp(backend, "quiet", 140);
    setup.mockInput.pressKey("a", { ctrl: true });
    await setup.waitForFrame((frame) => frame.includes("Enable automatic approvals?"));
    await Bun.sleep(430);
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("AUTO"));
    await setup.mockInput.typeText("add");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("Plan approved: Test plan"));
    expect(backend.automatic).toBe(true);
    expect(ran).toBe(true);
    expect(setup.captureCharFrame()).not.toContain("enter approve");
  });
  test("asks the lead to recover failures and stops retry loops", async () => {
    const backend = new TestBackend(planReply);
    backend.automatic = true;
    backend.run = async (plan, onChange) => {
      for (const attempt of [0, 1, 2]) {
        onChange(plan.tasks.map((task) => ({
          ...task,
          state: "failed",
          error: "QA failed again",
          attempt,
        })));
      }
      return plan.tasks.map((task) => ({ ...task, state: "failed", error: "QA failed again", attempt: 2 }));
    };
    const { setup } = await renderApp(backend, "quiet", 140);
    await setup.mockInput.typeText("add");
    setup.mockInput.pressEnter();
    await Bun.sleep(100);
    await setup.flush();
    expect(backend.recovered).toEqual(["t1", "t1"]);
    expect(backend.skipped).toEqual(["t1"]);
    expect(setup.captureCharFrame()).toContain("auto recovery stopped after 2 attempts");
  });
});

describe("usage limits", () => {
  test("shows remaining quota and reset times for providers that report them", async () => {
    const backend = new TestBackend();
    backend.usage = async () => [
      { provider: "claude", label: "Claude 5-hour limit", percentRemaining: 73, resetText: "resets in 42 min" },
      { provider: "claude", label: "Claude weekly limit", percentRemaining: 91, resetText: "resets in 3 days" },
      { provider: "codex", label: "5h limit", percentRemaining: 100, resetText: "resets in 2 hr" },
      { provider: "antigravity", label: "Antigravity credits", remaining: 8250, limit: 10000, unit: "credits", resetsAt: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString() },
      { provider: "opencode", label: "OpenCode", error: "not reported" },
    ];
    const { setup } = await renderApp(backend, "quiet", 140);
    await setup.waitForFrame((frame) => frame.includes("73% left"));
    expect(setup.captureCharFrame()).toContain("83% left");
    setup.mockInput.pressKey("u", { ctrl: true });
    await setup.flush();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Usage limits");
    expect(frame).toContain("Claude 5-hour limit");
    expect(frame).toContain("Claude weekly limit");
    expect(frame).toContain("91% left");
    expect(frame).toContain("Codex · 5h limit");
    expect(frame).toContain("Gemini · Antigravity credits");
    expect(frame).toContain("8,250 credits remaining");
    expect(frame).toContain("resets in 3 hr");
    expect(frame).toContain("not reported");
    setup.mockInput.pressEscape();
    await Bun.sleep(50);
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("What should we make together?");
  });
});

describe("agent inspector", () => {
  test("shows each agent's current task and streams its transcript", async () => {
    const backend = new TestBackend(planReply);
    backend.transcripts.builder = "Reading Player.cs";
    let finishRun: () => void = () => undefined;
    backend.run = (plan, onChange) => new Promise((resolve) => {
      onChange(plan.tasks.map((task) => ({ ...task, state: "running", attempt: 0 })));
      finishRun = () => {
        const finished = plan.tasks.map((task) => ({ ...task, state: "done" as const, result: "Edit complete", attempt: 0 }));
        onChange(finished);
        resolve(finished);
      };
    });
    const { setup } = await renderApp(backend, "quiet", 140, 34);
    await setup.mockInput.typeText("add");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("Test plan"));
    await Bun.sleep(430);
    setup.mockInput.pressEnter();
    await setup.flush();
    setup.mockInput.pressKey("o", { ctrl: true });
    await setup.waitForFrame((frame) => frame.includes("Agents"));
    setup.mockInput.pressArrow("down");
    await setup.waitForFrame((frame) => frame.includes("Reading Player.cs"));
    const running = setup.captureCharFrame();
    expect(running).toContain("builder  ● running");
    expect(running).toContain("t1 · Edit · running");
    expect(running).toContain("codex · fake/codex · high");

    backend.transcripts.builder += "\nRunning the player tests";
    await Bun.sleep(400);
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("Running the player tests");
    finishRun();
    await Bun.sleep(50);
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("t1 · Edit · done");
    setup.mockInput.pressEscape();
    await Bun.sleep(50);
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("What should we make together?");
  });
});

describe("direct agent sessions", () => {
  test("messages the selected agent from the inspector", async () => {
    const backend = new TestBackend();
    const { setup } = await renderApp(backend, "quiet", 140);
    setup.mockInput.pressKey("o", { ctrl: true });
    await setup.flush();
    setup.mockInput.pressArrow("down");
    await setup.flush();
    setup.mockInput.pressTab();
    await setup.mockInput.typeText("Check the physics boundaries");
    setup.mockInput.pressEnter();
    await Bun.sleep(60);
    await setup.flush();
    expect(backend.agentSent).toEqual([{ agent: "builder", message: "Check the physics boundaries" }]);
    expect(setup.captureCharFrame()).toContain("builder reply: Check the physics boundaries");
    expect(setup.captureCharFrame()).toContain("Message builder");
  });
});

describe("team customization", () => {
  test("adds and removes a custom agent", async () => {
    const backend = new TestBackend();
    const { setup } = await renderApp(backend, "quiet", 140);
    setup.mockInput.pressKey("g", { ctrl: true });
    await setup.flush();
    setup.mockInput.pressKey("a");
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("agent-7");
    expect(setup.captureCharFrame()).toContain("Custom agent");
    setup.mockInput.pressKey("r");
    await setup.flush();
    setup.mockInput.pressKey("r");
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("agent-7 removed");
  });

  test("keeps Enter access toggles and inline edits on the team screen", async () => {
    const { setup } = await renderApp(new TestBackend(), "quiet", 140);
    setup.mockInput.pressKey("g", { ctrl: true });
    await setup.flush();
    setup.mockInput.pressEnter();
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("a add   r remove");
    setup.mockInput.pressKey("n");
    await setup.mockInput.typeText("-custom");
    setup.mockInput.pressEnter();
    await setup.flush();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("lead-custom");
    expect(frame).toContain("a add   r remove");
    expect(frame).not.toContain("What should we make together?");
  });

  test("returns to the previous screen after nested shortcuts", async () => {
    const { setup } = await renderApp(new TestBackend(), "quiet", 140);
    setup.mockInput.pressKey("g", { ctrl: true });
    await setup.flush();
    setup.mockInput.pressKey("m");
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("Models");
    setup.mockInput.pressEnter();
    await setup.flush();
    setup.mockInput.pressEnter();
    await Bun.sleep(50);
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("a add   r remove");
    setup.mockInput.pressKey("u", { ctrl: true });
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("Usage limits");
    setup.mockInput.pressEscape();
    await Bun.sleep(50);
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("a add   r remove");
    setup.mockInput.pressEscape();
    await Bun.sleep(50);
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("What should we make together?");
  });

  test("applies a lead-designed team for non-coding work", async () => {
    const proposal = {
      agents: [{
        name: "writer",
        purpose: "Writes and edits documentation",
        provider: "claude",
        model: "fake/claude",
        effort: "high",
        access: "read",
        use: [],
        instructions: "Create clear documentation for the requested audience.",
      }],
    };
    const backend = new TestBackend(`I designed a documentation team.\n\n\`\`\`quietcrew-team\n${JSON.stringify(proposal)}\n\`\`\``);
    const { setup } = await renderApp(backend, "quiet", 140);
    setup.mockInput.pressKey("g", { ctrl: true });
    await setup.flush();
    setup.mockInput.pressKey("l");
    await setup.waitForFrame((frame) => frame.includes("Apply the lead's team proposal?"));
    expect(setup.captureCharFrame()).toContain("writer");
    await Bun.sleep(430);
    setup.mockInput.pressEnter();
    await Bun.sleep(60);
    await setup.flush();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("a add   r remove");
    expect(frame).toContain("writer");
    expect(frame).toContain("Writes and edits documentation");
    expect(frame).not.toContain("builder");
  });
});

describe("team and connections", () => {
  test("assigns a connection to the selected agent", async () => {
    const { setup } = await renderApp(new TestBackend(), "quiet", 140);
    setup.mockInput.pressKey("g", { ctrl: true });
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("Team");
    setup.mockInput.pressKey("t");
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("Connections · lead");
    setup.mockInput.pressKey(" ");
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("+ docs");
    setup.mockInput.pressEscape();
    await Bun.sleep(50);
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("Team");
  });
});

describe("run lifecycle", () => {
  test("does not rewrite team config on mount and stops an active run", async () => {
    const backend = new TestBackend(planReply);
    const { setup } = await renderApp(backend, "quiet", 140);
    expect(backend.teamUpdates).toBe(0);
    backend.run = (plan) => new Promise((resolve) => {
      backend.cancel = async () => {
        backend.cancelled = true;
        resolve(plan.tasks.map((task) => ({ ...task, state: "stopped" as const, attempt: 0 })));
      };
    });
    await setup.mockInput.typeText("add");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("Test plan"));
    await Bun.sleep(430);
    setup.mockInput.pressEnter();
    await setup.flush();
    setup.mockInput.pressKey("x", { ctrl: true });
    await setup.flush();
    expect(backend.cancelled).toBe(true);
  });
});

describe("permission cards", () => {
  test("shows the full command and waits for explicit approval", async () => {
    const backend = new TestBackend(planReply);
    let responded = false;
    const command = `bash -lc "echo ${"long-value-".repeat(20)}"`;
    backend.run = async (plan) => {
      const answer = new Promise<void>((resolve) => {
        backend.permissionHandler?.({
          id: "permission-1",
          title: "builder requests a command",
          command,
          canRun: true,
          respond: () => {
            responded = true;
            resolve();
          },
        });
      });
      await answer;
      return plan.tasks.map((task) => ({ ...task, state: "done", attempt: 0 }));
    };
    backend.diff = async () => "diff --git a/file b/file";
    const { setup } = await renderApp(backend, "quiet", 140);
    await setup.mockInput.typeText("add");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("Test plan"));
    await Bun.sleep(430);
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("builder requests a command"));
    expect(setup.captureCharFrame()).toContain("long-value-long-value-long-value");
    expect(responded).toBe(false);
    await Bun.sleep(430);
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("Diff review"));
    expect(responded).toBe(true);
  });
});

describe("untrusted output", () => {
  test("agent escape and bidi sequences never reach the frame", async () => {
    const backend = new TestBackend("safe \u001b[31mred\u001b[0m \u001b]52;c;Zml4ZWQ=\u0007 \u202Etext");
    const { setup } = await renderApp(backend, "quiet", 100);
    await setup.mockInput.typeText("hello");
    setup.mockInput.pressEnter();
    await setup.waitForFrame((frame) => frame.includes("safe red"));
    const frame = setup.captureCharFrame();
    expect(frame).toContain("safe red");
    expect(frame).not.toContain("\u001b");
    expect(frame).not.toContain("\u202E");
    expect(frame).not.toContain("Zml4ZWQ");
  });
});
