import { testRender } from "@opentui/react/test-utils";
import { startDemo } from "../src/demo.ts";
import { App } from "../src/ui/App.tsx";

const demo = await startDemo({ pace: 0, ask: false });
const setup = await testRender(<App backend={demo.backend} projectName="my-game" />, { width: 100, height: 30 });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

async function see(text: string): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    await Bun.sleep(20);
    await setup.renderOnce();
    if (setup.captureCharFrame().includes(text)) return;
  }
  throw new Error(`Demo never showed "${text}":\n${setup.captureCharFrame()}`);
}

try {
  await see("What should we make together?");
  await setup.mockInput.typeText("add a double jump");
  setup.mockInput.pressEnter();
  await see("ready for review");
  console.log("The demo ran a crew with no provider accounts");
} finally {
  await setup.dispose();
  await demo.close();
}
