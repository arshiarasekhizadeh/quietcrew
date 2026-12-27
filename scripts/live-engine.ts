import { AcpSession } from "../src/acp.ts";
import { decidePermission } from "../src/permissions.ts";
import { Scheduler, LimitReachedError } from "../src/scheduler.ts";
import { providerCommand, adapterDirectory, providers, type ProviderName } from "../src/providers.ts";
import { WorktreeRun } from "../src/workspace.ts";
import type { ApprovedPlan } from "../src/plan.ts";
import type { RequestPermissionRequest, ToolCallUpdate } from "@agentclientprotocol/sdk";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const root = await mkdtemp(join(tmpdir(), "quietcrew-live-engine-"));
const cwd = join(root, "project");
const state = join(root, "state");
await mkdir(cwd, { recursive: true, mode: 0o700 });
git(cwd, "init", "--quiet");
git(cwd, "config", "user.name", "Quietcrew Probe");
git(cwd, "config", "user.email", "probe@example.invalid");
await writeFile(join(cwd, "README.md"), "Live engine probe\n");
git(cwd, "add", "-A");
git(cwd, "commit", "--quiet", "-m", "initial");
const originalBranch = git(cwd, "branch", "--show-current");
const selected: Partial<Record<ProviderName, { mode?: string; model?: string; effort?: string }>> = {};
const replies = new Map<string, string>();
const permissionLog = new Map<string, string[]>();
let run: WorktreeRun | undefined;
let error = "";
let reviewPassed = false;
let applyPassed = false;
const retries: string[] = [];

try {
  run = await WorktreeRun.create(cwd, "live", state);
  const plan: ApprovedPlan = {
    title: "Two isolated edits and review",
    tasks: [
      { id: "t1", title: "Claude edit", agent: "builder", mode: "edit", after: [], use: [], instructions: "Create claude.txt containing exactly claude and a newline. Use your file writing tool. Never use a terminal or shell." },
      { id: "t2", title: "OpenCode edit", agent: "scout", mode: "edit", after: [], use: [], instructions: "Create opencode.txt containing exactly opencode and a newline. Use your file writing tool. Never use a terminal or shell." },
      { id: "t3", title: "Codex review", agent: "reviewer", mode: "read", after: ["t1", "t2"], use: [], instructions: "Read claude.txt and opencode.txt. Reply exactly REVIEW_OK if both contain the expected text; otherwise reply REVIEW_FAILED. Do not edit or run commands." },
    ],
  };
  const scheduler = new Scheduler(plan, {
    goal: plan.title,
    maxParallel: 2,
    agentInstructions: {
      builder: "You are a careful coding agent.",
      scout: "You are a careful coding agent.",
      reviewer: "You are a read-only reviewer.",
    },
    run: async ({ task, prompt }) => {
      const provider: ProviderName = task.id === "t1" ? "claude" : task.id === "t2" ? "opencode" : "codex";
      const path = task.attempt === 0 ? await run!.createTask(task.id) : run!.taskPath(task.id);
      const session = await startSession(provider, path, task.id, task.mode);
      try {
        const response = await withTimeout(session.prompt(prompt), 90_000);
        if (response.stopReason !== "end_turn") throw new Error(`Unexpected stop reason ${response.stopReason}`);
        if (task.mode === "edit") {
          const expected = join(path, `${provider}.txt`);
          const content = await readFile(expected, "utf8");
          if (content !== `${provider === "codex" ? "codex" : provider}\n`) throw new Error(`${provider} produced unexpected file content`);
          await run!.finishEdit(task.id);
        } else {
          if (!replies.get(task.id)?.includes("REVIEW_OK") || replies.get(task.id)?.includes("REVIEW_FAILED")) {
            throw new Error(`Reviewer did not confirm both merged files; reply ${JSON.stringify((replies.get(task.id) ?? "").slice(0, 120))}`);
          }
          await run!.finishRead(task.id);
          reviewPassed = true;
        }
        return `${task.title} completed`;
      } finally {
        await session.dispose();
        await expectGroupExited(session.pid);
      }
    },
  });
  await scheduler.start();
  const retryTasks = scheduler.snapshot().filter((task) => task.mode === "edit" && task.state === "failed" && task.attempt === 0);
  for (const task of retryTasks) {
    retries.push(task.id);
    scheduler.retry(task.id);
  }
  if (retryTasks.length) await scheduler.waitForIdle();
  const reviewRetry = scheduler.snapshot().find((task) => task.id === "t3" && task.state === "failed" && task.attempt === 0);
  if (reviewRetry) {
    retries.push(reviewRetry.id);
    scheduler.retry(reviewRetry.id);
    await scheduler.waitForIdle();
  }
  const states = scheduler.snapshot().map((task) => `${task.id}:${task.state}`).join(", ");
  if (states !== "t1:done, t2:done, t3:done") {
    const details = scheduler.snapshot().map((task) => `${task.id}:${task.state}:${task.error ?? "no error"}; permissions ${(permissionLog.get(task.id) ?? []).join(",") || "none"}`).join("; ");
    throw new Error(`Unexpected task states ${details}`);
  }
  if (git(cwd, "branch", "--show-current") !== originalBranch) throw new Error("Original branch changed before Apply");
  if (git(cwd, "status", "--porcelain") !== "") throw new Error("Original index or files changed before Apply");
  await run.apply();
  const staged = git(cwd, "diff", "--cached", "--name-only").split("\n").sort();
  if (staged.join(",") !== "claude.txt,opencode.txt") throw new Error(`Unexpected staged files ${staged.join(",")}`);
  if (git(cwd, "branch", "--show-current") !== originalBranch) throw new Error("Apply changed the branch");
  applyPassed = true;
} catch (caught) {
  error = caught instanceof Error ? caught.message : String(caught);
} finally {
  if (run) await run.discard({ confirmed: true }).catch(() => undefined);
}

