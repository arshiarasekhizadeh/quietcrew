import { testRender } from "@opentui/react/test-utils";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDemo } from "../src/demo.ts";
import { LiveBackend } from "../src/live.ts";
import { App } from "../src/ui/App.tsx";
import { getTheme } from "../src/ui/theme.ts";

// Plays a short session and writes its frames, colours included, for scripts/render-demo.py.
type Frame = { duration: number; lines: Array<Array<{ text: string; fg: string; bg: string; attributes: number; width: number }>> };
const demo = await startDemo({ pace: 450 });
const size = { width: 110, height: 30 };
const open = async (backend: LiveBackend) => {
  const opened = await testRender(<App backend={backend} projectName="my-game" />, size);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  return opened;
};
const background = getTheme("quiet").background!;
const frames: Frame[] = [];
let backend = demo.backend;
let setup = await open(backend);

type Color = { r: number; g: number; b: number; a: number };
const hex = ({ r, g, b, a }: Color, fallback: string) => a === 0 ? fallback : `#${[r, g, b].map((value) => Math.round(value * 255).toString(16).padStart(2, "0")).join("")}`;

async function play(milliseconds: number, until?: string): Promise<void> {
  const end = Date.now() + milliseconds;
  while (Date.now() < end) {
    await Bun.sleep(100);
    await setup.renderOnce();
    const lines = setup.captureSpans().lines.map(({ spans }) => spans.map(({ text, fg, bg, attributes, width }) => ({ text, fg: hex(fg, "#ffffff"), bg: hex(bg, background), attributes, width })));
    const last = frames.at(-1);
    if (last && JSON.stringify(last.lines) === JSON.stringify(lines)) last.duration += 100;
    else frames.push({ duration: 100, lines });
    if (until && setup.captureCharFrame().includes(until)) return;
  }
  if (until) throw new Error(`Never saw "${until}":\n${setup.captureCharFrame()}`);
}

async function type(text: string): Promise<void> {
  for (const character of text) {
    await setup.mockInput.typeText(character);
    await play(60);
  }
  await play(400);
  setup.mockInput.pressEnter();
}

try {
  await play(1500);
  await type("add a double jump");
  await play(15_000, "Started t1");
  await play(800);
  await type("@scout check the jump height");
  await play(15_000, "wants to run");
  await play(1800);
  setup.mockInput.pressEnter();
  await play(20_000, "The crew has news");
  await play(2500);
  setup.mockInput.pressKey("r", { ctrl: true });
  await play(3500);
  setup.mockInput.pressKey("a");
  await play(5000, "gameplay · accepted");
  await play(1500);

  // Quit, open it again another day, and carry on.
  await setup.dispose();
  await backend.dispose();
  backend = await LiveBackend.start(demo.cwd, demo.live);
  setup = await open(backend);
  await play(2500);
  setup.mockInput.pressKey("o", { ctrl: true });
  await play(2000);
  setup.mockInput.pressEnter();
  await play(5000, "Continuing this conversation");
  await play(3500);
  const output = join(await mkdtemp(join(tmpdir(), "quietcrew-frames-")), "frames.json");
  await writeFile(output, JSON.stringify(frames));
  console.log(output);
} finally {
  await setup.dispose();
  await backend.dispose();
  await demo.close();
}
