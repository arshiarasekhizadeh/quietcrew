#!/usr/bin/env bun
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { DemoBackend } from "./demo.ts";
import { App } from "./ui/App.tsx";
import { getTheme } from "./ui/theme.ts";

const version = "0.1.0";
const help = `quietcrew ${version}

One calm terminal where all your AI agents work as a team.

Usage:
  quietcrew --demo     Open the account-free design demo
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
    console.log("Provider doctor arrives with first-run setup in M4. The live M1 report is in docs/providers.md.");
    return;
  }
  if (!args.has("--demo")) {
    console.log("Quietcrew is in M2 design development. Run quietcrew --demo to try the fake-agent UI.");
    return;
  }

  const temporaryParent = join(tmpdir(), "opencode");
  await mkdir(temporaryParent, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(join(temporaryParent, "quietcrew-demo-"));
  const backend = await DemoBackend.start(
    process.cwd(),
    join(temporary, "fake-agent-stderr.log"),
  );
  const theme = getTheme("quiet");
  const renderer = await createCliRenderer({
    exitOnCtrlC: false,
    targetFps: 30,
    backgroundColor: theme.background,
  });
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    renderer.destroy();
    void backend.dispose().finally(() => rm(temporary, { recursive: true, force: true }));
  };
  process.once("SIGTERM", close);
  process.once("SIGHUP", close);
  process.once("uncaughtException", (error) => {
    close();
    console.error(error instanceof Error ? error.message : String(error));
  });
  createRoot(renderer).render(
    <App
      backend={backend}
      projectName={basename(process.cwd())}
      branch="demo"
      onExit={close}
    />,
  );
}

await main();
