import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/ui/App.tsx";
import { DemoBackend } from "../src/demo.ts";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const parent = join(tmpdir(), "opencode");
await mkdir(parent, { recursive: true, mode: 0o700 });
const directory = await mkdtemp(join(parent, "quietcrew-record-"));
const backend = await DemoBackend.start(directory, join(directory, "stderr.log"));
const originalError = console.error;
console.error = (...args: unknown[]) => {
  if (typeof args[0] === "string" && args[0].includes("act(...)")) return;
  originalError(...args);
};
const setup = await testRender(<App backend={backend} />, { width: 120, height: 32 });
const events: Array<[number, string, string]> = [];
try {
  await setup.flush();
  events.push([0.2, "o", setup.captureCharFrame()]);
  await setup.mockInput.typeText("add");
  setup.mockInput.pressEnter();
  await Bun.sleep(250);
  await setup.flush();
  await setup.waitForFrame((frame) => frame.includes("Double jump with landing dust"));
  events.push([1.2, "o", setup.captureCharFrame()]);
  setup.mockInput.pressKey("p", { ctrl: true });
  await setup.flush();
  events.push([1.0, "o", setup.captureCharFrame()]);
  setup.mockInput.pressKey("u", { ctrl: true });
  await setup.flush();
  events.push([1.0, "o", setup.captureCharFrame()]);
  const recording = {
    version: 2,
    width: 120,
    height: 32,
    timestamp: Math.floor(Date.now() / 1000),
    title: "Quietcrew fake-agent demo",
    env: { TERM: "xterm-256color", SHELL: "/bin/sh" },
  };
  const lines = [JSON.stringify(recording), ...events.map((event) => JSON.stringify(event))];
  await writeFile("docs/demo.cast", `${lines.join("\n")}\n`);
  console.log("Recorded docs/demo.cast using only the fake agent");
} finally {
  await setup.dispose();
  await backend.dispose();
  await rm(directory, { recursive: true, force: true });
  console.error = originalError;
}
