import { expect, test } from "bun:test";
import { demoCatalogs, startDemo } from "../../src/demo.ts";

test("every demo agent uses a model the pretend agent offers", async () => {
  const demo = await startDemo({ pace: 0 });
  try {
    expect(demo.backend.leadName()).toBe("lead");
    for (const agent of demo.backend.team()) expect(demoCatalogs[agent.provider]!.models).toContain(agent.model!);
    expect(await demo.backend.branch()).toBe("main");
  } finally {
    await demo.close();
  }
});
