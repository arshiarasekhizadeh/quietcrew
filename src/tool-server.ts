import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { runScriptTool, type ScriptTool } from "./connections.ts";

export function startToolServer(
  tools: ScriptTool[],
  cwd: string,
): ReturnType<typeof serveStdio> {
  return serveStdio(() => {
    const server = new McpServer(
      { name: "quietcrew-tools", version: "0.1.0" },
      { capabilities: { tools: {} } },
    );
    for (const tool of tools) {
      if (!/^[a-zA-Z0-9_-]+$/.test(tool.name)) throw new Error(`Invalid tool name ${tool.name}`);
      const inputSchema = tool.args
        ? z.object({ args: z.array(z.string()).optional() }).strict()
        : z.object({}).strict();
      server.registerTool(
        tool.name,
        { title: tool.name, description: tool.about, inputSchema },
        async (input: { args?: string[] }) => {
          try {
            const output = await runScriptTool(tool, input.args, cwd);
            return { content: [{ type: "text", text: output || "Done" }] };
          } catch (error) {
            return {
              content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
              isError: true,
            };
          }
        },
      );
    }
    return server;
  });
}

if (import.meta.main) {
  const tools = JSON.parse(process.env.QUIETCREW_TOOLS ?? "[]") as ScriptTool[];
  const cwd = process.env.QUIETCREW_TASK_CWD;
  if (!cwd) throw new Error("QUIETCREW_TASK_CWD is required");
  startToolServer(tools, cwd);
}
