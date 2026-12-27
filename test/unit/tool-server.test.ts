import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

class Client {
  private id = 0;
  private input = "";
  private pending = new Map<number, (value: any) => void>();
  constructor(readonly child: Bun.Subprocess<"pipe", "pipe", "pipe">) {
    void this.read();
  }

  async request(method: string, params: unknown): Promise<any> {
    const id = ++this.id;
    const response = new Promise<any>((resolve) => this.pending.set(id, resolve));
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return response;
  }

  notify(method: string): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  }

  private async read(): Promise<void> {
    const decoder = new TextDecoder();
    for await (const chunk of this.child.stdout) {
      this.input += decoder.decode(chunk, { stream: true });
      const lines = this.input.split("\n");
      this.input = lines.pop() ?? "";
      for (const line of lines) {
        const message = JSON.parse(line);
        if (message.id) this.pending.get(message.id)?.(message.result);
        if (message.id) this.pending.delete(message.id);
      }
    }
  }
}

test("script tool MCP server exposes only assigned tools and runs without a shell", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "quietcrew-tool-server-"));
  const child = Bun.spawn([Bun.which("bun")!, "src/tool-server.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      QUIETCREW_TASK_CWD: cwd,
      QUIETCREW_TOOLS: JSON.stringify([{ name: "echo", run: [Bun.which("echo")!, "quiet"], about: "Echo", args: true }]),
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const client = new Client(child);
  try {
    const initialized = await client.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(initialized.serverInfo.name).toBe("quietcrew-tools");
    client.notify("notifications/initialized");
    const tools = await client.request("tools/list", {});
    expect(tools.tools.map((tool: any) => tool.name)).toEqual(["echo"]);
    const result = await client.request("tools/call", { name: "echo", arguments: { args: ["; rm -rf"] } });
    expect(result.content[0].text).toContain("quiet ; rm -rf");
  } finally {
    child.stdin.end();
    await child.exited;
    await rm(cwd, { recursive: true, force: true });
  }
}, 20_000);
