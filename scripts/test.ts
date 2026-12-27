import { existsSync } from "node:fs";

const groups = ["unit", "git", "ui"].filter((group) => existsSync(`test/${group}`));
const running = groups.map(async (group) => {
  const child = Bun.spawn(["bun", "test", `test/${group}`], {
    stdout: "inherit",
    stderr: "inherit",
    env: process.env,
  });
  return { group, code: await child.exited };
});
const results = await Promise.all(running);
for (const result of results) console.log(`${result.group}: exit ${result.code}`);
if (results.some((result) => result.code !== 0)) process.exit(1);
