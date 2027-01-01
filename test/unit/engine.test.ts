import { afterEach, expect, test } from "bun:test";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startDemo } from "../../src/demo.ts";
import { configPaths } from "../../src/config.ts";
import { RunStore } from "../../src/store.ts";
import type { Question } from "../../src/ui/types.ts";

let demo: Awaited<ReturnType<typeof startDemo>>;
afterEach(() => demo.close());

async function until(check: () => unknown, what: string): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (check()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out: ${what}\n${JSON.stringify(demo.backend.tasks(), null, 1)}\n${text("lead")}`);
}
const task = (id: string) => demo.backend.tasks().find((item) => item.id === id);
const text = (thread: string) => demo.backend.state.thread(thread).map((entry) => `${entry.kind}: ${entry.text}`).join("\n");
const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: demo.cwd }).stdout.toString().trim();

test("the lead starts parallel work, stays available, and each result is accepted on its own", async () => {
  demo = await startDemo({ pace: 60, ask: false });
  const { backend, cwd } = demo;
  backend.send("add a double jump");
  await until(() => task("t1")?.state === "running", "t1 runs");
  await until(() => !backend.leadBusy(), "the lead is free while agents work");
  expect(["running", "review"]).toContain(task("t1")!.state);
  backend.send("hello");
  await until(() => text("lead").includes("I'm the lead"), "the lead answers during the run");

  await until(() => task("t1")?.state === "review" && task("t2")?.state === "review" && task("t3")?.state === "done", "all finish");
  expect(task("t1")!.changes!.added).toBeGreaterThan(0);
  expect(git("status", "--porcelain")).toBe("");
  expect(await backend.diff("t1")).toContain("+    public int maxJumps = 2;");
  await backend.accept("t1");
  expect(git("diff", "--cached", "--name-only")).toBe("Player.cs");
  await backend.reject("t2");
  expect(await Bun.file(join(cwd, "Dust.cs")).exists()).toBe(false);
  expect(backend.tasks().map((item) => item.state)).toEqual(["accepted", "rejected", "done"]);
  await until(() => text("lead").includes("The crew has news"), "the lead reports back");
  expect(git("branch", "--list", "quietcrew/*")).toContain("t3");
  expect(git("branch", "--list", "quietcrew/*")).not.toContain("t1");
}, 10_000);

test("typing to a working agent interrupts it and continues the same task", async () => {
  demo = await startDemo({ pace: 400, ask: false });
  const { backend } = demo;
  backend.send("@gameplay add a double jump");
  await until(() => text("t1").includes("Read Player.cs"), "the agent works");
  backend.message("t1", "Use three jumps");
  await until(() => task("t1")?.state === "review", "review");
  expect(text("t1")).toContain("Done: Use three jumps");
  expect(await backend.diff("t1")).toContain("+Use three jumps");
  // Asking for changes after the review reuses the same work.
  backend.message("t1", "And a test");
  await until(() => task("t1")?.state === "review" && text("t1").includes("Done: And a test"), "second review");
  expect(await backend.diff("t1")).toContain("+And a test");
  expect(text("lead")).not.toContain("The crew has news");
}, 10_000);

test("a conflict goes back to the agent instead of touching the folder", async () => {
  demo = await startDemo({ ask: false, pace: 0 });
  const { backend, cwd } = demo;
  backend.send("@builder first");
  backend.send("@gameplay second");
  await until(() => backend.tasks().length === 2 && backend.tasks().every((item) => item.state === "done"), "both answer");
  backend.message("t1", "from one");
  backend.message("t2", "from two");
  await until(() => backend.tasks().every((item) => item.state === "review"), "both in review");
  await backend.accept("t1");
  await backend.accept("t2");
  expect(await readFile(join(cwd, "notes.md"), "utf8")).toBe("from one\n");
  expect(text("t2")).toContain("Your folder changed in notes.md");
  // The scripted agent leaves the markers in, so the task must fail rather than reach review.
  await until(() => task("t2")?.state === "failed", "unresolved markers are refused");
  expect(task("t2")!.error).toContain("Unresolved conflicts");
}, 10_000);

test("risky commands ask, and the answer decides", async () => {
  demo = await startDemo({ pace: 0 });
  const questions: Question[] = [];
  demo.backend.onQuestion((question) => questions.push(question));
  demo.backend.send("@gameplay add a double jump");
  await until(() => questions.length, "a question");
  expect(questions[0]).toMatchObject({ thread: "t1", remember: true });
  expect(questions[0]!.body).toContain("probe.txt");
  questions[0]!.respond("deny");
  await until(() => task("t1")?.state === "review", "the task continues");
}, 10_000);

test("a denial that ends the agent's turn does not end the task", async () => {
  demo = await startDemo({ pace: 0, ask: "strict" });
  demo.backend.onQuestion((question) => question.respond("deny"));
  demo.backend.send("@gameplay add a double jump");
  await until(() => task("t1")?.state === "review", "the task carries on");
  expect(text("t1")).toContain("Done: That action was not allowed");
}, 10_000);

test("an unreadable plan is repaired once and the lead can steer tasks", async () => {
  demo = await startDemo({ pace: 250, ask: false });
  demo.backend.send("broken");
  await until(() => text("t1").includes("Read Player.cs"), "repaired plan runs");
  demo.backend.send("faster please");
  await until(() => text("t1").includes("lead: Work faster"), "the message arrives");
  await until(() => text("t1").includes("Done: Work faster"), "the agent reacts");
}, 10_000);

test("unfinished work can be restored after a restart, and discarded", async () => {
  demo = await startDemo({ pace: 0, ask: false });
  const { LiveBackend } = await import("../../src/live.ts");
  demo.backend.send("@gameplay add a double jump");
  await until(() => task("t1")?.state === "review", "review");
  await demo.backend.dispose();
  const second = await LiveBackend.start(demo.cwd, { catalogs: {}, usage: async () => [] });
  try {
    const [run] = await second.runs();
    expect(run?.tasks[0]).toMatchObject({ id: "t1", title: "add a double jump", state: "review" });
    await second.restoreRun(run!);
    expect(await second.runs()).toEqual([]);
    expect(await second.diff("t1")).toContain("maxJumps");
    await second.accept("t1");
    expect(git("diff", "--cached", "--name-only")).toBe("Player.cs");
  } finally {
    await second.dispose();
  }
}, 10_000);

test("an earlier conversation continues with its board and the lead's memory", async () => {
  demo = await startDemo({ pace: 0, ask: false });
  const first = demo;
  const { LiveBackend } = await import("../../src/live.ts");
  first.backend.send("add a double jump");
  await until(() => task("t1")?.state === "review" && task("t2")?.state === "review" && task("t3")?.state === "done" && text("lead").includes("The crew has news") && !first.backend.leadBusy(), "all finish");
  await first.backend.accept("t1");
  const said = text("lead");
  await first.backend.dispose();

  const reopen = async (forgets: boolean) => {
    const backend = await LiveBackend.start(first.cwd, {
      ...first.live,
      launch: (agent, thread) => {
        const launch = first.live.launch!(agent, thread);
        return { ...launch, env: { ...launch.env, ...(forgets ? { QUIETCREW_FAKE_FORGETS: "1" } : {}) } };
      },
    });
    demo = { ...first, backend, close: async () => { await backend.dispose(); await first.close(); } };
    return backend;
  };
  const second = await reopen(false);
  second.send("something else");
  await until(() => !second.leadBusy(), "the lead answers");
  const [run] = await second.runs();
  expect(run).toMatchObject({ title: "add a double jump", status: "unfinished" });
  await second.restoreRun(run!);
  expect(text("lead")).toBe(said);
  expect(text("t2")).toContain("Create Dust.cs");
  expect(second.tasks().map((item) => [item.id, item.state])).toEqual([["t1", "accepted"], ["t2", "review"], ["t3", "done"]]);
  second.send("do you remember?");
  await until(() => text("lead").includes("I kept my own memory."), "the provider session is reopened");
  // New work must not reuse the ids or branches of the restored tasks.
  second.send("@builder dust again");
  await until(() => task("t4")?.state === "review", "a new task");
  await second.accept("t2");
  // The conversation that was open before is still there to go back to.
  expect((await second.runs()).map((item) => item.title)).toEqual(["something else"]);
  await second.dispose();

  const third = await reopen(true);
  const again = (await third.runs()).find((item) => item.title === "add a double jump")!;
  await third.restoreRun(again);
  third.send("and now, do you remember?");
  await until(() => text("lead").includes("I read what we said."), "a provider without resume gets the text");
  await until(() => !third.leadBusy(), "idle");
  await third.discardRun((await third.runs())[0]!);
  expect(await third.runs()).toEqual([]);
}, 20_000);

test("a conversation cannot be opened over running work or in two windows", async () => {
  demo = await startDemo({ pace: 300, ask: false });
  const { backend, cwd } = demo;
  const run = { id: "other", cwd, mode: "worktree" as const, title: "Other", tasks: [], status: "finished" as const, createdAt: "2026-12-28" };
  const store = new RunStore();
  await store.save(run);
  backend.send("@gameplay add a double jump");
  await until(() => task("t1")?.state === "running", "work runs");
  expect(backend.restoreRun(run)).rejects.toThrow("still working");
  await backend.stop("t1");
  const window = Bun.spawn([process.execPath, "-e", "await Bun.sleep(20_000)"]);
  try {
    await store.save({ ...run, pid: window.pid });
    expect(await backend.runs()).toEqual([]);
    expect(backend.restoreRun(run)).rejects.toThrow("another window");
  } finally {
    window.kill();
    await window.exited;
  }
  await backend.restoreRun(run);
  expect(backend.tasks()).toEqual([]);
}, 10_000);

test("clearing the board deletes its tasks and copies, keeps the lead's conversation, and frees the ids", async () => {
  demo = await startDemo({ pace: 60, ask: false });
  const { backend } = demo;
  backend.send("@gameplay add a double jump");
  await until(() => task("t1")?.state === "running", "work runs");
  expect(backend.clearBoard()).rejects.toThrow("still working");
  await until(() => task("t1")?.state === "review", "review");
  backend.send("@builder something");
  await until(() => task("t2")?.state === "running", "t2 runs");
  // A stopped task may still be winding down when the board is cleared.
  await backend.stop("t2");
  const cleared = backend.clearBoard();
  await until(() => !backend.tasks().length, "the board empties");
  // Starts while the old copies are still being deleted, under the same id and branch.
  backend.send("@gameplay add a double jump");
  await cleared;
  expect(text("lead")).toContain("Board cleared");
  expect(text("lead")).toContain("you: @builder something");
  expect(text("t2")).toBe("");
  await until(() => task("t1")?.state === "review", "the new t1");
  expect(await backend.diff("t1")).toContain("maxJumps");
  expect(git("branch", "--list", "quietcrew/*")).toMatch(/^\S* ?quietcrew\/\S+\/t1$/);
}, 10_000);

test("runs saved by older versions can still be recovered", async () => {
  demo = await startDemo({ pace: 0 });
  const root = join(demo.cwd, "../old");
  const mainPath = join(root, "main");
  await mkdir(root);
  git("worktree", "add", "-b", "quietcrew/old/main", mainPath);
  await writeFile(join(mainPath, "old.txt"), "old\n");
  const run = {
    id: "old", cwd: demo.cwd, mode: "worktree" as const, originalCommit: git("rev-parse", "HEAD"), mainBranch: "quietcrew/old/main", mainPath,
    tasks: [{ id: "t1", branch: "quietcrew/old/t1", path: join(root, "t1"), state: "done" }], status: "unfinished" as const, createdAt: "2026-12-28",
  };
  await demo.backend.restoreRun(run);
  expect(task("t1")).toMatchObject({ state: "review", title: "Recovered run old" });
  await demo.backend.accept("t1");
  expect(git("diff", "--cached", "--name-only")).toBe("old.txt");
}, 10_000);

test("team edits are saved, keep a renamed lead, and presets survive an empty section", async () => {
  demo = await startDemo({ pace: 0 });
  const { backend } = demo;
  const team = backend.team();
  const lead = team.findIndex((agent) => agent.name === "lead");
  await backend.updateTeam(team.map((agent, index) => index === lead ? { ...agent, name: "boss" } : agent.name === "scout" ? { ...agent, purpose: "Finds: things" } : agent));
  expect(backend.leadName()).toBe("boss");
  expect(await readFile(join(configPaths().agents, "scout.md"), "utf8")).toContain('about: "Finds: things"');
  expect(backend.updateTeam([])).rejects.toThrow("between 1 and 12");
  await backend.savePreset("careful");
  expect(backend.presets().careful!.boss).toMatchObject({ provider: "claude", model: "fake/claude" });
  expect(await readFile(configPaths().config, "utf8")).toContain("careful");
});

test("a saved workflow starts again", async () => {
  demo = await startDemo({ pace: 0, ask: false });
  expect(demo.backend.saveWorkflow()).rejects.toThrow("Nothing to save");
  demo.backend.send("add a double jump");
  await until(() => task("t3")?.state === "done", "first run");
  expect(await demo.backend.saveWorkflow()).toBe("double-jump-with-landing-dust");
  await demo.backend.startWorkflow("double-jump-with-landing-dust");
  expect(demo.backend.tasks().map((item) => item.id)).toEqual(["t1", "t2", "t3", "t4", "t5", "t6"]);
}, 10_000);

test("the demo leaves the user's own settings alone", async () => {
  const before = configPaths().config;
  demo = await startDemo({ pace: 0 });
  expect(configPaths().config).not.toBe(before);
  const { cwd } = demo;
  await demo.close();
  expect(configPaths().config).toBe(before);
  expect(stat(cwd)).rejects.toThrow();
  demo = await startDemo({ pace: 0 });
});
