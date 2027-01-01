import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../../src/ui/App.tsx";
import { groupEntries } from "../../src/ui/Conversation.tsx";
import { splitDiff } from "../../src/ui/Review.tsx";
import { builtInThemes } from "../../src/ui/theme.ts";
import type { Question } from "../../src/ui/types.ts";
import { TestBackend, testDiff } from "./helpers.tsx";

const originalError = console.error;
beforeAll(() => {
  console.error = (...args: unknown[]) => {
    // Native OpenTUI events intentionally do not use React's DOM-oriented act scheduler.
    if (typeof args[0] === "string" && args[0].includes("act(")) return;
    originalError(...args);
  };
});
afterAll(() => {
  console.error = originalError;
});

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function open(backend = new TestBackend(), { theme = "quiet", width = 120, height = 32 } = {}) {
  let exits = 0;
  const setup = await testRender(<App backend={backend} projectName="game" initialTheme={theme} onExit={() => { exits += 1; }} />, { width, height, exitOnCtrlC: false });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  cleanups.push(() => setup.dispose());
  const settle = async (milliseconds = 40) => {
    await Bun.sleep(milliseconds);
    await setup.renderOnce();
    return setup.captureCharFrame();
  };
  const see = async (text: string) => {
    let frame = "";
    for (let attempt = 0; attempt < 60; attempt += 1) {
      frame = await settle(20);
      if (frame.includes(text)) return frame;
    }
    throw new Error(`"${text}" never appeared:\n${frame}`);
  };
  await settle();
  return { setup, backend, input: setup.mockInput, settle, see, exits: () => exits };
}

function question(overrides: Partial<Question> = {}): { question: Question; answers: string[] } {
  const answers: string[] = [];
  return { answers, question: { id: "q", title: "builder wants to run a command", body: "npm install", remember: true, respond: (answer) => answers.push(answer), ...overrides } };
}

describe("layout", () => {
  for (const theme of builtInThemes) {
    for (const width of [80, 140]) {
      test(`${theme} renders at ${width} columns`, async () => {
        const { see } = await open(new TestBackend(), { theme, width });
        const frame = await see("60% left");
        expect(frame).toContain("What should we make together?");
        expect(frame).toContain("game  main");
        expect(frame.includes("Board")).toBe(width === 140);
      });
    }
  }

  test("small windows ask for more room and recover", async () => {
    const { setup, see } = await open();
    setup.resize(50, 10);
    await see("make the window larger");
    setup.resize(100, 30);
    await see("What should we make together?");
  });

  test("tells the user when nobody may edit files", async () => {
    const backend = new TestBackend();
    backend.agents = backend.agents.map((agent) => ({ ...agent, access: "read" }));
    const { see } = await open(backend);
    await see("No agent may edit files yet");
  });

  test("says up front when agents work without review", async () => {
    const backend = new TestBackend();
    backend.state.add("lead", "note", "There is no review step");
    const { see } = await open(backend);
    expect(await see("There is no review step")).toContain("What should we make together?");
  });

  test("control characters from agents never reach the terminal", async () => {
    const { backend, see } = await open();
    backend.state.add("lead", "note", "safe\u001b]0;bad\u0007\u202Etext");
    const frame = await see("safetext");
    expect(frame).not.toContain("\u001b");
  });
});

describe("team list", () => {
  const crowd = () => {
    const backend = new TestBackend();
    const builder = backend.agents[1]!;
    backend.agents = [backend.agents[0]!, ...Array.from({ length: 11 }, (_, index) => ({ ...builder, name: `agent-${index + 1}` }))];
    return backend;
  };

  test("a tall window shows every agent", async () => {
    const { see } = await open(crowd(), { height: 40 });
    const frame = await see("agent-11");
    for (let number = 1; number <= 11; number += 1) expect(frame).toContain(`agent-${number} `);
  });

  for (const height of [16, 24]) {
    test(`scrolls by wheel and keyboard at ${height} rows without hiding the tasks`, async () => {
      const backend = crowd();
      backend.task("t1", "review");
      const { setup, input, see, settle } = await open(backend, { height });
      const frame = await see("agent-1 ");
      expect(frame).toContain("t1 Title t1");
      expect(frame).not.toContain("agent-11");
      const rows = frame.split("\n");
      const y = rows.findIndex((row) => row.includes("agent-1 "));
      const x = rows[y]!.indexOf("agent-1 ");
      for (let turn = 0; turn < 15; turn += 1) await setup.mockMouse.scroll(x, y, "down");
      expect(await see("agent-11")).toContain("t1 Title t1");
      input.pressTab();
      await settle();
      for (let turn = 0; turn < 6; turn += 1) input.pressKey("\u001b[5~");
      expect(await see("agent-1 ")).not.toContain("agent-11");
      for (let turn = 0; turn < 6; turn += 1) input.pressKey("\u001b[6~");
      await see("agent-11");
    });
  }
});

