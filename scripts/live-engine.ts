import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig, saveInitialConfig, type AgentConfig } from "../src/config.ts";
import { LiveBackend } from "../src/live.ts";

// Runs a real lead and real agents in a throwaway repository. Uses your provider logins, never your settings.
const root = await mkdtemp(join(tmpdir(), "quietcrew-live-engine-"));
const cwd = join(root, "project");
await mkdir(cwd);
const git = (...args: string[]): string => {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
};
git("init", "--quiet");
git("config", "user.name", "Quietcrew Probe");
git("config", "user.email", "probe@example.invalid");
await writeFile(join(cwd, "README.md"), "Live engine probe\n");
git("add", "-A");
git("-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "initial");
process.env.XDG_CONFIG_HOME = join(root, "config");
process.env.XDG_STATE_HOME = join(root, "state");

const agent = (name: string, provider: string, access: "read" | "edit", about: string, model?: string): AgentConfig => ({
  name, provider, access, about, model, instructions: "Do exactly what is asked, in the simplest way.", use: [], path: "", hash: "", project: false, warnings: [],
});
await saveInitialConfig(parseConfig("version: 1\n"), [
  agent("lead", "claude", "read", "Coordinates the crew"),
  agent("builder", "claude", "edit", "Writes files"),
  agent("scout", "opencode", "edit", "Writes files"),
  agent("reviewer", "codex", "read", "Checks files"),
  // The model name an older version saved for Antigravity.
  agent("helper", "antigravity", "read", "Answers questions", "gemini-4-neon-low"),
]);

const started = Date.now();
const seconds = () => Math.round((Date.now() - started) / 1000);
const backend = await LiveBackend.start(cwd);
const asked: string[] = [];
backend.onQuestion((question) => {
  asked.push(question.title);
  console.log(`${seconds()}s denied: ${question.title}: ${question.body}`);
  question.respond("deny");
});
const text = (thread: string) => backend.state.thread(thread).filter((entry) => entry.kind === "agent").map((entry) => entry.text).join("\n");
const byAgent = (name: string) => backend.tasks().filter((task) => task.agent === name);
async function until(check: () => boolean, what: string, limit = 150): Promise<void> {
  const end = Date.now() + limit * 1000;
  while (!check()) {
    const broken = backend.tasks().find((task) => ["failed", "limit"].includes(task.state));
    const error = backend.state.thread("lead").find((entry) => entry.kind === "error");
    if (broken || error) throw new Error(`${what}: ${broken?.agent ?? "lead"}: ${broken?.error ?? error?.text}`);
    if (Date.now() > end) throw new Error(`${what}: timed out`);
    await Bun.sleep(100);
  }
  console.log(`${seconds()}s ${what}`);
}

const checks: string[] = [];
let failure = "";
try {
  backend.send("@helper Read README.md and reply with only its first word.");
  backend.send("Start exactly three tasks. builder: create claude.txt containing exactly the word claude. scout: create opencode.txt containing exactly the word opencode. reviewer, after both: read both files and reply REVIEW_OK if they are right, otherwise REVIEW_FAILED.");
  await until(() => byAgent("builder").length === 1 && byAgent("scout").length === 1, "the lead started the work");
  checks.push("The lead turned one message into parallel tasks");
  await until(() => !backend.leadBusy(), "the lead is free again");
  if (backend.tasks().every((task) => task.state !== "running")) throw new Error("Nothing was still running when the lead became free");
  backend.send("In one short sentence and without starting tasks: who is working right now?");
  await until(() => !backend.leadBusy() && backend.state.thread("lead").at(-1)?.kind === "agent", "the lead answered during the work");
  checks.push("The lead answered while agents were working");
  await until(() => byAgent("helper")[0]?.state === "done", "Antigravity answered");
  if (!/live/i.test(text(byAgent("helper")[0]!.id))) throw new Error(`Antigravity replied: ${text(byAgent("helper")[0]!.id)}`);
  checks.push("Antigravity ran with an old saved model name");
  await until(() => byAgent("reviewer")[0]?.state === "done", "Codex reviewed unaccepted work");
  if (!text(byAgent("reviewer")[0]!.id).includes("REVIEW_OK")) throw new Error(`Codex replied: ${text(byAgent("reviewer")[0]!.id)}`);
  checks.push("Codex reviewed both results before they were accepted");
  if (git("status", "--porcelain")) throw new Error("The folder changed before anything was accepted");
  const [first, second] = [byAgent("builder")[0]!, byAgent("scout")[0]!];
  await backend.accept(first.id);
  if (git("diff", "--cached", "--name-only") !== "claude.txt") throw new Error("Accept staged something else");
  checks.push("Accepting one task changed only that task's file");
  backend.message(second.id, "Also create second.txt containing exactly the word more.");
  await until(() => backend.tasks().find((task) => task.id === second.id)?.changes?.files === 2, "OpenCode made a requested change");
  await until(() => backend.tasks().find((task) => task.id === second.id)?.state === "review", "ready for review again");
  await backend.accept(second.id);
  if (git("diff", "--cached", "--name-only") !== "claude.txt\nopencode.txt\nsecond.txt") throw new Error("Unexpected staged files");
  if ((await readFile(join(cwd, "opencode.txt"), "utf8")).trim() !== "opencode") throw new Error("Unexpected file content");
  checks.push("A change requested during review landed in the same task");
} catch (error) {
  failure = error instanceof Error ? error.message : String(error);
} finally {
  await backend.dispose();
}
if (!failure && git("branch", "--list", "quietcrew/*")) failure = "Task branches were left behind";
await rm(root, { recursive: true, force: true });
await writeFile("docs/engine.md", `# Engine verification

\`bun run probe:engine\` runs a real lead and four real agents in a temporary Git repository. No local paths or transcripts are recorded.

- Result: **${failure ? "FAIL" : "PASS"}** in ${seconds()} s
${checks.map((check) => `- ${check}`).join("\n")}
- Questions asked (all denied): ${asked.length}
${failure ? `\n## Error\n\n${failure.replaceAll(root, "<temp>").replaceAll(process.env.HOME ?? "", "~")}\n` : ""}`);
console.log(failure ? `Failed: ${failure}` : `Passed: ${checks.length} checks, ${asked.length} questions`);
process.exit(failure ? 1 : 0);
