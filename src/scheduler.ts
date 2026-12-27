import type { ApprovedPlan, PlannedTask } from "./plan.ts";
import { taskPrompt } from "./plan.ts";
import { WorkspaceConflictError } from "./workspace.ts";

export type TaskState =
  | "waiting"
  | "running"
  | "done"
  | "failed"
  | "stopped"
  | "conflict"
  | "needs-you"
  | "blocked"
  | "skipped";

export type ScheduledTask = PlannedTask & {
  state: TaskState;
  result?: string;
  error?: string;
  reason?: "permission" | "limit" | "continue";
  attempt: number;
};

export type TaskRun = {
  task: ScheduledTask;
  prompt: string;
  signal: AbortSignal;
  previous: Array<{ id: string; text?: string; skipped?: boolean }>;
  attempt: number;
};

export type SchedulerOptions = {
  goal: string;
  agentInstructions: Record<string, string>;
  fallbacks?: Record<string, string>;
  maxParallel?: number;
  exclusiveWrites?: boolean;
  holdForRecovery?: boolean;
  run: (run: TaskRun) => Promise<string>;
  savePartial?: (task: ScheduledTask) => Promise<void>;
  onChange?: (tasks: ScheduledTask[]) => void;
};

export class LimitReachedError extends Error {}

export class Scheduler {
  readonly tasks: ScheduledTask[];
  private readonly options: SchedulerOptions;
  private readonly controllers = new Map<string, AbortController>();
  private running = false;
  private idleResolvers: Array<() => void> = [];

  constructor(plan: ApprovedPlan, options: SchedulerOptions) {
    this.tasks = plan.tasks.map((task) => ({ ...task, state: "waiting", attempt: 0 }));
    this.options = options;
  }

  async start(): Promise<void> {
    this.running = true;
    this.tick();
    await this.waitForIdle();
  }

  snapshot(): ScheduledTask[] {
    return this.tasks.map((task) => ({ ...task, after: [...task.after], use: [...task.use] }));
  }

  retry(id: string): void {
    const task = this.task(id);
    task.state = "waiting";
    task.error = undefined;
    task.reason = undefined;
    task.attempt += 1;
    for (const dependent of this.tasks) {
      if (dependent.state === "blocked" && this.dependsOn(dependent.id, id)) {
        dependent.state = "waiting";
      }
    }
    this.tick();
  }

  changeAgent(id: string, agent: string, instructions?: string): void {
    const task = this.task(id);
    task.agent = agent;
    if (instructions !== undefined) this.options.agentInstructions[agent] = instructions;
    this.retry(id);
  }

  skip(id: string): void {
    const task = this.task(id);
    this.controllers.get(id)?.abort();
    task.state = "skipped";
    task.error = undefined;
    task.reason = undefined;
    for (const dependent of this.tasks) {
      if (dependent.state === "blocked" && this.dependsOn(dependent.id, id)) {
        dependent.state = "waiting";
      }
    }
    this.tick();
  }

  stop(id?: string): void {
    for (const task of this.tasks) {
      if (id && task.id !== id) continue;
      if (["waiting", "running", "needs-you", "blocked", "failed", "conflict"].includes(task.state)) {
        task.state = "stopped";
        this.controllers.get(task.id)?.abort();
      }
    }
    this.tick();
  }

  needsYou(id: string, reason: "permission" | "limit" | "continue", message?: string): void {
    const task = this.task(id);
    if (task.state !== "running") return;
    task.state = "needs-you";
    task.reason = reason;
    task.error = message;
    this.emit();
  }

  resume(id: string): void {
    const task = this.task(id);
    if (task.state !== "needs-you") return;
    task.state = "waiting";
    task.reason = undefined;
    task.error = undefined;
    this.tick();
  }

