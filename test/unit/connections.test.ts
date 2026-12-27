import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  importConnections,
  messageContent,
  mcpSecrets,
  resolveMcpServers,
  runScriptTool,
} from "../../src/connections.ts";
import { redactSecrets } from "../../src/acp.ts";

describe("MCP connections", () => {
  test("commands are absolute, variables resolve, and HTTP requires support", () => {
    const bun = Bun.which("bun")!;
    const servers = resolveMcpServers({
      docs: { name: "docs", command: "bun", args: ["server.ts"], env: { TOKEN: "${DOCS_TOKEN}" } },
    }, ["docs"], {}, { DOCS_TOKEN: "secret-test-value" });
    expect(servers[0]).toMatchObject({ command: bun, args: ["server.ts"] });
    expect(mcpSecrets(servers)).toEqual(["secret-test-value"]);
    expect(() => resolveMcpServers({ web: { name: "web", url: "https://example.com" } }, ["web"], {})).toThrow("does not support HTTP");
    expect(() => resolveMcpServers({ bad: { name: "bad", command: "./agent" } }, ["bad"], {})).toThrow("not absolute");
    expect(() => resolveMcpServers({ docs: { name: "docs", command: "bun", env: { TOKEN: "${MISSING}" } } }, ["docs"], {}, {})).toThrow("MISSING");
  });

  test("resolved secrets never appear in logs or display text", () => {
    const secret = "very-private-test-secret";
    const rendered = redactSecrets(`agent wrote ${secret} to stderr`, [secret]);
    const runFile = JSON.stringify({ event: rendered });
    expect(rendered).not.toContain(secret);
    expect(runFile).not.toContain(secret);
  });
});

describe("connection import", () => {
  test("copies no env, header, argument or URL secrets", async () => {
    const home = await mkdtemp(join(tmpdir(), "quietcrew-import-"));
    try {
      await writeFile(join(home, ".claude.json"), JSON.stringify({
        mcpServers: {
          docs: {
            command: "server",
            args: ["; rm -rf", "--token=secret-arg", "--password", "secret-next-arg", "--access_token", "secret-underscore", "--authToken", "secret-camel", "--secret-key", "secret-dashed"],
            env: { API_KEY: "secret-env" },
          },
          web: { url: "https://example.com?token=secret-url", headers: { Authorization: "Bearer secret-header" } },
        },
      }));
      const { connections, warnings } = await importConnections(home);
      const serialized = JSON.stringify(connections);
      expect(serialized).not.toContain("secret-env");
      expect(serialized).not.toContain("secret-header");
      expect(serialized).not.toContain("secret-arg");
      expect(serialized).not.toContain("secret-next-arg");
      expect(serialized).not.toContain("secret-underscore");
      expect(serialized).not.toContain("secret-camel");
      expect(serialized).not.toContain("secret-dashed");
      expect(serialized).not.toContain("secret-url");
      expect(connections.docs?.args?.[0]).toBe("; rm -rf");
      expect(connections.docs?.env?.API_KEY).toBe("${API_KEY}");
      expect(warnings.length).toBeGreaterThan(0);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("script tools", () => {
  test("relative scripts and unapproved extra args are rejected", async () => {
    await expect(runScriptTool({ name: "bad", run: ["./script"], about: "bad" }, undefined, process.cwd())).rejects.toThrow("rejected");
    await expect(runScriptTool({ name: "echo", run: [Bun.which("echo")!], about: "echo", args: false }, ["no"], process.cwd())).rejects.toThrow("args: true");
  });

  test("arguments stay literal without a shell and output is bounded", async () => {
    const output = await runScriptTool({ name: "echo", run: [Bun.which("echo")!, "start"], about: "echo", args: true }, ["; rm -rf", "hello"], process.cwd());
    expect(output).toContain("start ; rm -rf hello");
    const large = await runScriptTool({ name: "large", run: [Bun.which("bun")!, "-e", "console.log('x'.repeat(60000))"], about: "large" }, undefined, process.cwd());
    expect(large.length).toBeLessThanOrEqual(50_000);
  });
});

describe("file attachments", () => {
  test("images require prompt capability and other files become resource links", async () => {
    const directory = await mkdtemp(join(tmpdir(), "quietcrew-file-"));
    try {
      await writeFile(join(directory, "note.txt"), "hello");
      await writeFile(join(directory, "pixel.png"), Buffer.from([1, 2, 3]));
      const blocks = await messageContent("read @note.txt and @pixel.png", directory, false);
      expect(blocks.filter((block) => block.type === "resource_link")).toHaveLength(2);
      const images = await messageContent("@pixel.png", directory, true);
      expect(images.some((block) => block.type === "image")).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
