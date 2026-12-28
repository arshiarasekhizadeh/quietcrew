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

async function renderApp(backend = new TestBackend(), theme = "quiet", width = 100, height = 30) {
  const setup = await testRender(<App backend={backend} initialTheme={theme} />, { width, height });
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
        if (width === 140) expect(frame).toContain("reviewer");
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
    expect(setup.captureCharFrame()).toContain("lead · claude · high");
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

describe("usage limits", () => {
  test("shows remaining quota and reset times for providers that report them", async () => {
    const backend = new TestBackend();
    backend.usage = async () => [
      { provider: "claude", label: "Claude quota", percentRemaining: 73, resetText: "resets in 42 min" },
      { provider: "antigravity", label: "Antigravity credits", remaining: 8250, limit: 10000, unit: "credits", resetsAt: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString() },
      { provider: "opencode", label: "OpenCode", error: "not reported" },
    ];
    const { setup } = await renderApp(backend, "quiet", 140);
    await setup.waitForFrame((frame) => frame.includes("73% left"));
    setup.mockInput.pressKey("u", { ctrl: true });
    await setup.flush();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Usage limits");
    expect(frame).toContain("8,250 credits remaining");
    expect(frame).toContain("resets in 3 hr");
    expect(frame).toContain("not reported");
    setup.mockInput.pressEscape();
    await Bun.sleep(50);
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("What should we make together?");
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
