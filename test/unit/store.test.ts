import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RunStore } from "../../src/store.ts";

test("run history survives restart and deleted runs do not come back", async () => {
  const root = await mkdtemp(join(tmpdir(), "quietcrew-store-"));
  try {
    const store = new RunStore(root);
    const run = await store.create({
      id: "run1",
      cwd: "/tmp/project",
      mode: "worktree",
      originalCommit: "abc",
      mainBranch: "quietcrew/run1/main",
      mainPath: "/tmp/worktrees/run1/main",
      tasks: [{ id: "t1", branch: "quietcrew/run1/t1", path: "/tmp/worktrees/run1/t1", state: "done" }],
    });
    await store.event(run.id, { type: "finished", task: "t1" });
    expect((await store.all()).map((item) => item.id)).toEqual(["run1"]);
    expect(JSON.parse(await readFile(join(root, "runs/run1/events.jsonl"), "utf8").then((text) => `[${text.trim().replaceAll("\n", ",")}]`))).toHaveLength(1);

    const threads = { lead: [{ id: 1, kind: "you" as const, text: "hello" }] };
    await store.saveTranscript(run.id, threads);
    expect(await store.transcript(run.id)).toEqual(threads);
    expect((await stat(join(root, "runs/run1/transcript.json"))).mode & 0o777).toBe(0o600);
    await store.save({ ...run, id: "run2", updatedAt: "2099-01-01" });
    expect((await store.all()).map((item) => item.id)).toEqual(["run2", "run1"]);

    await store.discard({ ...run, title: "hello" });
    expect((await store.all()).map((item) => item.id)).toEqual(["run2"]);
    expect(store.transcript(run.id)).rejects.toThrow();
    expect(await readFile(join(root, "runs/run1/run.json"), "utf8")).not.toContain("hello");
    expect((await stat(join(root, "runs/run1/run.json"))).mode & 0o777).toBe(0o600);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
