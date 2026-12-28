import { testRender } from "@opentui/react/test-utils";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { App } from "../src/ui/App.tsx";
import { DemoBackend } from "../src/demo.ts";

const originalError = console.error;
console.error = (...args: unknown[]) => {
  if (typeof args[0] === "string" && args[0].includes("act(...)")) return;
  originalError(...args);
};
const directory = await mkdtemp(join(tmpdir(), "quietcrew-record-"));
const backend = await DemoBackend.start(directory, join(directory, "stderr.log"));
const setup = await testRender(<App backend={backend} />, { width: 120, height: 34 });
const frames: Array<{ frame: string; duration: number }> = [];
async function capture(duration: number): Promise<void> {
  await setup.flush();
  frames.push({ frame: setup.captureCharFrame(), duration });
}
try {
  await capture(1200);
  await setup.mockInput.typeText("add");
  await capture(900);
  setup.mockInput.pressEnter();
  await Bun.sleep(900);
  await setup.waitForFrame((frame) => frame.includes("Double jump with landing dust"));
  await capture(1800);
  setup.mockInput.pressKey("p", { ctrl: true });
  await capture(1400);
  setup.mockInput.pressKey("u", { ctrl: true });
  await capture(1800);
  setup.mockInput.pressEscape();
  await Bun.sleep(80);
  await capture(1000);
  const output = "/tmp/opencode/quietcrew-demo-frames.json";
  await mkdir("/tmp/opencode", { recursive: true });
  await writeFile(output, JSON.stringify(frames, null, 2));
  const child = Bun.spawn(["python3", "scripts/render-demo.py", output, "docs/demo.gif"], {
    cwd: process.cwd(),
    stdout: "inherit",
    stderr: "inherit",
  });
  if (await child.exited !== 0) throw new Error("GIF rendering failed");
  console.log("Recorded docs/demo.gif using only the fake agent");
} finally {
  await setup.dispose();
  await backend.dispose();
  console.error = originalError;
}