describe("conversation", () => {
  test("ctrl+j adds a line, enter sends, and the draft clears", async () => {
    const { backend, input, settle } = await open();
    await input.typeText("first");
    input.pressKey("j", { ctrl: true });
    await input.typeText("second");
    await settle();
    expect(backend.calls).toEqual([]);
    input.pressEnter();
    expect(await settle()).toContain("Tell lead what you want");
    expect(backend.calls).toEqual(["send first\nsecond"]);
  });

  test("markdown is rendered and blocks meant for Quietcrew are hidden", async () => {
    const { backend, see } = await open();
    backend.state.stream("lead", "This is **bold** text\n\n```quietcrew-plan\n{\"secret\":1}\n```");
    const frame = await see("This is bold text");
    expect(frame).not.toContain("secret");
  });

  test("steps collapse into one row and ctrl+t opens them", async () => {
    const { backend, input, see, settle } = await open();
    for (const step of ["Read a", "Read b", "Edit c"]) backend.state.tool("lead", step, step, "done");
    const frame = await see("Edit c  +2 earlier steps");
    expect(frame).not.toContain("Read a");
    input.pressKey("t", { ctrl: true });
    expect(await settle()).toContain("Read a");
  });

  test("a task opens from the board, takes messages, and keeps drafts apart", async () => {
    const backend = new TestBackend();
    backend.task("t1", "running", { startedAt: Date.now() });
    backend.state.add("t1", "agent", "Working on the jump");
    const { input, see, settle } = await open(backend);
    await input.typeText("for the lead");
    input.pressTab();
    await settle();
    input.pressArrow("down");
    await settle();
    input.pressEnter();
    await see("Working on the jump");
    expect(await see("Message builder about t1")).not.toContain("for the lead");
    await input.typeText("faster");
    input.pressEnter();
    await settle();
    expect(backend.calls).toEqual(["message t1 faster"]);
    input.pressKey("x", { ctrl: true });
    await settle();
    expect(backend.calls.at(-1)).toBe("stop t1");
    input.pressEscape();
    await see("for the lead");
  });

  test("a refused message keeps the draft", async () => {
    const backend = new TestBackend();
    backend.failure = "t1 is accepted";
    const { input, see } = await open(backend);
    await input.typeText("precious words");
    input.pressEnter();
    expect(await see("t1 is accepted")).toContain("precious words");
  });

  test("page up scrolls back while the composer stays", async () => {
    const { backend, input, see, settle } = await open();
    backend.state.add("lead", "you", "Tell me everything");
    backend.state.add("lead", "note", Array.from({ length: 90 }, (_, index) => `line ${index}.`).join("\n"));
    await see("line 89.");
    for (let index = 0; index < 8; index += 1) input.pressKey("\u001b[5~");
    const frame = await settle();
    expect(frame).toContain("line 0.");
    expect(frame).toContain("Tell lead what you want");
  });

  test("messages never move the screen away from what is open", async () => {
    const backend = new TestBackend();
    const { input, see, settle } = await open(backend);
    input.pressKey("g", { ctrl: true });
    await see("Builds");
    backend.task("t1", "review");
    backend.ask!(question().question);
    expect(await settle()).toContain("Builds");
  });
});

describe("approvals", () => {
  test("enter answers only after a short pause", async () => {
    const { backend, input, see, settle } = await open();
    const { question: item, answers } = question();
    backend.ask!(item);
    await see("npm install");
    input.pressEnter();
    await settle();
    expect(answers).toEqual([]);
    await settle(400);
    input.pressEnter();
    await settle();
    expect(answers).toEqual(["allow"]);
  });

  test("arrows choose, and a draft is never taken as an answer", async () => {
    const { backend, input, see, settle } = await open();
    const { question: item, answers } = question();
    await input.typeText("hi");
    await settle();
    backend.ask!(item);
    await see("clear draft first");
    await settle(420);
    input.pressEnter();
    await settle();
    expect(backend.calls).toEqual(["send hi"]);
    expect(answers).toEqual([]);
    await settle(420);
    input.pressArrow("right");
    input.pressArrow("right");
    await settle();
    input.pressEnter();
    await settle();
    expect(answers).toEqual(["deny"]);
  });

  test("auto mode asks before it turns on, and turns off at once", async () => {
    const { backend, input, see, settle } = await open();
    input.pressKey("a", { ctrl: true });
    await see("Turn on auto mode?");
    expect(backend.calls).toEqual([]);
    await settle(420);
    input.pressEnter();
    await see("AUTO");
    input.pressKey("a", { ctrl: true });
    await see("Auto mode is off");
    expect(backend.calls).toEqual(["auto true", "auto false"]);
  });

  test("a question disappears when its task stops", async () => {
    const backend = new TestBackend();
    backend.task("t1", "running");
    const { see, settle } = await open(backend);
    backend.ask!(question({ thread: "t1" }).question);
    await see("npm install");
    backend.task("t1", "stopped");
    expect(await settle()).not.toContain("npm install");
  });
});

