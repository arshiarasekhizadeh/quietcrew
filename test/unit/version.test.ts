import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

test("CLI and package versions stay in sync", async () => {
  const packageJson = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
  const cli = await readFile(new URL("../../src/index.tsx", import.meta.url), "utf8");
  expect(cli).toContain(`const version = "${packageJson.version}";`);
});
