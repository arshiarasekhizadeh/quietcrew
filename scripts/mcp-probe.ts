import { writeFile } from "node:fs/promises";

type JsonRpc = {
  jsonrpc: "2.0";
  id?: string | number;
  method?: string;
  params?: {
    protocolVersion?: string;
    name?: string;
    arguments?: Record<string, unknown>;
  };
};

function respond(id: string | number, result: unknown): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

async function handle(message: JsonRpc): Promise<void> {
  const { id, method, params } = message;
  if (id === undefined || !method) return;

  if (method === "initialize") {
    respond(id, {
      protocolVersion: params?.protocolVersion ?? "2025-06-18",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "quietcrew-probe", version: "1.0.0" },
    });
    return;
  }
  if (method === "ping") {
    respond(id, {});
    return;
  }
  if (method === "tools/list") {
    respond(id, {
      tools: [
        {
          name: "qc_probe",
          description: "Return the supplied probe value",
          inputSchema: {
            type: "object",
            properties: { value: { type: "string" } },
            required: ["value"],
            additionalProperties: false,
          },
        },
      ],
    });
    return;
  }
  if (method === "tools/call" && params?.name === "qc_probe") {
    const value = typeof params.arguments?.value === "string" ? params.arguments.value : "";
    if (process.env.QUIETCREW_PROBE_MARKER) {
      await writeFile(process.env.QUIETCREW_PROBE_MARKER, value, { mode: 0o600 });
    }
    respond(id, {
      content: [{ type: "text", text: `quietcrew-mcp-${value}` }],
      isError: false,
    });
    return;
  }
  respond(id, {});
}

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  input += chunk;
  const lines = input.split("\n");
  input = lines.pop() ?? "";
  for (const line of lines) {
    if (!line.trim()) continue;
    void handle(JSON.parse(line) as JsonRpc).catch(() => undefined);
  }
});
