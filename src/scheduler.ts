import type { PlannedTask } from "./plan.ts";

export type TaskState =
  | "waiting"
  | "blocked"
  | "running"
  | "review"
  | "accepted"
  | "done"
  | "failed"
  | "limit"
  | "stopped"
  | "rejected";

export type Changes = { files: number; added: number; removed: number };
export type CrewTask = PlannedTask & {
  state: TaskState;
  result?: string;
  error?: string;
  changes?: Changes;
  startedAt?: number;
  finishedAt?: number;
};
export type TaskOutcome = { state: "review" | "done"; result: string; changes?: Changes };

export type SchedulerOptions = {
  maxParallel?: number;
  /** Shared folders allow one writer and no readers beside it. */
  exclusiveWrites?: () => boolean;
  run: (task: CrewTask, signal: AbortSignal) => Promise<TaskOutcome>;
  /** Ends the current agent turn so a new message can be delivered. */
  interrupt?: (task: CrewTask) => void;
  onChange?: () => void;
  onSettled?: (task: CrewTask) => void;
};

export class LimitReachedError extends Error {}

const finished: TaskState[] = ["accepted", "rejected"];

export class Scheduler {
  readonly tasks: CrewTask[] = [];
  private readonly controllers = new Map<string, AbortController>();
  private readonly inbox = new Map<string, string[]>();
  private nextId = 1;

  constructor(private readonly options: SchedulerOptions) {}

  /** Adds tasks to the live board. Ids already in use are renumbered, together with the links between the new tasks. */
  add(planned: Array<PlannedTask & Partial<CrewTask>>): CrewTask[] {
    const used = new Set(this.tasks.map((task) => task.id));
    const reserved = new Set(planned.map((task) => task.id));
    const ids = new Map(planned.map((task) => {
      if (!used.has(task.id)) return [task.id, task.id];
      while (used.has(`t${this.nextId}`) || reserved.has(`t${this.nextId}`)) this.nextId += 1;
      return [task.id, `t${this.nextId++}`];
    }));
    const added = planned.map((task): CrewTask => ({
      state: "waiting",
      ...task,
      id: ids.get(task.id)!,
      after: task.after.map((id) => ids.get(id) ?? id),
    }));
    this.tasks.push(...added);
    this.tick();
    return added;
  }

  /** Empties the board. Only for when nothing is running. */
  clear(): void {
    this.tasks.length = 0;
    this.inbox.clear();
    this.nextId = 1;
  }

  get(id: string): CrewTask {
    const task = this.tasks.find((candidate) => candidate.id === id);
    if (!task) throw new Error(`Unknown task ${id}`);
    return task;
  }

  /** Delivers text to an agent: now if it is working, otherwise by waking the task up again. */
  message(id: string, text: string): void {
    const task = this.get(id);
    if (finished.includes(task.state)) throw new Error(`${id} is ${task.state}. Ask the lead, or type @${task.agent} to start a new task.`);
    this.inbox.set(id, [...this.inbox.get(id) ?? [], text]);
    if (task.state === "running") this.options.interrupt?.(task);
    else if (!["waiting", "blocked"].includes(task.state)) this.queue(task);
  }

  takeMessages(id: string): string[] {
    const messages = this.inbox.get(id) ?? [];
    this.inbox.delete(id);
    return messages;
  }

  /** Runs a failed or stopped task again; a blocked task starts without the results it was waiting for. */
  retry(id: string): void {
    const task = this.get(id);
    if (!["failed", "limit", "stopped", "blocked"].includes(task.state)) throw new Error(`${id} is ${task.state}`);
    task.after = task.after.filter((dependency) => this.satisfied(task, dependency));
    this.queue(task);
  }

  stop(id?: string): void {
    for (const task of this.tasks) {
      if (id && task.id !== id) continue;
      if (!["waiting", "blocked", "running"].includes(task.state)) continue;
      task.state = "stopped";
      task.finishedAt = Date.now();
      this.controllers.get(task.id)?.abort();
    }
    this.tick();
  }

  /** Records the user's decision on a reviewed task. */
  settle(id: string, state: "accepted" | "rejected"): void {
    this.get(id).state = state;
    this.inbox.delete(id);
    this.tick();
  }

  /** Waits until aborted agent turns have really ended. */
  async drained(): Promise<void> {
    while (this.controllers.size) await Bun.sleep(10);
  }

  private queue(task: CrewTask): void {
    task.state = "waiting";
    task.error = undefined;
    this.tick();
  }

  private satisfied(task: CrewTask, dependency: string): boolean {
    const state = this.tasks.find((candidate) => candidate.id === dependency)?.state;
    return state === "done" || state === "accepted" || (state === "review" && task.mode === "read");
  }

  private tick(): void {
    for (const task of this.tasks) {
      if (task.state !== "waiting" && task.state !== "blocked") continue;
      const stuck = task.after.some((id) => {
        const state = this.tasks.find((candidate) => candidate.id === id)?.state;
        return !state || ["failed", "limit", "stopped", "rejected", "blocked"].includes(state);
      });
      task.state = stuck ? "blocked" : "waiting";
    }
    for (const task of this.tasks) if (this.canStart(task)) this.startTask(task);
    this.options.onChange?.();
  }

  private canStart(task: CrewTask): boolean {
    // A stopped turn may still be winding down; never run the same task twice.
    if (task.state !== "waiting" || this.controllers.has(task.id)) return false;
    if (!task.after.every((id) => this.satisfied(task, id))) return false;
    const active = this.tasks.filter((candidate) => this.controllers.has(candidate.id));
    if (active.length >= (this.options.maxParallel ?? 3)) return false;
    if (this.options.exclusiveWrites?.()) {
      if (active.some((candidate) => candidate.mode === "edit")) return false;
      if (task.mode === "edit" && active.length > 0) return false;
    }
    return true;
  }

  private startTask(task: CrewTask): void {
    const controller = new AbortController();
    this.controllers.set(task.id, controller);
    task.state = "running";
    task.startedAt = Date.now();
    task.finishedAt = undefined;
    void this.options.run(task, controller.signal)
      .then((outcome) => {
        if (task.state !== "running") return;
        Object.assign(task, outcome);
      })
      .catch((error: unknown) => {
        if (task.state !== "running") return;
        task.state = error instanceof LimitReachedError ? "limit" : "failed";
        task.error = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        this.controllers.delete(task.id);
        task.finishedAt = Date.now();
        // A message that arrived while the turn was closing still has to be answered.
        if (this.inbox.has(task.id) && ["review", "done"].includes(task.state)) task.state = "waiting";
        this.tick();
        if (!["waiting", "running"].includes(task.state)) this.options.onSettled?.(task);
      });
  }
}
