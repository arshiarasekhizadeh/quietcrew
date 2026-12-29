import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { RequestPermissionRequest } from "@agentclientprotocol/sdk";
import { decidePermission, runActionKey } from "../../src/permissions.ts";

let root = "";
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "quietcrew-commands-")));
  symlinkSync("/etc", join(root, "outside"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function decide(rawInput: unknown, commands: "read" | "project" = "project") {
  const request = { sessionId: "s", options: [], toolCall: { toolCallId: "c", kind: "execute", rawInput } } as RequestPermissionRequest;
  return decidePermission(request, undefined, { agent: "builder", access: "edit", workspace: root, commands });
}
const run = (command: string, commands?: "read" | "project") => decide({ command }, commands);

test("everyday commands run without asking", () => {
  for (const command of [
    "ls -la src", "cat README.md | head -20", "git status --short", "git diff --stat HEAD", "git log --oneline -5",
    "rg -n 'foo|bar' src", "grep -n \"foo\\|bar\" file.txt", "sed -n 1,20p file.txt", "find . -name '*.ts' -type f",
    "bun test test/unit 2>&1 | tail -20", "npm run build && npm test", "bun run typecheck", "cargo test", "go vet ./...",
    `cd ${root} && bun test`, `cat ${root}/file.txt`,
  ]) expect([command, run(command)]).toEqual([command, "allow"]);
});

test("anything else asks", () => {
  for (const command of [
    "rm -rf build", "npm install left-pad", "curl https://example.com", "git push", "git commit -m x", "git checkout main", "git branch -D x",
    "npm run deploy", "npm publish", "bun x.ts", "npx tsc", "make", "sh -c 'rm x'", "./build.sh", "FOO=1 ls", "sudo ls",
    // Paths outside, through links, or to secrets.
    "cat /etc/passwd", "cat ../secret", "cat outside/passwd", "cat .env", "cat sub/.env.local", "cat ~/.ssh/id_rsa", "ls .git", "cd / && ls", "cd src && ls",
    // Shell features that can hide something.
    "ls > file", "cat < file", "echo $(rm x)", "echo `rm x`", "echo \"$HOME\"", "ls & rm x", "ls\nrm x", "cat *", "(rm x)", "echo a; rm b", "ls || rm x", "ls \\", "ls 'unclosed",
    // Flags that write files or start programs.
    "find . -delete", "find . -exec rm x", "rg --pre evil x", "grep -r KEY .", "sort -o out file", "sed -i s/a/b/ file", "sed -n '1e rm x' file",
    "git -c core.pager=evil log", "git diff --output=x", "git diff --ext-diff", "go test -exec evil", "go build -toolexec=evil", "cargo --config x test", "git log --format=/etc/x",
  ]) expect([command, run(command)]).toEqual([command, "ask"]);
});

test("the lead may look but not run project code", () => {
  expect(run("git status", "read")).toBe("allow");
  expect(run("bun test", "read")).toBe("ask");
});

test("provider formats are understood and extra powers always ask", () => {
  expect(decide({ command: ["bash", "-lc", "git status"], cwd: root })).toBe("allow");
  expect(decide({ command: "/bin/bash -lc 'bun test'", cwd: root })).toBe("allow");
  expect(decide({ command: ["git", "status"], cwd: "/" })).toBe("ask");
  expect(decide({ command: "ls", dangerouslyDisableSandbox: true })).toBe("ask");
  expect(decide({ command: "ls", url: "https://example.com" })).toBe("ask");
  expect(decide({ command: "ls", additionalPermissions: { network: true } })).toBe("ask");
  for (const input of [undefined, null, "ls", {}, { command: 1 }, { command: "" }]) expect(decide(input)).toBe("ask");
});

test("allow for this session matches the command, not its description", () => {
  const key = (input: unknown) => runActionKey("builder", "execute", input);
  expect(key({ command: "npm install", description: "Install" })).toBe(key({ command: "npm install", description: "Again" }));
  expect(key({ command: "npm install" })).not.toBe(key({ command: "npm install x" }));
  expect(key({ command: "npm install" })).not.toBe(key({ command: "npm install", url: "https://example.com" }));
});
