import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DemoBackend } from "../../src/demo.ts";
import { lastPlan } from "../../src/ui/App.tsx";

describe("fake-agent demo backend", () => {
  test("streams a reply and returns a plan without provider accounts", async () => {
    const parent = join(tmpdir(), "opencode");
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const directory = await mkdtemp(join(parent, "quietcrew-demo-test-"));
    const backend = await DemoBackend.start(directory, join(directory, "stderr.log"));
    try {
      let streamed = "";
      const reply = await backend.send("hello", (chunk) => { streamed += chunk; });
      expect(reply).toContain("ready");
      expect(streamed).toBe(reply);

      const plan = await backend.send("add a double jump", () => undefined);
      expect(lastPlan(plan).plan?.tasks).toHaveLength(3);
      expect((await backend.models()).claude?.length).toBeGreaterThan(0);
    } finally {
      await backend.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  }, 20_000);
});
