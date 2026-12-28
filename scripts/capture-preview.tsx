import { testRender } from "@opentui/react/test-utils";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { App } from "../src/ui/App.tsx";
import { DemoBackend } from "../src/demo.ts";

const directory = await mkdtemp(join(tmpdir(), "quietcrew-preview-"));
const backend = await DemoBackend.start(directory, join(directory, "stderr.log"));
const setup = await testRender(<App backend={backend} />, { width: 120, height: 34 });
try {
  await setup.flush();
  await setup.mockInput.typeText("add");
  setup.mockInput.pressEnter();
  await Bun.sleep(500);
  await setup.flush();
  await setup.waitForFrame((frame) => frame.includes("Double jump with landing dust"));
  await Bun.sleep(500);
  await setup.flush();
  await setup.waitForFrame((frame) => frame.includes("enter approve"));
  const frame = setup.captureCharFrame();
  await mkdir("docs", { recursive: true });
  await writeFile("/tmp/opencode/quietcrew-preview.txt", frame);
  console.log(frame);
} finally {
  await setup.dispose();
  await backend.dispose();
}