const passed = !error && reviewPassed && applyPassed;
await writeFile(
  "docs/engine.md",
  `# Engine verification\n\nM3 live run in a temporary Git repository. No local paths or transcripts are recorded.\n\n- Result: **${passed ? "PASS" : "FAIL"}**\n- Parallel edits: Claude and OpenCode, each in its own worktree\n- Review: Codex in a read-only worktree created from the merged run branch\n- Retries used: ${retries.join(", ") || "none"}\n- Before Apply: original branch, index and files unchanged\n- Apply: exactly claude.txt and opencode.txt staged\n- Processes: all agent process groups exited\n\n## Live settings\n\n${Object.entries(selected).map(([name, value]) => `- ${name}: mode ${value?.mode}; model ${value?.model}; effort ${value?.effort}`).join("\n")}\n\n${error ? `## Error\n\n${error.replaceAll(root, "<temp>").replaceAll(process.env.HOME ?? "", "~")}\n` : ""}`.trimEnd() + "\n",
);
await rm(root, { recursive: true, force: true });
console.log(passed ? "M3 live engine run passed" : `M3 live engine run failed: ${error}`);
if (!passed) process.exit(1);

async function startSession(provider: ProviderName, cwd: string, id: string, access: "read" | "edit"): Promise<AcpSession> {
  const { command, env } = providerCommand(provider, adapterDirectory(), cwd, access);
  const session = await AcpSession.start({
    command,
    cwd,
    env,
    stderrPath: join(root, `${id}-stderr.log`),
    onPermission: (request: RequestPermissionRequest, known: ToolCallUpdate | undefined) => {
      const choice = decidePermission(request, known, {
        agent: id,
        access,
        workspace: cwd,
      });
      const kind = request.toolCall.kind ?? known?.kind ?? "missing";
      const log = permissionLog.get(id) ?? [];
      log.push(`${kind}:${choice}`);
      permissionLog.set(id, log);
      return choice === "allow" ? "allow" : "deny";
    },
    onUpdate: ({ update }) => {
      if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
        replies.set(id, `${replies.get(id) ?? ""}${update.content.text}`);
      }
    },
  });
  replies.set(id, "");
  await session.listOptions();
  await session.newSession();
  const current = session.selectedConfig;
  await session.configure({
    mode: provider === "codex" && access === "read" ? "read-only" : providers[provider].requiredMode,
    model: current.model,
    effort: current.effort,
    skipModeSet: providers[provider].skipModeSet,
  });
  selected[provider] = session.selectedConfig;
  return session;
}

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

async function expectGroupExited(pid: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      process.kill(-pid, 0);
      await Bun.sleep(10);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw error;
    }
  }
  throw new Error("Agent process group remains");
}

async function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Live prompt timed out")), milliseconds)),
  ]);
}
