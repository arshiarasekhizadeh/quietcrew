import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RunStore } from "../../src/store.ts";

test("run history survives restart and only unfinished runs reopen", async () => {
  const root = await mkdtemp(join(tmpdir(), "quietcrew-store-"));
  try {
    const store = new RunStore(root);
    const run = await store.create({
      id: "run1",
      cwd: "/tmp/project",
      mode: "worktree",
      originalBranch: "main",
      originalCommit: "abc",
      mainBranch: "quietcrew/run1/main",
      mainPath: "/tmp/worktrees/run1/main",
      tasks: [{ id: "t1", branch: "quietcrew/run1/t1", path: "/tmp/worktrees/run1/t1", state: "done" }],
    });
    await store.event(run.id, { type: "finished", task: "t1" });
    expect((await store.unfinished()).map((item) => item.id)).toEqual(["run1"]);
    expect(JSON.parse(await readFile(join(root, "runs/run1/events.jsonl"), "utf8").then((text) => `[${text.trim().replaceAll("\n", ",")}]`))).toHaveLength(1);

    await store.save({ ...run, status: "discarded" });
    expect(await store.unfinished()).toEqual([]);
    await store.transcript(run.id, Array.from({ length: 2_100 }, (_, id) => ({ id })));
    const transcript = JSON.parse(await readFile(join(root, "runs/run1/transcript.json"), "utf8")) as unknown[];
    expect(transcript).toHaveLength(2_000);
    expect((await stat(join(root, "runs/run1/run.json"))).mode & 0o777).toBe(0o600);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
