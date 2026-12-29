import { mkdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import type { Changes } from "./scheduler.ts";

export type WorkspaceMode = "worktree" | "shared";
export type WorkspaceDetection = { mode: WorkspaceMode; reason: string };

/** One task's private copy of the project. `base` is the commit its changes are measured from. */
export type TaskTree = { branch: string; path: string; base: string };

type GitResult = { code: number; stdout: string; stderr: string };

// User hooks, signing and diff settings must not change what Quietcrew records or applies.
const internalConfig = [
  "core.hooksPath=/dev/null", "commit.gpgsign=false", "diff.noprefix=false", "diff.mnemonicPrefix=false",
].flatMap((setting) => ["-c", setting]);

async function git(cwd: string, args: string[]): Promise<GitResult> {
  const child = Bun.spawn(["git", ...internalConfig, ...args], { cwd, stdout: "pipe", stderr: "pipe", env: process.env });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout: stdout.trim(), stderr: stderr.trim() };
}

async function mustGit(cwd: string, args: string[]): Promise<string> {
  const result = await git(cwd, args);
  if (result.code !== 0) throw new Error(`git ${args[0]}: ${result.stderr || result.stdout}`);
  return result.stdout;
}

export async function detectWorkspace(cwd: string): Promise<WorkspaceDetection> {
  const repository = await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (repository.code !== 0) return { mode: "shared", reason: "not a git repo" };
  if (existsSync(join(cwd, ".gitmodules"))) return { mode: "shared", reason: "submodules present" };
  const commit = await git(cwd, ["rev-parse", "--verify", "HEAD"]);
  if (commit.code !== 0) return { mode: "shared", reason: "no commits" };
  return { mode: "worktree", reason: "git repository" };
}

export async function currentBranch(cwd: string): Promise<string> {
  return (await git(cwd, ["branch", "--show-current"])).stdout;
}

/** A commit holding the user's tracked files exactly as they are now, uncommitted edits included. Changes nothing. */
export async function snapshot(cwd: string): Promise<string> {
  return await mustGit(cwd, ["stash", "create"]) || await mustGit(cwd, ["rev-parse", "HEAD"]);
}

/** Creates a task's worktree from the user's folder, or from the unaccepted work of the tasks it looks at. */
export async function createTree(cwd: string, path: string, branch: string, from: string[] = []): Promise<TaskTree> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await mustGit(cwd, ["worktree", "add", "--quiet", "-b", branch, path, from[0] ?? await snapshot(cwd)]);
  const tree = { branch, path, base: "" };
  for (const other of from.slice(1)) {
    if ((await git(path, ["merge", "--no-edit", other])).code !== 0) {
      await removeTree(cwd, tree);
      throw new Error("The tasks this one follows change the same lines. Accept one of them first, then retry.");
    }
  }
  tree.base = await mustGit(path, ["rev-parse", "HEAD"]);
  return tree;
}

/** Records the agent's work on its branch and counts what changed. */
export async function saveTree(tree: TaskTree, message: string): Promise<Changes> {
  if (await currentBranch(tree.path) !== tree.branch) throw new Error("The agent switched branches; its work was not recorded");
  await mustGit(tree.path, ["add", "-A"]);
  const markers = await git(tree.path, ["diff", "--cached", "--name-only", "-G", "^(<{7} |>{7} )"]);
  if (markers.stdout) {
    const files = await git(tree.path, ["grep", "--cached", "--name-only", "-E", "^(<{7} |>{7} )", "--", ...markers.stdout.split("\n").map((file) => `:(top,literal)${file}`)]);
    if (files.stdout) throw new Error(`Unresolved conflicts: ${files.stdout.split("\n").join(", ")}`);
  }
  if ((await git(tree.path, ["diff", "--cached", "--quiet"])).code !== 0) {
    await mustGit(tree.path, ["commit", "--quiet", "-m", message]);
  }
  const rows = (await mustGit(tree.path, ["diff", "--numstat", tree.base, "HEAD"])).split("\n").filter(Boolean);
  return rows.reduce<Changes>((total, row) => {
    const [added, removed] = row.split("\t").map((value) => Number(value) || 0);
    return { files: total.files + 1, added: total.added + (added ?? 0), removed: total.removed + (removed ?? 0) };
  }, { files: 0, added: 0, removed: 0 });
}

