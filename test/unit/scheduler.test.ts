import { describe, expect, test } from "bun:test";
import { LimitReachedError, Scheduler, type TaskRun } from "../../src/scheduler.ts";
import type { ApprovedPlan } from "../../src/plan.ts";

function plan(count = 2): ApprovedPlan {
  return {
    title: "Test",
    tasks: Array.from({ length: count }, (_, index) => ({
      id: `t${index + 1}`,
      title: `Task ${index + 1}`,
      agent: index % 2 ? "reviewer" : "builder",
      mode: index % 2 ? "read" as const : "edit" as const,
      after: index ? [`t${index}`] : [],
      use: [],
      instructions: `Do ${index + 1}`,
    })),
  };
}

const options = {
  goal: "Goal",
  agentInstructions: { builder: "Build", reviewer: "Review" },
};

describe("scheduler", () => {
  test("runs in dependency order and passes earlier results", async () => {
    const events: string[] = [];
    const scheduler = new Scheduler(plan(), {
      ...options,
      run: async ({ task, previous }) => {
        events.push(`start:${task.id}`);
        if (task.id === "t2") expect(previous[0]?.text).toBe("one");
        await Bun.sleep(5);
        events.push(`end:${task.id}`);
        return task.id === "t1" ? "one" : "two";
      },
    });
    await scheduler.start();
    expect(events).toEqual(["start:t1", "end:t1", "start:t2", "end:t2"]);
    expect(scheduler.snapshot().every((task) => task.state === "done")).toBe(true);
  });

  test("honours the parallel limit including needs-you tasks", async () => {
    const parallel = {
      title: "Parallel",
      tasks: Array.from({ length: 5 }, (_, index) => ({ ...plan(1).tasks[0]!, id: `t${index + 1}`, after: [] })),
    };
    let active = 0;
    let peak = 0;
    let needsPermission = true;
    const scheduler = new Scheduler(parallel, {
      ...options,
      maxParallel: 2,
      run: async ({ task }) => {
        active += 1;
        peak = Math.max(peak, scheduler.snapshot().filter((item) => ["running", "needs-you"].includes(item.state)).length);
        if (task.id === "t1" && needsPermission) {
          needsPermission = false;
          scheduler.needsYou(task.id, "permission");
        } else await Bun.sleep(10);
        active -= 1;
        return task.id;
      },
    });
    const started = scheduler.start();
    for (let attempt = 0; attempt < 100 && scheduler.snapshot().filter((task) => task.state === "done").length < 3; attempt += 1) {
      await Bun.sleep(5);
    }
    expect(peak).toBe(2);
    expect(scheduler.snapshot().filter((task) => task.state === "done")).toHaveLength(3);
    scheduler.resume("t1");
    await started;
    expect(peak).toBeLessThanOrEqual(2);
  });

  test("failure blocks dependents and retry unblocks them", async () => {
    let attempts = 0;
    const scheduler = new Scheduler(plan(), {
      ...options,
      run: async ({ task }) => {
        if (task.id === "t1" && attempts++ === 0) throw new Error("boom");
        return "ok";
      },
    });
    await scheduler.start();
    expect(scheduler.snapshot().map((task) => task.state)).toEqual(["failed", "blocked"]);
    scheduler.retry("t1");
    await scheduler.waitForIdle();
    expect(scheduler.snapshot().map((task) => task.state)).toEqual(["done", "done"]);
  });

  test("skip unblocks dependents with a missing-result marker", async () => {
    const scheduler = new Scheduler(plan(), {
      ...options,
      run: async ({ task, previous }) => {
        if (task.id === "t1") throw new Error("unavailable");
        expect(previous[0]?.skipped).toBe(true);
        return "reviewed without result";
      },
    });
    await scheduler.start();
    scheduler.skip("t1");
    await scheduler.waitForIdle();
    expect(scheduler.snapshot().map((task) => task.state)).toEqual(["skipped", "done"]);
  });

  test("stop aborts the selected task and blocks its dependents", async () => {
    const scheduler = new Scheduler(plan(), {
      ...options,
      run: ({ signal }: TaskRun) => new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
    });
    const started = scheduler.start();
    await Bun.sleep(5);
    scheduler.stop("t1");
    await started;
    expect(scheduler.snapshot().map((task) => task.state)).toEqual(["stopped", "blocked"]);
  });

  test("limit fallback saves partial work and changes agent", async () => {
    const agents: string[] = [];
    let saved = 0;
    const scheduler = new Scheduler(plan(1), {
      ...options,
      fallbacks: { builder: "reviewer" },
      savePartial: async () => { saved += 1; },
      run: async ({ task, attempt }) => {
        agents.push(task.agent);
        if (attempt === 0) throw new LimitReachedError("limit");
        return "fallback done";
      },
    });
    const started = scheduler.start();
    await Bun.sleep(5);
    await scheduler.fallback("t1");
    await started;
    expect(saved).toBe(1);
    expect(agents).toEqual(["builder", "reviewer"]);
    expect(scheduler.snapshot()[0]?.state).toBe("done");
  });

  test("recovery holds the run open and fallback clears overrides", async () => {
    let finished = false;
    const planned = plan(1);
    planned.tasks[0]!.model = "missing-on-fallback";
    planned.tasks[0]!.effort = "extreme";
    const scheduler = new Scheduler(planned, {
      ...options,
      holdForRecovery: true,
      fallbacks: { builder: "reviewer" },
      run: async ({ attempt }) => {
        if (attempt === 0) throw new Error("failed");
        return "recovered";
      },
    });
    const started = scheduler.start().then(() => { finished = true; });
    await Bun.sleep(20);
    expect(finished).toBe(false);
    expect(scheduler.snapshot()[0]?.state).toBe("failed");
    scheduler.retry("t1");
    await started;
    expect(finished).toBe(true);

    const limited = new Scheduler(planned, {
      ...options,
      holdForRecovery: true,
      fallbacks: { builder: "reviewer" },
      run: async ({ attempt }) => {
        if (attempt === 0) throw new LimitReachedError("limit");
        return "fallback";
      },
    });
    const limitedStart = limited.start();
    await Bun.sleep(10);
    expect(limited.fallbackFor("t1")).toBe("reviewer");
    await limited.fallback("t1");
    expect(limited.snapshot()[0]?.model).toBeUndefined();
    expect(limited.snapshot()[0]?.effort).toBeUndefined();
    await limitedStart;
  });

  test("stop waits for task promises to settle before another run can start", async () => {
    let release: () => void = () => undefined;
    const scheduler = new Scheduler(plan(1), {
      ...options,
      run: ({ signal }) => new Promise<string>((resolve) => {
        release = () => resolve("stopped late");
        signal.addEventListener("abort", () => undefined);
      }),
    });
    const started = scheduler.start();
    await Bun.sleep(5);
    scheduler.stop();
    let finished = false;
    void started.then(() => { finished = true; });
    await Bun.sleep(10);
    expect(finished).toBe(false);
    release();
    await started;
    expect(finished).toBe(true);
  });

  test("shared mode permits only one writer and no reader during it", async () => {
    const tasks = [
      { ...plan(1).tasks[0]!, id: "t1", mode: "edit" as const },
      { ...plan(1).tasks[0]!, id: "t2", mode: "read" as const },
      { ...plan(1).tasks[0]!, id: "t3", mode: "edit" as const },
    ];
    let active = 0;
    let overlap = false;
    const scheduler = new Scheduler({ title: "Shared", tasks }, {
      ...options,
      exclusiveWrites: true,
      run: async ({ task }) => {
        if (active > 0 && task.mode === "edit") overlap = true;
        active += 1;
        await Bun.sleep(5);
        active -= 1;
        return "ok";
      },
    });
    await scheduler.start();
    expect(overlap).toBe(false);
    expect(scheduler.snapshot().every((task) => task.state === "done")).toBe(true);
  });
});
