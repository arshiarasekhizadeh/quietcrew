import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AcpSession } from "../../src/acp.ts";

const directories: string[] = [];
const sessions: AcpSession[] = [];
afterEach(async () => {
  while (sessions.length) await sessions.pop()?.dispose();
  while (directories.length) await rm(directories.pop()!, { recursive: true, force: true });
});

async function fake(script: string, onPermission: () => "allow" | "deny" | Promise<"allow" | "deny"> = () => "deny", redactions: string[] = []) {
  const directory = await mkdtemp(join(tmpdir(), "quietcrew-acp-test-"));
  directories.push(directory);
  const marker = join(directory, "prompt-marker");
  const session = await AcpSession.start({
    command: [Bun.which("bun")!, new URL("../fake-agent.ts", import.meta.url).pathname],
    cwd: directory,
    env: {
      QUIETCREW_FAKE_SCRIPT: script,
      QUIETCREW_FAKE_PROMPT_MARKER: marker,
    },
    stderrPath: join(directory, "stderr.log"),
    onPermission,
    redactions,
  });
  sessions.push(session);
  await session.listOptions();
  await session.newSession();
  return { session, marker };
}

async function expectNoProcess(session: AcpSession): Promise<void> {
  await session.dispose();
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      process.kill(-session.pid, 0);
      await Bun.sleep(10);
    } catch (error) {
      expect((error as NodeJS.ErrnoException).code).toBe("ESRCH");
      return;
    }
  }
  throw new Error("Fake agent process group remains");
}

describe("ACP sessions", () => {
  test("wrong mode aborts before any prompt", async () => {
    const { session, marker } = await fake("ignored-mode");
    expect(session.configure({ mode: "default" })).rejects.toThrow("no prompt was sent");
    await Bun.sleep(20);
    expect(await Bun.file(marker).exists()).toBe(false);
    await expectNoProcess(session);
  });

  test("an unavailable model asks instead of substituting", async () => {
    const { session } = await fake("normal");
    expect(session.modelOptions).toEqual([
      { id: "fake/claude", label: "Fake Claude" },
      { id: "fake/claude-review", label: "Fake Claude Review" },
    ]);
    await session.configure({ mode: "default" });
    expect(session.configure({ model: "not-a-live-model" })).rejects.toThrow("Could not set model");
    await expectNoProcess(session);
  });

  test("cancel answers a waiting permission request", async () => {
    let requested = 0;
    const { session } = await fake("command", () => {
      requested += 1;
      return new Promise<"allow">(() => undefined);
    });
    await session.configure({ mode: "default" });
    const prompting = session.prompt("run");
    for (let attempt = 0; attempt < 100 && requested === 0; attempt += 1) await Bun.sleep(10);
    expect(requested).toBe(1);
    await session.cancel();
    expect((await prompting).stopReason).toBe("cancelled");
    await expectNoProcess(session);
  });

  test("secrets are redacted even when split across stderr chunks", async () => {
    const secret = "split-secret-value";
    process.env.QUIETCREW_FAKE_SECRET = secret;
    process.env.QUIETCREW_FAKE_SECRET_NEWLINE = "1";
    const { session } = await fake("secret", () => "deny", [secret]);
    await session.configure({ mode: "default" });
    await session.prompt("secret");
    await session.dispose();
    const log = await readFile(join(directories[0]!, "stderr.log"), "utf8");
    expect(log).not.toContain(secret);
    expect(log).toContain("[redacted]");
    expect((await stat(join(directories[0]!, "stderr.log"))).mode & 0o777).toBe(0o600);
    delete process.env.QUIETCREW_FAKE_SECRET;
    delete process.env.QUIETCREW_FAKE_SECRET_NEWLINE;
    await expectNoProcess(session);
  });

  test("a crash fails the prompt and leaves no process", async () => {
    const { session } = await fake("crash");
    await session.configure({ mode: "default" });
    expect(session.prompt("crash")).rejects.toThrow();
    await expectNoProcess(session);
  });

  test("a hanging turn can be cancelled and cleaned up", async () => {
    const { session } = await fake("hang");
    await session.configure({ mode: "default" });
    const prompting = session.prompt("hang");
    await Bun.sleep(20);
    await session.cancel();
    expect((await prompting).stopReason).toBe("cancelled");
    await expectNoProcess(session);
  });
});