describe("review", () => {
  test("shows each file and accepts", async () => {
    const backend = new TestBackend();
    backend.task("t1", "review");
    const { input, see, settle } = await open(backend);
    input.pressKey("r", { ctrl: true });
    const first = await see("const fresh = 2;");
    expect(first).toContain("file 1 of 2");
    expect(first).toContain("const old = 2;");
    input.pressArrow("right");
    await see("const second = 3;");
    input.pressKey("a");
    await see("accepted");
    expect(await settle()).not.toContain("file 2 of 2");
    expect(backend.calls).toEqual(["accept t1"]);
  });

  test("rejecting needs a second press", async () => {
    const backend = new TestBackend();
    backend.task("t1", "review");
    const { input, see, settle } = await open(backend);
    input.pressKey("r", { ctrl: true });
    await see("const fresh");
    input.pressKey("x");
    await see("Press x again");
    input.pressArrow("down");
    await settle();
    input.pressKey("x");
    await see("Press x again");
    expect(backend.calls).toEqual([]);
    input.pressKey("x");
    await settle();
    expect(backend.calls).toEqual(["reject t1"]);
  });

  test("a failed accept stays open and says why", async () => {
    const backend = new TestBackend();
    backend.task("t1", "review");
    backend.failure = "You have unstaged edits in one.ts";
    const { input, see } = await open(backend);
    input.pressKey("r", { ctrl: true });
    await see("const fresh");
    input.pressKey("a");
    expect(await see("You have unstaged edits in one.ts")).toContain("const fresh");
  });
});