  async fallback(id: string): Promise<void> {
    const task = this.task(id);
    if (task.state !== "needs-you" || task.reason !== "limit") {
      throw new Error("Fallback is only available after a limit is reached");
    }
    const agent = this.options.fallbacks?.[task.agent];
    if (!agent) throw new Error(`No fallback is registered for ${task.agent}`);
    await this.options.savePartial?.(task);
    task.agent = agent;
    task.model = undefined;
    task.effort = undefined;
    task.attempt += 1;
    task.state = "waiting";
    task.reason = undefined;
    task.error = undefined;
    this.tick();
  }

  async waitForIdle(): Promise<void> {
    if (this.isIdle()) return;
    await new Promise<void>((resolve) => this.idleResolvers.push(resolve));
  }

  fallbackFor(id: string): string | undefined {
    const task = this.task(id);
    return this.options.fallbacks?.[task.agent];
  }

  private tick(): void {
    if (!this.running) return;
    this.propagateBlocked();
    let started = true;
    while (started) {
      started = false;
      for (const task of this.tasks) {
        if (!this.canStart(task)) continue;
        this.startTask(task);
        started = true;
      }
    }
    this.emit();
    if (this.isIdle()) {
      for (const resolve of this.idleResolvers.splice(0)) resolve();
    }
  }

  private isIdle(): boolean {
    if (this.controllers.size > 0) return false;
    return this.tasks.every((task) => {
      if (["waiting", "running", "needs-you"].includes(task.state)) return false;
      if (this.options.holdForRecovery && ["failed", "conflict"].includes(task.state)) return false;
      return true;
    });
  }

  private canStart(task: ScheduledTask): boolean {
    if (task.state !== "waiting") return false;
    if (!task.after.every((id) => {
      const state = this.task(id).state;
      return state === "done" || state === "skipped";
    })) return false;
    const active = this.tasks.filter((candidate) => ["running", "needs-you"].includes(candidate.state));
    if (active.length >= (this.options.maxParallel ?? 3)) return false;
    if (this.options.exclusiveWrites) {
      const editing = active.some((candidate) => candidate.mode === "edit");
      if (editing) return false;
      if (task.mode === "edit" && active.length > 0) return false;
    }
    return true;
  }

  private startTask(task: ScheduledTask): void {
    task.state = "running";
    task.error = undefined;
    const controller = new AbortController();
    this.controllers.set(task.id, controller);
    const previous = task.after.map((id) => {
      const dependency = this.task(id);
      return { id, text: dependency.result, skipped: dependency.state === "skipped" };
    });
    const instructions = this.options.agentInstructions[task.agent] ?? "";
    const prompt = taskPrompt(task, instructions, this.options.goal, previous);
    void this.options.run({ task, prompt, signal: controller.signal, previous, attempt: task.attempt })
      .then((result) => {
        if (task.state !== "running") return;
        task.result = result;
        task.state = "done";
      })
      .catch((error: unknown) => {
        if (task.state !== "running") return;
        if (error instanceof LimitReachedError) {
          task.state = "needs-you";
          task.reason = "limit";
        } else if (controller.signal.aborted) {
          task.state = "stopped";
        } else if (error instanceof WorkspaceConflictError) {
          task.state = "conflict";
          task.error = `Unresolved conflicts: ${error.files.join(", ")}`;
        } else {
          task.state = "failed";
        }
        task.error = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        this.controllers.delete(task.id);
        this.tick();
      });
  }

  private propagateBlocked(): void {
    for (const task of this.tasks) {
      if (task.state !== "waiting") continue;
      if (task.after.some((id) => ["failed", "stopped", "conflict", "blocked"].includes(this.task(id).state))) {
        task.state = "blocked";
      }
    }
  }

  private dependsOn(id: string, ancestor: string): boolean {
    const task = this.task(id);
    if (task.after.includes(ancestor)) return true;
    return task.after.some((parent) => this.dependsOn(parent, ancestor));
  }

  private task(id: string): ScheduledTask {
    const task = this.tasks.find((candidate) => candidate.id === id);
    if (!task) throw new Error(`Unknown task ${id}`);
    return task;
  }

  private emit(): void {
    this.options.onChange?.(this.snapshot());
  }
}
