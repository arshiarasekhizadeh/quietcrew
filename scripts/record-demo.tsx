import { testRender } from "@opentui/react/test-utils";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { App } from "../src/ui/App.tsx";
import { DemoBackend } from "../src/demo.ts";

const originalError = console.error;
console.error = (...args: unknown[]) => {
  if (typeof args[0] === "string" && args[0].includes("act(...)")) return;
  originalError(...args);
};
const parent = join(tmpdir(), "opencode");
await mkdir(parent, { recursive: true, mode: 0o700 });
const directory = await mkdtemp(join(parent, "quietcrew-video-"));
const backend = await DemoBackend.start(directory, join(directory, "stderr.log"));
const setup = await testRender(<App backend={backend} />, { width: 120, height: 34 });
const frames: Array<{ frame: string; duration: number }> = [];

async function capture(duration: number): Promise<void> {
  await setup.flush();
  frames.push({ frame: setup.captureCharFrame(), duration });
}

async function type(text: string): Promise<void> {
  for (const character of text) {
    await setup.mockInput.typeText(character);
    await capture(85);
  }
}

try {
  await capture(1400);
  await type("add");
  setup.mockInput.pressEnter();
  await Bun.sleep(500);
  await setup.waitForFrame((frame) => frame.includes("Double jump with landing dust"));
  await capture(2000);

  setup.mockInput.pressKey("p", { ctrl: true });
  await capture(1300);
  setup.mockInput.pressEnter();
  await capture(500);
  await type("local");
  await capture(900);
  setup.mockInput.pressEnter();
  await capture(1200);

  setup.mockInput.pressKey("u", { ctrl: true });
  await capture(1900);
  setup.mockInput.pressEscape();
  await Bun.sleep(80);
  await capture(700);

  setup.mockInput.pressKey("o", { ctrl: true });
  await capture(1300);
  setup.mockInput.pressArrow("down");
  await capture(1600);
  setup.mockInput.pressEscape();
  await Bun.sleep(80);
  await capture(600);

  setup.mockInput.pressKey("g", { ctrl: true });
  await capture(1300);
  setup.mockInput.pressKey("a");
  await capture(1700);
  setup.mockInput.pressEscape();
  await Bun.sleep(80);
  await capture(700);

  await Bun.sleep(450);
  setup.mockInput.pressEnter();
  await Bun.sleep(120);
  await capture(1200);
  await Bun.sleep(1500);
  await setup.waitForFrame((frame) => frame.includes("3 of 3 tasks finished"));
  await capture(1900);

  setup.mockInput.pressKey("o", { ctrl: true });
  await capture(1100);
  setup.mockInput.pressArrow("down");
  await capture(1500);
  setup.mockInput.pressArrow("down");
  await capture(1700);
  setup.mockInput.pressEscape();
  await Bun.sleep(80);
  await capture(1100);

  const output = join(directory, "frames.json");
  await writeFile(output, JSON.stringify(frames, null, 2));
  const child = Bun.spawn(["python3", "scripts/render-demo.py", output, "docs/demo.mp4"], {
    cwd: process.cwd(),
    stdout: "inherit",
    stderr: "inherit",
  });
  if (await child.exited !== 0) throw new Error("Video rendering failed");
  console.log("Recorded docs/demo.mp4 using only the fake agent");
} finally {
  await setup.dispose();
  await backend.dispose();
  await rm(directory, { recursive: true, force: true });
  console.error = originalError;
}
