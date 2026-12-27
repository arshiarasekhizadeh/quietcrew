import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { detectWorkspace, WorkspaceConflictError, WorktreeRun } from "../../src/workspace.ts";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.toString().trim();
}

async function repo(prefix = "quietcrew-git-"): Promise<{ cwd: string; state: string }> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  const cwd = join(root, "project");
  const state = join(root, "state");
  await mkdir(cwd, { recursive: true });
  git(cwd, "init", "--quiet");
  git(cwd, "config", "user.name", "Test");
  git(cwd, "config", "user.email", "test@example.invalid");
  await writeFile(join(cwd, "file.txt"), "base\n");
  git(cwd, "add", "-A");
  git(cwd, "commit", "--quiet", "-m", "initial");
  return { cwd, state };
}

async function change(path: string, content: string): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, content);
}

describe("worktrees", () => {
  test("uses distinct main/task branches for every task and parallel merges are serialized", async () => {
    const { cwd, state } = await repo();
    const run = await WorktreeRun.create(cwd, "run1", state);
    expect(run.mainBranch).toBe("quietcrew/run1/main");
    const one = await run.createTask("t1");
    const two = await run.createTask("t2");
    await change(join(one, "one.txt"), "one\n");
    await change(join(two, "two.txt"), "two\n");
    await Promise.all([run.finishEdit("t1"), run.finishEdit("t2")]);
    expect(await readFile(join(run.mainPath, "one.txt"), "utf8")).toBe("one\n");
    expect(await readFile(join(run.mainPath, "two.txt"), "utf8")).toBe("two\n");
    expect(git(cwd, "branch", "--list", "quietcrew/run1*")).toContain("quietcrew/run1/t1");
  });

  test("a conflict can be resolved once by the same task workspace", async () => {
    const { cwd, state } = await repo();
    const run = await WorktreeRun.create(cwd, "resolve", state);
    const one = await run.createTask("t1");
    const two = await run.createTask("t2");
    await change(join(one, "file.txt"), "one\n");
    await change(join(two, "file.txt"), "two\n");
    await run.finishEdit("t1");
    await run.finishEdit("t2", async (path, files) => {
      expect(files).toEqual(["file.txt"]);
      await writeFile(join(path, "file.txt"), "resolved\n");
    });
    expect(await readFile(join(run.mainPath, "file.txt"), "utf8")).toBe("resolved\n");
  });

  test("an unresolved conflict fails with file names", async () => {
    const { cwd, state } = await repo();
    const run = await WorktreeRun.create(cwd, "conflict", state);
    const one = await run.createTask("t1");
    const two = await run.createTask("t2");
    await change(join(one, "file.txt"), "one\n");
    await change(join(two, "file.txt"), "two\n");
    await run.finishEdit("t1");
    expect(run.finishEdit("t2", async () => undefined)).rejects.toThrow(WorkspaceConflictError);
  });

  test("retry cannot commit conflict markers", async () => {
    const { cwd, state } = await repo();
    const run = await WorktreeRun.create(cwd, "marker-retry", state);
    const one = await run.createTask("t1");
    const two = await run.createTask("t2");
    await change(join(one, "file.txt"), "one\n");
    await change(join(two, "file.txt"), "two\n");
    await run.finishEdit("t1");
    await expect(run.finishEdit("t2", async () => undefined)).rejects.toThrow(WorkspaceConflictError);
    await expect(run.finishEdit("t2", async () => undefined)).rejects.toThrow(WorkspaceConflictError);
    expect(git(run.mainPath, "log", "-1", "--pretty=%s")).not.toContain("resolve t2");
  });

  test("an abort queued behind another merge does not merge the task", async () => {
    const { cwd, state } = await repo();
    const run = await WorktreeRun.create(cwd, "abort-merge", state);
    const path = await run.createTask("t1");
    await change(join(path, "aborted.txt"), "do not merge\n");
    const controller = new AbortController();
    controller.abort();
    await expect(run.finishEdit("t1", undefined, controller.signal)).rejects.toThrow();
    expect(await Bun.file(join(run.mainPath, "aborted.txt")).exists()).toBe(false);
  });

  test("ordinary heading underlines are not treated as conflict markers", async () => {
    const { cwd, state } = await repo();
    await change(join(cwd, "file.txt"), "Heading\n=======\nbase\n");
    git(cwd, "add", "file.txt");
    git(cwd, "commit", "--quiet", "-m", "heading");
    const run = await WorktreeRun.create(cwd, "heading", state);
    const path = await run.createTask("t1");
    await change(join(path, "other.txt"), "ok\n");
    await run.finishEdit("t1");
    expect(await Bun.file(join(run.mainPath, "other.txt")).exists()).toBe(true);
  });

  test("keeping the task version creates a merge resolution commit", async () => {
    const { cwd, state } = await repo();
    const run = await WorktreeRun.create(cwd, "keep-version", state);
    const one = await run.createTask("t1");
    const two = await run.createTask("t2");
    await change(join(one, "file.txt"), "one\n");
    await change(join(two, "file.txt"), "two\n");
    await run.finishEdit("t1");
    await run.finishEdit("t2", async (path) => {
      await writeFile(join(path, "file.txt"), "two\n");
    });
    expect(await readFile(join(run.mainPath, "file.txt"), "utf8")).toBe("two\n");
    expect(git(two, "log", "-1", "--pretty=%s")).toContain("resolve t2");
  });

  test("stopping during conflict resolution does not merge", async () => {
    const { cwd, state } = await repo();
    const run = await WorktreeRun.create(cwd, "stop-resolution", state);
    const one = await run.createTask("t1");
    const two = await run.createTask("t2");
    await change(join(one, "file.txt"), "one\n");
    await change(join(two, "file.txt"), "two\n");
    await run.finishEdit("t1");
    const controller = new AbortController();
    await expect(run.finishEdit("t2", async () => {
      controller.abort();
    }, controller.signal)).rejects.toThrow();
    expect(await readFile(join(run.mainPath, "file.txt"), "utf8")).toBe("one\n");
  });

  test("an agent switching branches fails", async () => {
    const { cwd, state } = await repo();
    const run = await WorktreeRun.create(cwd, "branch", state);
    const path = await run.createTask("t1");
    git(path, "checkout", "-q", "-b", "other");
    expect(run.finishEdit("t1")).rejects.toThrow("switched branches");
  });

  test("no changes and failing repository hooks do not block internal merges", async () => {
    const { cwd, state } = await repo();
    await writeFile(join(cwd, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await writeFile(join(cwd, ".git/hooks/pre-merge-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const run = await WorktreeRun.create(cwd, "hooks", state);
    await run.createTask("t1");
    await run.finishEdit("t1");
    expect(await readFile(join(run.mainPath, "file.txt"), "utf8")).toBe("base\n");
  });

  test("uncommitted work is warned about and absent from task worktrees", async () => {
    const { cwd, state } = await repo();
    await writeFile(join(cwd, "file.txt"), "uncommitted\n");
    const run = await WorktreeRun.create(cwd, "dirty-start", state);
    const path = await run.createTask("t1");
    expect(run.dirtyAtStart).toBe(true);
    expect(await readFile(join(path, "file.txt"), "utf8")).toBe("base\n");
  });

  test("Apply refuses a dirty tracked tree", async () => {
    const { cwd, state } = await repo();
    const run = await WorktreeRun.create(cwd, "dirty-apply", state);
    await writeFile(join(cwd, "file.txt"), "dirty\n");
    expect(run.apply()).rejects.toThrow("uncommitted changes");
  });

  test("Apply refuses after the user changes branches", async () => {
    const { cwd, state } = await repo();
    const run = await WorktreeRun.create(cwd, "other-branch", state);
    git(cwd, "checkout", "-q", "-b", "user-branch");
    expect(run.apply()).rejects.toThrow("current branch changed");
  });

  test("Apply detects conflicts without changing the user's file", async () => {
    const { cwd, state } = await repo();
    const run = await WorktreeRun.create(cwd, "apply-conflict", state);
    const task = await run.createTask("t1");
    await change(join(task, "file.txt"), "agent\n");
    await run.finishEdit("t1");
    await writeFile(join(cwd, "file.txt"), "user\n");
    git(cwd, "add", "file.txt");
    git(cwd, "commit", "--quiet", "-m", "user change");
    expect(run.apply()).rejects.toThrow(WorkspaceConflictError);
    expect(await readFile(join(cwd, "file.txt"), "utf8")).toBe("user\n");
    expect(git(cwd, "diff", "--cached", "--name-only")).toBe("");
  });

  test("nothing changes before Apply, then exactly the result is staged", async () => {
    const { cwd, state } = await repo("quiet crew paths ");
    const run = await WorktreeRun.create(cwd, "apply", join(state, "with spaces"));
    const branch = git(cwd, "branch", "--show-current");
    const task = await run.createTask("t1");
    await change(join(task, "feature.txt"), "feature\n");
    await run.finishEdit("t1");
    expect(git(cwd, "branch", "--show-current")).toBe(branch);
    expect(git(cwd, "status", "--porcelain")).toBe("");
    await run.apply();
    expect(git(cwd, "branch", "--show-current")).toBe(branch);
    expect(git(cwd, "diff", "--cached", "--name-only")).toBe("feature.txt");
    expect(await readFile(join(cwd, "feature.txt"), "utf8")).toBe("feature\n");
  });

  test("confirmed discard removes only recorded Quietcrew branches", async () => {
    const { cwd, state } = await repo();
    git(cwd, "branch", "user-keep");
    const run = await WorktreeRun.create(cwd, "discard", state);
    await run.createTask("t1");
    await run.discard({ confirmed: true });
    const branches = git(cwd, "branch", "--list");
    expect(branches).toContain("user-keep");
    expect(branches).not.toContain("quietcrew/discard");
  });
});

describe("shared mode detection", () => {
  test("detects every shared-mode case", async () => {
    const plain = await mkdtemp(join(tmpdir(), "quietcrew-shared-"));
    roots.push(plain);
    expect((await detectWorkspace(plain)).reason).toBe("not a git repo");
    git(plain, "init", "--quiet");
    expect((await detectWorkspace(plain)).reason).toBe("no commits");

    for (const [file, reason] of [[".gitmodules", "submodules present"], ["ProjectSettings/ProjectVersion.txt", "Unity project"], ["Game.uproject", "Unreal project"]] as const) {
      const { cwd } = await repo();
      await change(join(cwd, file), "fixture\n");
      expect((await detectWorkspace(cwd)).reason).toBe(reason);
    }
  });
});
