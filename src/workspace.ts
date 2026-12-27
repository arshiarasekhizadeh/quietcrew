import { copyFile, mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { StoredRun } from "./store.ts";
import { homedir } from "node:os";

export type WorkspaceMode = "worktree" | "shared";
export type WorkspaceDetection = { mode: WorkspaceMode; reason: string };
export type ProjectFiles = {
  link?: string[];
  copy?: string[];
  setup?: string[][];
  approveSetup?: (command: string[]) => Promise<boolean>;
};

export class WorkspaceConflictError extends Error {
  constructor(readonly files: string[]) {
    super(`Unresolved conflicts: ${files.join(", ")}`);
  }
}

type GitResult = { code: number; stdout: string; stderr: string };

async function git(cwd: string, args: string[], internal = true): Promise<GitResult> {
  const prefix = internal ? ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false"] : [];
  const child = Bun.spawn(["git", ...prefix, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout: stdout.trim(), stderr: stderr.trim() };
}

async function mustGit(cwd: string, args: string[]): Promise<string> {
  const result = await git(cwd, args);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr || result.stdout}`);
  return result.stdout;
}

export async function detectWorkspace(cwd: string): Promise<WorkspaceDetection> {
  const repository = await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (repository.code !== 0) return { mode: "shared", reason: "not a git repo" };
  if (existsSync(join(cwd, ".gitmodules"))) return { mode: "shared", reason: "submodules present" };
  if (existsSync(join(cwd, "ProjectSettings/ProjectVersion.txt"))) return { mode: "shared", reason: "Unity project" };
  if ((await readdir(cwd)).some((name) => name.endsWith(".uproject"))) return { mode: "shared", reason: "Unreal project" };
  const commit = await git(cwd, ["rev-parse", "--verify", "HEAD"]);
  if (commit.code !== 0) return { mode: "shared", reason: "no commits" };
  return { mode: "worktree", reason: "git repository" };
}

export class WorktreeRun {
  readonly mainBranch: string;
  readonly mainPath: string;
  readonly runRoot: string;
  readonly originalBranch: string;
  readonly originalCommit: string;
  readonly dirtyAtStart: boolean;
  private readonly taskBranches = new Map<string, string>();
  private readonly taskPaths = new Map<string, string>();
  private mergeQueue: Promise<void> = Promise.resolve();

  private constructor(readonly cwd: string, readonly runId: string, stateRoot: string) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9-]*$/.test(runId)) throw new Error("Invalid run id");
    this.mainBranch = `quietcrew/${runId}/main`;
    this.runRoot = join(stateRoot, runId);
    this.mainPath = join(this.runRoot, "main");
    this.originalBranch = "";
    this.originalCommit = "";
    this.dirtyAtStart = false;
  }

  static async create(cwd: string, runId: string, stateRoot = defaultWorktreeRoot()): Promise<WorktreeRun> {
    const run = new WorktreeRun(cwd, runId, stateRoot);
    (run.originalBranch as string) = await mustGit(cwd, ["branch", "--show-current"]);
    (run.originalCommit as string) = await mustGit(cwd, ["rev-parse", "HEAD"]);
    const dirty = await git(cwd, ["status", "--porcelain", "--untracked-files=no"]);
    (run.dirtyAtStart as boolean) = dirty.stdout.length > 0;
    await mkdir(run.runRoot, { recursive: true, mode: 0o700 });
    await mustGit(cwd, ["worktree", "add", "-b", run.mainBranch, run.mainPath, run.originalCommit]);
    await run.writeManifest();
    return run;
  }

  static open(stored: StoredRun): WorktreeRun {
    const stateRoot = dirname(dirname(stored.mainPath));
    const run = new WorktreeRun(stored.cwd, stored.id, stateRoot);
    (run.originalBranch as string) = stored.originalBranch;
    (run.originalCommit as string) = stored.originalCommit;
    (run.dirtyAtStart as boolean) = false;
    for (const task of stored.tasks) {
      run.taskBranches.set(task.id, task.branch);
      run.taskPaths.set(task.id, task.path);
    }
    return run;
  }

  async createTask(id: string, files: ProjectFiles = {}): Promise<string> {
    if (!/^t[0-9]+$/.test(id)) throw new Error("Invalid task id");
    if (this.taskPaths.has(id)) throw new Error(`Task ${id} already has a worktree`);
    const branch = `quietcrew/${this.runId}/${id}`;
    const path = join(this.runRoot, id);
    await mustGit(this.mainPath, ["worktree", "add", "-b", branch, path, this.mainBranch]);
    this.taskBranches.set(id, branch);
    this.taskPaths.set(id, path);
    await this.prepareFiles(path, files);
    await this.writeManifest();
    return path;
  }

  async finishRead(id: string): Promise<void> {
    this.taskPath(id);
  }

  async saveAttempt(id: string, attempt: number): Promise<void> {
    const path = this.taskPath(id);
    const branch = this.taskBranch(id);
    await mustGit(path, ["add", "-A"]);
    if ((await git(path, ["diff", "--cached", "--quiet"])).code !== 0) {
      await mustGit(path, ["commit", "-m", `quietcrew: partial ${id} attempt ${attempt}`]);
    }
    await mustGit(path, ["branch", "-f", `${branch}-attempt${attempt}`, branch]);
    await mustGit(path, ["reset", "--hard", this.mainBranch]);
    await mustGit(path, ["clean", "-fd"]);
  }

  async finishEdit(
    id: string,
    resolveConflict?: (cwd: string, files: string[]) => Promise<void>,
    signal?: AbortSignal,
  ): Promise<void> {
    const operation = this.mergeQueue.then(() => this.mergeTask(id, resolveConflict, signal));
    this.mergeQueue = operation.catch(() => undefined);
    return operation;
  }

  async apply(): Promise<void> {
    const dirty = await git(this.cwd, ["status", "--porcelain", "--untracked-files=no"]);
    if (dirty.stdout) throw new Error("Apply refused: tracked files have uncommitted changes");
    const branch = await mustGit(this.cwd, ["branch", "--show-current"]);
    if (branch !== this.originalBranch) throw new Error("Apply refused: the current branch changed during the run");
    const check = await git(this.cwd, ["merge-tree", "--write-tree", "HEAD", this.mainBranch]);
    if (check.code !== 0) {
      const candidates = (await git(this.cwd, ["diff", "--name-only", "HEAD...HEAD"])).stdout;
      const names = (await git(this.cwd, ["diff", "--name-only", this.originalCommit, this.mainBranch])).stdout.split("\n");
      const conflicts = names.filter((name) => check.stdout.includes(name) || check.stderr.includes(name));
      throw new WorkspaceConflictError(conflicts.length ? conflicts : candidates.split("\n").filter(Boolean));
    }
    const merged = await git(this.cwd, ["merge", "--squash", this.mainBranch], false);
    if (merged.code !== 0) {
      await git(this.cwd, ["reset", "--merge"], false);
      throw new Error(`Apply failed and was restored: ${merged.stderr || merged.stdout}`);
    }
  }

  async discard(confirmation: { confirmed: true }): Promise<void> {
    if (!confirmation.confirmed) throw new Error("Discard requires confirmation");
    for (const [id, path] of this.taskPaths) {
      await git(this.cwd, ["worktree", "remove", "--force", path]);
      const branch = this.taskBranches.get(id);
      if (branch?.startsWith(`quietcrew/${this.runId}/`)) await git(this.cwd, ["branch", "-D", branch]);
    }
    await git(this.cwd, ["worktree", "remove", "--force", this.mainPath]);
    if (this.mainBranch.startsWith("quietcrew/")) await git(this.cwd, ["branch", "-D", this.mainBranch]);
  }

  taskPath(id: string): string {
    const path = this.taskPaths.get(id);
    if (!path) throw new Error(`Unknown task worktree ${id}`);
    return path;
  }

  taskBranch(id: string): string {
    const branch = this.taskBranches.get(id);
    if (!branch) throw new Error(`Unknown task branch ${id}`);
    return branch;
  }

  private async mergeTask(
    id: string,
    resolveConflict?: (cwd: string, files: string[]) => Promise<void>,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    const path = this.taskPath(id);
    const branch = this.taskBranch(id);
    const residual = await git(path, ["grep", "--name-only", "-E", "^(<{7} |>{7} )"]);
    if (residual.stdout) throw new WorkspaceConflictError(residual.stdout.split("\n").filter(Boolean));
    signal?.throwIfAborted();
    if ((await mustGit(path, ["branch", "--show-current"])) !== branch) {
      throw new Error(`Task ${id} switched branches`);
    }
    await mustGit(path, ["add", "-A"]);
    const changed = await git(path, ["diff", "--cached", "--quiet"]);
    signal?.throwIfAborted();
    if (changed.code !== 0) await mustGit(path, ["commit", "-m", `quietcrew: ${id}`]);
    signal?.throwIfAborted();
    const beforeMerge = await mustGit(this.mainPath, ["rev-parse", "HEAD"]);
    const merged = await git(this.mainPath, ["merge", "--no-ff", branch]);
    if (signal?.aborted) {
      await mustGit(this.mainPath, ["reset", "--hard", beforeMerge]);
      throw new Error("Task stopped before merge");
    }
    if (merged.code === 0) return;

    signal?.throwIfAborted();
    await git(this.mainPath, ["merge", "--abort"]);
    signal?.throwIfAborted();
    await git(path, ["merge", this.mainBranch]);
    const files = await this.conflictFiles(path);
    if (!resolveConflict) throw new WorkspaceConflictError(files);
    signal?.throwIfAborted();
    await resolveConflict(path, files);
    signal?.throwIfAborted();
    await mustGit(path, ["add", "-A"]);
    const remaining = await this.conflictFiles(path);
    const markers: string[] = [];
    for (const file of remaining.length ? remaining : files) {
      const fullPath = join(path, file);
      if (!existsSync(fullPath)) continue;
      const content = await readFile(fullPath, "utf8");
      if (/^(?:<{7} |>{7} )/m.test(content)) markers.push(file);
    }
    if (remaining.length || markers.length) {
      throw new WorkspaceConflictError([...new Set([...remaining, ...markers])]);
    }
    const resolution = await git(path, ["diff", "--cached", "--quiet"]);
    const mergeHead = await git(path, ["rev-parse", "--verify", "MERGE_HEAD"]);
    signal?.throwIfAborted();
    if (resolution.code !== 0 || mergeHead.code === 0) {
      await mustGit(path, ["commit", "-m", `quietcrew: resolve ${id}`]);
    }
    signal?.throwIfAborted();
    const retry = await git(this.mainPath, ["merge", "--no-ff", branch]);
    if (signal?.aborted) {
      await mustGit(this.mainPath, ["reset", "--hard", beforeMerge]);
      throw new Error("Task stopped during conflict resolution");
    }
    if (retry.code !== 0) {
      await git(this.mainPath, ["merge", "--abort"]);
      throw new WorkspaceConflictError(await this.conflictFiles(this.mainPath));
    }
  }

  private async conflictFiles(cwd: string): Promise<string[]> {
    const result = await git(cwd, ["diff", "--name-only", "--diff-filter=U"]);
    return result.stdout.split("\n").filter(Boolean);
  }

  private async prepareFiles(path: string, files: ProjectFiles): Promise<void> {
    for (const name of files.link ?? []) {
      const source = safeProjectEntry(this.cwd, name);
      const destination = safeProjectEntry(path, name);
      await mkdir(resolve(destination, ".."), { recursive: true });
      await symlink(source, destination, "junction");
    }
    for (const name of files.copy ?? []) {
      const source = safeProjectEntry(this.cwd, name);
      const destination = safeProjectEntry(path, name);
      await mkdir(resolve(destination, ".."), { recursive: true });
      await copyFile(source, destination);
    }
    for (const command of files.setup ?? []) {
      if (!command.length) continue;
      if (files.approveSetup && !(await files.approveSetup(command))) {
        throw new Error("Setup command was not approved");
      }
      const result = Bun.spawn(command, { cwd: path, stdout: "pipe", stderr: "pipe" });
      if (await result.exited !== 0) throw new Error(`Setup command failed: ${await new Response(result.stderr).text()}`);
    }
  }

  private async writeManifest(): Promise<void> {
    const manifest = {
      runId: this.runId,
      cwd: this.cwd,
      originalBranch: this.originalBranch,
      originalCommit: this.originalCommit,
      mainBranch: this.mainBranch,
      mainPath: this.mainPath,
      tasks: Object.fromEntries([...this.taskPaths].map(([id, path]) => [id, { path, branch: this.taskBranches.get(id) }])),
    };
    await writeFile(join(this.runRoot, "run.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  }
}

function safeProjectEntry(cwd: string, name: string): string {
  if (isAbsolute(name) || name.split(/[\\/]/).includes("..")) throw new Error(`Unsafe project entry ${name}`);
  const path = resolve(cwd, name);
  if (path !== cwd && !path.startsWith(`${cwd}${sep}`)) throw new Error(`Project entry escapes the workspace: ${name}`);
  return path;
}

export function defaultWorktreeRoot(env = process.env): string {
  return join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "quietcrew", "worktrees");
}

export function sharedModeNotice(detection: WorkspaceDetection): string {
  return detection.mode === "shared" ? `works directly in your folder, no undo (${detection.reason})` : "";
}