test("a custom theme redraws when its file is saved", async () => {
  const home = await mkdtemp(join(tmpdir(), "quietcrew-theme-"));
  const before = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = home;
  try {
    await mkdir(join(home, "quietcrew/themes"), { recursive: true });
    const file = join(home, "quietcrew/themes/mine.yaml");
    await writeFile(file, 'text: "#ffffff"\nbackground: "#000000"\n');
    const { see } = await open(new TestBackend(), { theme: "mine" });
    await see("What should we make together?");
    await writeFile(file, 'text: "#222222"\nbackground: "#000000"\n');
    await see("contrast must be at least");
  } finally {
    if (before === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = before;
    await rm(home, { recursive: true, force: true });
  }
});

describe("settings", () => {
  test("actions can be searched and run", async () => {
    const { backend, input, see, settle } = await open();
    input.pressKey("k", { ctrl: true });
    await see("Auto mode: turn on");
    await input.typeText("work night");
    expect(await see("Start workflow nightly")).not.toContain("Auto mode: turn on");
    input.pressEnter();
    await settle();
    expect(backend.calls).toEqual(["workflow nightly"]);
  });

  test("tab walks through every page", async () => {
    const { input, see } = await open();
    input.pressKey("g", { ctrl: true });
    await see("Builds");
    for (const text of ["‹ high ›", "Test docs", "nightly", "No earlier conversations", "60% left"]) {
      input.pressTab();
      await see(text);
    }
  });

  test("a name is saved once, on enter, not on every key", async () => {
    const { backend, input, see, settle } = await open();
    input.pressKey("g", { ctrl: true });
    await see("Builds");
    input.pressArrow("down");
    await settle();
    input.pressEnter();
    await see("can edit files");
    input.pressEnter();
    await settle();
    await input.typeText("-two");
    await settle();
    expect(backend.calls).toEqual([]);
    input.pressEnter();
    await settle();
    expect(backend.calls).toEqual(["updateTeam"]);
    expect(backend.agents[1]).toMatchObject({ name: "builder-two", instructions: "Line one\nLine two" });
  });

  test("a model from another provider is found by name and chosen", async () => {
    const { backend, input, see, settle } = await open();
    input.pressKey("p", { ctrl: true });
    await see("‹ high ›");
    input.pressArrow("down");
    await settle();
    input.pressEnter();
    await settle();
    await input.typeText("neon");
    await see("antigravity/gemini-4-neon");
    input.pressEnter();
    await settle();
    expect(backend.agents[1]).toMatchObject({ provider: "antigravity", model: "gemini-4-neon", effort: "high" });
    expect(backend.agents[0]!.provider).toBe("claude");
  });

  test("presets change only what they hold", async () => {
    const backend = new TestBackend();
    const { input, see, settle } = await open(backend);
    input.pressKey("p", { ctrl: true });
    await see("‹ high ›");
    input.pressKey("p");
    await see("No presets yet");
    expect(backend.calls).toEqual([]);
    backend.saved = { cheap: { builder: { provider: "codex", model: "astra", effort: "low" } } };
    backend.state.touch();
    await settle();
    input.pressKey("p");
    await see("Preset cheap");
    await settle();
    expect(backend.agents.map((agent) => agent.effort)).toEqual(["high", "low"]);
  });

  test("ctrl+o continues an earlier conversation and drops drafts for the old board", async () => {
    const backend = new TestBackend();
    backend.stored = [{ id: "r1", title: "fix the login test", cwd: "/p", mode: "worktree", tasks: [], status: "finished", createdAt: "2026-12-28T10:00:00Z" }];
    backend.task("t1", "stopped");
    const { input, see, settle } = await open(backend);
    await see("Last time: fix the login test");
    input.pressTab();
    input.pressArrow("down");
    await settle();
    input.pressEnter();
    await see("Message builder about t1");
    await input.typeText("old draft");
    input.pressKey("o", { ctrl: true });
    await see("no tasks");
    input.pressEnter();
    await see("Continuing this conversation");
    expect(backend.calls).toEqual(["restore r1"]);
    input.pressTab();
    input.pressArrow("down");
    await settle();
    input.pressEnter();
    expect(await see("Message builder about t1")).not.toContain("old draft");
  });

  test("deleting old work needs a second press", async () => {
    const backend = new TestBackend();
    backend.stored = [{ id: "r1", cwd: "/p", mode: "worktree", tasks: [], status: "unfinished", createdAt: "2026-12-28T10:00:00Z" }];
    const { input, see, settle } = await open(backend);
    await see("1 earlier session has unfinished work");
    input.pressKey("k", { ctrl: true });
    await settle();
    await input.typeText("history");
    await see("Open History");
    input.pressEnter();
    await see("no tasks");
    input.pressKey("x");
    await see("Press x again");
    expect(backend.calls).toEqual([]);
    input.pressKey("x");
    await settle();
    expect(backend.calls).toEqual(["discard r1"]);
  });
});

describe("clearing the board", () => {
  test("c names the work that would be lost and clears only after a yes", async () => {
    const backend = new TestBackend();
    backend.task("t1", "accepted");
    backend.task("t2", "review");
    const { input, see, settle } = await open(backend);
    input.pressTab();
    await settle();
    input.pressKey("c");
    await see("Clear the board?");
    expect(await settle(420)).toContain("t2 Title t2 (");
    expect(backend.calls).toEqual([]);
    // Finished after the question was asked, so it has to be asked again.
    backend.task("t3", "review");
    await settle();
    input.pressEnter();
    await see("t3 Title t3 (");
    expect(backend.calls).toEqual([]);
    await settle(420);
    input.pressEnter();
    await see("Board cleared");
    expect(backend.calls).toEqual(["clearBoard"]);
  });

  test("it is refused while agents work", async () => {
    const backend = new TestBackend();
    backend.task("t1", "running");
    const { input, see, settle } = await open(backend);
    input.pressTab();
    await settle();
    input.pressKey("c");
    expect(await see("Agents are still working")).not.toContain("Clear the board?");
  });
});

test("quitting while agents work needs a second press", async () => {
  const backend = new TestBackend();
  backend.task("t1", "running");
  const { input, see, settle, exits } = await open(backend);
  input.pressKey("c", { ctrl: true });
  await see("Press ctrl+c again");
  expect(exits()).toBe(0);
  input.pressKey("c", { ctrl: true });
  await settle();
  expect(exits()).toBe(1);
});

test("diffs split per file, and long ones say what is hidden", () => {
  expect(splitDiff(testDiff).map((file) => file.path)).toEqual(["one.ts", "two.ts"]);
  const [long] = splitDiff(`diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -0,0 +1,3000 @@\n${"+line\n".repeat(3_000)}`);
  expect(long!.hidden).toBe(1_004);
  expect(long!.text).toContain("@@ -0,0 +1,1996 @@");
  const [binary] = splitDiff("diff --git a/i.png b/i.png\nBinary files a/i.png and b/i.png differ\n");
  expect(binary).toMatchObject({ path: "i.png", drawable: false });
});

test("only neighbouring steps are grouped", () => {
  const entry = (id: number, kind: "tool" | "note") => ({ id, kind, text: String(id) });
  expect(groupEntries([entry(1, "tool"), entry(2, "tool"), entry(3, "note"), entry(4, "tool")]).map((group) => Array.isArray(group) ? group.length : 0)).toEqual([2, 0, 1]);
});
