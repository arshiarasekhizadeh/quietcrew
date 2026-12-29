import { testRender } from "@opentui/react/test-utils";
import { startDemo } from "../src/demo.ts";
import { App } from "../src/ui/App.tsx";

// Prints the demo while its agents work: bun scripts/capture-ui.tsx [width] [height]
const [width = 140, height = 34] = process.argv.slice(2).map(Number);
const demo = await startDemo({ pace: 300 });
const setup = await testRender(<App backend={demo.backend} projectName="my-game" />, { width, height });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
try {
  demo.backend.send("add a double jump");
  await Bun.sleep(2500);
  await setup.renderOnce();
  console.log(setup.captureCharFrame());
} finally {
  await setup.dispose();
  await demo.close();
}
