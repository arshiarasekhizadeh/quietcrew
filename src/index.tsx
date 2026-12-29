#!/usr/bin/env bun
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { basename } from "node:path";
import { startDemo } from "./demo.ts";
import { App } from "./ui/App.tsx";
import { FirstRunScreen } from "./ui/FirstRunScreen.tsx";
import { getTheme } from "./ui/theme.ts";
import type { Backend } from "./ui/types.ts";
import { ConfigLoader } from "./config.ts";
import { doctorReport, firstRunSetup } from "./providers.ts";
import { LiveBackend } from "./live.ts";

const version = "0.2.0";
const help = `quietcrew ${version}

One calm terminal where all your AI agents work as a team.

Usage:
  quietcrew            Open your crew in this folder
  quietcrew --demo     Try it with pretend agents, no accounts needed
  quietcrew doctor     Check provider setup
  quietcrew --help     Show this help
  quietcrew --version  Show the version

The short alias is qc.
`;

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has("--help") || args.has("-h")) {
    console.log(help);
    return;
  }
  if (args.has("--version") || args.has("-v")) {
    console.log(version);
    return;
  }
  if (args.has("doctor")) {
    console.log((await doctorReport()).join("\n"));
    return;
  }
  const demo = args.has("--demo") ? await startDemo() : undefined;
  if (demo) return open(demo.backend, "my-game", "quiet", demo.close);

  const loader = new ConfigLoader();
  let config = await loader.load();
  if (loader.error) {
    console.error(loader.error);
    process.exitCode = 1;
    return;
  }
  let screen: Screen | undefined;
  if (!config) {
    const result = await firstRunSetup({
      confirm: async (team) => {
        screen = await createScreen(getTheme("quiet").background);
        return new Promise<boolean>((resolve) => {
          screen!.root.render(<FirstRunScreen team={team} onConfirm={() => resolve(true)} onCancel={() => resolve(false)} />);
        });
      },
    });
    if (!result.saved || !result.team.length) {
      screen?.renderer.destroy();
      console.log(result.saved ? "Setup saved without agents. Install a provider CLI, or try quietcrew --demo." : "Setup cancelled; no files were saved.");
      return;
    }
    config = result.config;
  }
  try {
    const backend = await LiveBackend.start(process.cwd());
    await open(backend, basename(process.cwd()), config.theme, () => backend.dispose(), screen);
  } catch (error) {
    screen?.renderer.destroy();
    throw error;
  }
}

type Screen = { renderer: Awaited<ReturnType<typeof createCliRenderer>>; root: ReturnType<typeof createRoot> };

async function createScreen(backgroundColor?: string): Promise<Screen> {
  const renderer = await createCliRenderer({ exitOnCtrlC: false, targetFps: 60, backgroundColor });
  return { renderer, root: createRoot(renderer) };
}

async function open(backend: Backend, projectName: string, theme: string, dispose: () => Promise<void>, existing?: Screen): Promise<void> {
  const { renderer, root } = existing ?? await createScreen(getTheme(theme).background);
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    renderer.destroy();
    void dispose().catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
  };
  process.once("SIGTERM", close);
  process.once("SIGHUP", close);
  process.once("uncaughtException", (error) => {
    close();
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
  root.render(<App backend={backend} projectName={projectName} initialTheme={theme} onExit={close} />);
}

await main();
