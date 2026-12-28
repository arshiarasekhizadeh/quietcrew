import { testRender } from "@opentui/react/test-utils";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { App } from "../src/ui/App.tsx";
import { DemoBackend } from "../src/demo.ts";

const parent = join(tmpdir(), "opencode");
await mkdir(parent, { recursive: true, mode: 0o700 });
const directory = await mkdtemp(join(parent, "quietcrew-capture-"));
const backend = await DemoBackend.start(directory, join(directory, "stderr.log"));
const setup = await testRender(<App backend={backend} />, { width: 140, height: 34 });
try {
  await setup.flush();
  await writeFile("/tmp/opencode/quietcrew-ui-frame.txt", setup.captureCharFrame());
  console.log("Captured updated UI frame");
} finally {
  await setup.dispose();
  await backend.dispose();
  await rm(directory, { recursive: true, force: true });
}
