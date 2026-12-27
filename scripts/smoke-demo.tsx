import { testRender } from "@opentui/react/test-utils";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { App } from "../src/ui/App.tsx";
import { DemoBackend } from "../src/demo.ts";

const parent = join(tmpdir(), "opencode");
await mkdir(parent, { recursive: true, mode: 0o700 });
const directory = await mkdtemp(join(parent, "quietcrew-ci-demo-"));
const backend = await DemoBackend.start(directory, join(directory, "stderr.log"));
const originalError = console.error;
console.error = (...args: unknown[]) => {
  if (typeof args[0] === "string" && args[0].includes("act(...)")) return;
  originalError(...args);
};
const setup = await testRender(<App backend={backend} />, { width: 100, height: 30 });
try {
  await setup.flush();
  if (!setup.captureCharFrame().includes("What should we make together?")) {
    throw new Error("Demo did not render its initial chat");
  }
  console.log("Demo rendered successfully with no provider accounts");
} finally {
  await setup.dispose();
  await backend.dispose();
  await rm(directory, { recursive: true, force: true });
  console.error = originalError;
}
