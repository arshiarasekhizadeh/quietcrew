import { describe, expect, test } from "bun:test";
import { LimitReachedError, Scheduler, type CrewTask, type TaskOutcome } from "../../src/scheduler.ts";
import type { PlannedTask } from "../../src/plan.ts";

const task = (id: string, extra: Partial<PlannedTask> = {}): PlannedTask => ({
  id, title: id, agent: "builder", mode: "edit", after: [], use: [], instructions: "Do it", ...extra,
});
const states = (scheduler: Scheduler) => scheduler.tasks.map((item) => item.state);
const outcome = (item: CrewTask): TaskOutcome => ({ state: item.mode === "edit" ? "review" : "done", result: item.id });

/** Every task runs until the test releases it. */
function manual(options: Partial<ConstructorParameters<typeof Scheduler>[0]> = {}) {
  const open = new Map<string, { finish(): void; fail(error: Error): void }>();
  const scheduler = new Scheduler({
    run: (item, signal) => new Promise((resolve, reject) => {
      open.set(item.id, { finish: () => resolve(outcome(item)), fail: reject });
      signal.addEventListener("abort", () => reject(new Error("aborted")));
    }),
    ...options,
  });
  return { scheduler, finish: async (id: string) => { open.get(id)!.finish(); await Bun.sleep(1); }, fail: async (id: string, error: Error) => { open.get(id)!.fail(error); await Bun.sleep(1); } };
}

describe("live scheduler", () => {
  test("a reviewer starts on unaccepted work; an edit waits for acceptance", async () => {
    const { scheduler, finish } = manual();
    scheduler.add([task("t1"), task("t2", { mode: "read", after: ["t1"] }), task("t3", { after: ["t1"] })]);
    expect(states(scheduler)).toEqual(["running", "waiting", "waiting"]);
    await finish("t1");
    expect(states(scheduler)).toEqual(["review", "running", "waiting"]);
    scheduler.settle("t1", "accepted");
    expect(states(scheduler)).toEqual(["accepted", "running", "running"]);
  });

  test("new work joins a running board and reused ids are renumbered with their links", async () => {
    const { scheduler } = manual();
    scheduler.add([task("t1")]);
    const added = scheduler.add([task("t1", { mode: "read" }), task("t2", { mode: "read", after: ["t1"] })]);
    expect(added.map((item) => item.id)).toEqual(["t3", "t2"]);
    expect(added[1]!.after).toEqual(["t3"]);
    expect(scheduler.add([task("t9", { after: ["t1"] })])[0]!.after).toEqual(["t1"]);
  });

  test("limits parallel work and frees the slot of a task waiting for review", async () => {
    const { scheduler, finish } = manual({ maxParallel: 1 });
    scheduler.add([task("t1"), task("t2")]);
    expect(states(scheduler)).toEqual(["running", "waiting"]);
    await finish("t1");
    expect(states(scheduler)).toEqual(["review", "running"]);
  });

  test("failure and rejection block dependents; retry unblocks them", async () => {
    const { scheduler, finish, fail } = manual();
    scheduler.add([task("t1"), task("t2", { after: ["t1"] })]);
    await fail("t1", new Error("boom"));
    expect(states(scheduler)).toEqual(["failed", "blocked"]);
    expect(scheduler.get("t1").error).toBe("boom");
    scheduler.retry("t1");
    expect(states(scheduler)).toEqual(["running", "waiting"]);
    await finish("t1");
    scheduler.settle("t1", "rejected");
    expect(states(scheduler)).toEqual(["rejected", "blocked"]);
    scheduler.retry("t2");
    expect(states(scheduler)).toEqual(["rejected", "running"]);
  });

  test("a message interrupts running work, wakes reviewed work and is refused once decided", async () => {
    const interrupted: string[] = [];
    const { scheduler, finish } = manual({ interrupt: (item) => interrupted.push(item.id) });
    scheduler.add([task("t1")]);
    scheduler.message("t1", "faster");
    expect(interrupted).toEqual(["t1"]);
    expect(scheduler.takeMessages("t1")).toEqual(["faster"]);
    await finish("t1");
    scheduler.message("t1", "one more thing");
    expect(states(scheduler)).toEqual(["running"]);
    expect(scheduler.takeMessages("t1")).toEqual(["one more thing"]);
    await finish("t1");
    scheduler.settle("t1", "accepted");
    expect(() => scheduler.message("t1", "late")).toThrow("accepted");
  });

  test("a message that arrives while a turn is closing is still delivered", async () => {
    const { scheduler, finish } = manual();
    scheduler.add([task("t1")]);
    scheduler.message("t1", "late");
    await finish("t1");
    expect(states(scheduler)).toEqual(["running"]);
  });

  test("stop aborts one task, and it never runs twice at once", async () => {
    let active = 0;
    let peak = 0;
    const scheduler = new Scheduler({
      run: async (item, signal) => {
        peak = Math.max(peak, ++active);
        await new Promise((resolve) => signal.addEventListener("abort", resolve));
        await Bun.sleep(10);
        active -= 1;
        return outcome(item);
      },
    });
    scheduler.add([task("t1"), task("t2", { after: ["t1"] })]);
    scheduler.stop("t1");
    expect(states(scheduler)).toEqual(["stopped", "blocked"]);
    scheduler.retry("t1");
    await Bun.sleep(30);
    expect(states(scheduler)).toEqual(["running", "waiting"]);
    expect(peak).toBe(1);
    scheduler.stop();
    await scheduler.drained();
    expect(active).toBe(0);
  });

  test("usage limits are reported apart from failures", async () => {
    const settled: string[] = [];
    const { scheduler, fail } = manual({ onSettled: (item) => settled.push(item.state) });
    scheduler.add([task("t1")]);
    await fail("t1", new LimitReachedError("limit"));
    expect(settled).toEqual(["limit"]);
  });

  test("shared folders allow one writer and no reader beside it", async () => {
    const { scheduler, finish } = manual({ exclusiveWrites: () => true });
    scheduler.add([task("t1"), task("t2", { mode: "read" }), task("t3")]);
    expect(states(scheduler)).toEqual(["running", "waiting", "waiting"]);
    await finish("t1");
    expect(states(scheduler)).toEqual(["review", "running", "waiting"]);
  });
});
