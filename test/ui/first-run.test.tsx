import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { FirstRunScreen } from "../../src/ui/FirstRunScreen.tsx";
import type { AgentConfig } from "../../src/config.ts";

test("first run reviews the team and saves only on enter", async () => {
  let confirmed = false;
  const team: AgentConfig[] = [{
    name: "lead",
    about: "Coordinates",
    provider: "claude",
    model: "live-model",
    effort: "high",
    access: "read",
    use: [],
    instructions: "Coordinate",
    path: "lead.md",
    hash: "",
    project: false,
    warnings: [],
  }];
  const setup = await testRender(<FirstRunScreen team={team} onConfirm={() => { confirmed = true; }} onCancel={() => undefined} />, { width: 100, height: 25 });
  try {
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("lead · claude · live-model · read");
    expect(confirmed).toBe(false);
    setup.mockInput.pressEnter();
    await setup.flush();
    expect(confirmed).toBe(true);
  } finally {
    await setup.dispose();
  }
});