export async function treeDiff(tree: TaskTree): Promise<string> {
  return mustGit(tree.path, ["diff", "--no-ext-diff", "--no-textconv", "--no-color", tree.base, "HEAD"]);
}

/** Files the agent made that git ignores. They are never part of a task's changes. */
export async function ignoredFiles(tree: TaskTree): Promise<string[]> {
  return (await mustGit(tree.path, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory"])).split("\n").filter(Boolean);
}

/**
 * Adds one task's changes to the user's folder and stages them. All or nothing.
 * If the folder moved on, the changes are first replayed on top of it inside the task's worktree. Returned files
 * conflict: they are left there with markers for the agent, and the user's folder is untouched.
 */
export async function acceptTree(cwd: string, tree: TaskTree): Promise<string[]> {
  const root = await mustGit(cwd, ["rev-parse", "--show-toplevel"]);
  const now = await snapshot(root);
  if (await mustGit(root, ["rev-parse", `${now}^{tree}`]) !== await mustGit(root, ["rev-parse", `${tree.base}^{tree}`])) {
    const work = await mustGit(tree.path, ["commit-tree", "HEAD^{tree}", "-p", tree.base, "-m", "quietcrew: task"]);
    await mustGit(tree.path, ["reset", "--quiet", "--hard", now]);
    const replay = await git(tree.path, ["cherry-pick", "--no-commit", work]);
    if (replay.code !== 0) {
      const conflicts = (await git(tree.path, ["diff", "--name-only", "--diff-filter=U"])).stdout.split("\n").filter(Boolean);
      if (!conflicts.length) {
        await mustGit(tree.path, ["reset", "--quiet", "--hard", work]);
        throw new Error(`Could not update the task: ${replay.stderr || replay.stdout}`);
      }
      tree.base = now;
      return conflicts;
    }
    tree.base = now;
    if ((await git(tree.path, ["diff", "--cached", "--quiet"])).code !== 0) {
      await mustGit(tree.path, ["commit", "--quiet", "-m", "quietcrew: task"]);
    }
  }
  if ((await git(tree.path, ["diff", "--quiet", tree.base, "HEAD"])).code === 0) return [];
  const patch = `${tree.path}.${crypto.randomUUID()}.patch`;
  try {
    await mustGit(tree.path, ["diff", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", "--no-color", `--output=${patch}`, tree.base, "HEAD"]);
    const applied = await git(root, ["apply", "--index", "--whitespace=nowarn", patch]);
    if (applied.code !== 0) {
      const unstaged = [...applied.stderr.matchAll(/error: (.+): does not match index/g)].map((match) => match[1]);
      throw new Error(unstaged.length
        ? `You have unstaged edits in ${unstaged.join(", ")}. Stage them with git add, then accept again. Nothing was changed.`
        : `Your folder was not changed: ${applied.stderr || applied.stdout}`);
    }
  } finally {
    await rm(patch, { force: true });
  }
  return [];
}

/** Deletes a task's worktree and branch. Only ever touches Quietcrew's own branches. */
export async function removeTree(cwd: string, tree: Pick<TaskTree, "branch" | "path">): Promise<void> {
  if (!tree.branch.startsWith("quietcrew/")) throw new Error(`Refusing to delete ${tree.branch}`);
  await git(cwd, ["worktree", "remove", "--force", tree.path]);
  await git(cwd, ["branch", "-D", tree.branch]);
}

export function defaultWorktreeRoot(env = process.env): string {
  return join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "quietcrew", "worktrees");
}
