import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { acceptTree, createTree, detectWorkspace, ignoredFiles, removeTree, saveTree, treeDiff } from "../../src/workspace.ts";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.toString().trim();
}

async function repo(prefix = "quietcrew-git-") {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  git(cwd, "init", "--quiet");
  git(cwd, "config", "user.name", "Test");
  git(cwd, "config", "user.email", "test@example.invalid");
  await writeFile(join(cwd, "file.txt"), "one\ntwo\nthree\nfour\nfive\nsix\nseven\n");
  git(cwd, "add", "-A");
  git(cwd, "commit", "--quiet", "-m", "initial");
  let next = 0;
  const task = async (from?: string[]) => {
    next += 1;
    return createTree(cwd, join(root, "state with spaces", `t${next}`), `quietcrew/run/t${next}`, from);
  };
  return { root, cwd, task };
}

const read = (cwd: string, file = "file.txt") => readFile(join(cwd, file), "utf8");

describe("task worktrees", () => {
  test("nothing changes before accept, then exactly the task is staged", async () => {
    const { cwd, task } = await repo("quiet crew paths ");
    const branch = git(cwd, "branch", "--show-current");
    const tree = await task();
    await writeFile(join(tree.path, "new.txt"), "new\n");
    await writeFile(join(tree.path, "blob.bin"), new Uint8Array([0, 1, 2, 255, 0]));
    expect(await saveTree(tree, "work")).toEqual({ files: 2, added: 1, removed: 0 });
    expect(await treeDiff(tree)).toContain("+new");
    expect(git(cwd, "status", "--porcelain")).toBe("");
    expect(await acceptTree(cwd, tree)).toEqual([]);
    expect(git(cwd, "diff", "--cached", "--name-only")).toBe("blob.bin\nnew.txt");
    expect(git(cwd, "branch", "--show-current")).toBe(branch);
    expect([...new Uint8Array(await Bun.file(join(cwd, "blob.bin")).arrayBuffer())]).toEqual([0, 1, 2, 255, 0]);
  });

  test("agents see uncommitted work, and accepting keeps it", async () => {
    const { cwd, task } = await repo();
    await writeFile(join(cwd, "file.txt"), (await read(cwd)).replace("one", "ONE"));
    const tree = await task();
    expect(await read(tree.path)).toStartWith("ONE");
    await writeFile(join(tree.path, "other.txt"), "other\n");
    await saveTree(tree, "work");
    expect(await acceptTree(cwd, tree)).toEqual([]);
    expect(await read(cwd)).toStartWith("ONE");
    expect(git(cwd, "diff", "--name-only")).toBe("file.txt");
    expect(git(cwd, "diff", "--cached", "--name-only")).toBe("other.txt");
  });

  test("parallel tasks are accepted one after another without committing in between", async () => {
    const { cwd, task } = await repo();
    const [one, two] = [await task(), await task()];
    await writeFile(join(one.path, "file.txt"), (await read(cwd)).replace("one", "ONE"));
    await writeFile(join(two.path, "file.txt"), (await read(cwd)).replace("seven", "SEVEN"));
    await saveTree(one, "one");
    await saveTree(two, "two");
    expect(await acceptTree(cwd, one)).toEqual([]);
    expect(await acceptTree(cwd, two)).toEqual([]);
    expect(await read(cwd)).toBe("ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n");
    // Work accepted earlier is visible to the next agent.
    expect(await read((await task()).path)).toContain("SEVEN");
  });

  test("a conflict goes back to the task and leaves the folder alone", async () => {
    const { cwd, task } = await repo();
    const [one, two] = [await task(), await task()];
    await writeFile(join(one.path, "file.txt"), "first\n");
    await writeFile(join(two.path, "file.txt"), "second\n");
    await saveTree(one, "one");
    await saveTree(two, "two");
    await acceptTree(cwd, one);
    const before = git(cwd, "status", "--porcelain");
    expect(await acceptTree(cwd, two)).toEqual(["file.txt"]);
    expect(await read(cwd)).toBe("first\n");
    expect(git(cwd, "status", "--porcelain")).toBe(before);
    expect(saveTree(two, "unresolved")).rejects.toThrow("Unresolved conflicts: file.txt");
    await writeFile(join(two.path, "file.txt"), "both\n");
    await saveTree(two, "resolved");
    expect(await treeDiff(two)).toContain("-first");
    expect(await acceptTree(cwd, two)).toEqual([]);
    expect(await read(cwd)).toBe("both\n");
  });

  test("unstaged edits in the same file are never overwritten", async () => {
    const { cwd, task } = await repo();
    const tree = await task();
    await writeFile(join(tree.path, "file.txt"), (await read(cwd)).replace("one", "ONE"));
    await saveTree(tree, "work");
    const mine = (await read(cwd)).replace("seven", "mine");
    await writeFile(join(cwd, "file.txt"), mine);
    expect(acceptTree(cwd, tree)).rejects.toThrow("unstaged edits in file.txt");
    await Bun.sleep(100);
    expect(await read(cwd)).toBe(mine);
    git(cwd, "add", "file.txt");
    expect(await acceptTree(cwd, tree)).toEqual([]);
    expect(await read(cwd)).toBe("ONE\ntwo\nthree\nfour\nfive\nsix\nmine\n");
  });

  test("an untracked file in the way is never overwritten", async () => {
    const { cwd, task } = await repo();
    const tree = await task();
    await writeFile(join(tree.path, "notes.txt"), "agent\n");
    await saveTree(tree, "work");
    await writeFile(join(cwd, "notes.txt"), "mine\n");
    expect(acceptTree(cwd, tree)).rejects.toThrow("Your folder was not changed");
    await Bun.sleep(100);
    expect(await read(cwd, "notes.txt")).toBe("mine\n");
  });

  test("a reviewer sees unaccepted work, and clashing work is reported", async () => {
    const { cwd, task } = await repo();
    const [one, two] = [await task(), await task()];
    await writeFile(join(one.path, "file.txt"), "first\n");
    await writeFile(join(two.path, "file.txt"), "second\n");
    await saveTree(one, "one");
    await saveTree(two, "two");
    expect(await read((await task([one.branch])).path)).toBe("first\n");
    expect(task([one.branch, two.branch])).rejects.toThrow("change the same lines");
  });

  test("works from a subfolder and with awkward git settings and hooks", async () => {
    const { cwd, task } = await repo();
    git(cwd, "config", "diff.noprefix", "true");
    git(cwd, "config", "color.ui", "always");
    await writeFile(join(cwd, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await mkdir(join(cwd, "sub"));
    const tree = await task();
    await writeFile(join(tree.path, "top.txt"), "top\n");
    await saveTree(tree, "work");
    expect(await acceptTree(join(cwd, "sub"), tree)).toEqual([]);
    expect(await read(cwd, "top.txt")).toBe("top\n");
  });

  test("work that git ignores is reported instead of vanishing", async () => {
    const { cwd, task } = await repo();
    await writeFile(join(cwd, ".gitignore"), "/secret/\n");
    git(cwd, "add", "-A");
    git(cwd, "commit", "--quiet", "-m", "ignore");
    const tree = await task();
    await mkdir(join(tree.path, "secret"));
    await writeFile(join(tree.path, "secret/a.txt"), "a\n");
    expect((await saveTree(tree, "work")).files).toBe(0);
    expect(await ignoredFiles(tree)).toEqual(["secret/"]);
  });

  test("an agent switching branches fails", async () => {
    const { task } = await repo();
    const tree = await task();
    git(tree.path, "checkout", "-q", "-b", "other");
    expect(saveTree(tree, "work")).rejects.toThrow("switched branches");
  });

  test("ordinary heading underlines are not conflict markers", async () => {
    const { task } = await repo();
    const tree = await task();
    await writeFile(join(tree.path, "doc.md"), "Heading\n=======\n");
    expect((await saveTree(tree, "work")).files).toBe(1);
  });

  test("removing a task deletes only Quietcrew's own branch", async () => {
    const { cwd, task } = await repo();
    git(cwd, "branch", "user-keep");
    const tree = await task();
    await removeTree(cwd, tree);
    expect(git(cwd, "branch", "--list")).toContain("user-keep");
    expect(git(cwd, "branch", "--list")).not.toContain("quietcrew/");
    expect(removeTree(cwd, { branch: "user-keep", path: tree.path })).rejects.toThrow("Refusing");
  });
});

describe("shared mode detection", () => {
  test("only folders git cannot copy are shared", async () => {
    const plain = await mkdtemp(join(tmpdir(), "quietcrew-shared-"));
    roots.push(plain);
    expect((await detectWorkspace(plain)).reason).toBe("not a git repo");
    git(plain, "init", "--quiet");
    expect((await detectWorkspace(plain)).reason).toBe("no commits");
    const { cwd } = await repo();
    await writeFile(join(cwd, ".gitmodules"), "");
    expect((await detectWorkspace(cwd)).reason).toBe("submodules present");
  });

  test("Unity and Unreal projects get worktrees and review", async () => {
    const { cwd } = await repo();
    await mkdir(join(cwd, "ProjectSettings"));
    await writeFile(join(cwd, "ProjectSettings/ProjectVersion.txt"), "m_EditorVersion: 6000\n");
    await writeFile(join(cwd, "Game.uproject"), "{}");
    expect((await detectWorkspace(cwd)).mode).toBe("worktree");
  });
});
