import type { ContentBlock, McpCapabilities, McpServer } from "@agentclientprotocol/sdk";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { homedir } from "node:os";

export type McpConnection = {
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  trust?: string[];
};

export type ScriptTool = {
  name: string;
  run: string[];
  about: string;
  args?: boolean;
};

export function resolveMcpServers(
  connections: Record<string, McpConnection>,
  names: string[],
  capabilities: McpCapabilities | undefined,
  env: NodeJS.ProcessEnv = process.env,
): McpServer[] {
  return names.map((name) => {
    const connection = connections[name];
    if (!connection) throw new Error(`Unknown connection ${name}`);
    if (connection.url) {
      if (!capabilities?.http) throw new Error(`${name}: this agent does not support HTTP MCP servers`);
      return {
        type: "http",
        name,
        url: interpolate(connection.url, env, name),
        headers: Object.entries(connection.headers ?? {}).map(([header, value]) => ({
          name: header,
          value: interpolate(value, env, name),
        })),
      };
    }
    if (!connection.command) throw new Error(`${name}: command or url is required`);
    const command = executable(connection.command);
    if (!command) throw new Error(`${name}: command is not absolute or available on PATH`);
    return {
      name,
      command,
      args: connection.args ?? [],
      env: Object.entries(connection.env ?? {}).map(([key, value]) => ({
        name: key,
        value: interpolate(value, env, name),
      })),
    };
  });
}

export function mcpSecrets(servers: McpServer[]): string[] {
  return servers.flatMap((server) => {
    if ("command" in server) return server.env.map((variable) => variable.value);
    return [
      server.url,
      ...server.headers.flatMap((header) => [
        header.value,
        header.value.replace(/^Bearer\s+/i, ""),
      ]),
    ];
  }).filter((value) => value && !/^\$\{[A-Z_][A-Z0-9_]*\}$/.test(value));
}

export function interpolate(value: string, env: NodeJS.ProcessEnv, connection: string): string {
  return value.replace(/\$\{([A-Z_][A-Z0-9_]*)\}/g, (_match, name: string) => {
    const resolved = env[name];
    if (resolved === undefined) throw new Error(`${connection}: required environment variable ${name} is missing`);
    return resolved;
  });
}

export async function runScriptTool(
  tool: ScriptTool,
  extraArgs: unknown,
  cwd: string,
  timeoutMs = 600_000,
): Promise<string> {
  const command = executable(tool.run[0] ?? "");
  if (!command) throw new Error(`${tool.name}: a relative or unavailable script is rejected`);
  if (extraArgs !== undefined && (!tool.args || !Array.isArray(extraArgs) || extraArgs.some((arg) => typeof arg !== "string"))) {
    throw new Error(`${tool.name}: extra arguments must be an array of strings and args: true`);
  }
  const child = Bun.spawn([command, ...tool.run.slice(1), ...((extraArgs as string[] | undefined) ?? [])], {
    cwd,
    env: process.env,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    detached: true,
  });
  const timer = setTimeout(() => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Already exited.
    }
  }, timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      limitedOutput(child.stdout),
      limitedOutput(child.stderr),
      child.exited,
    ]);
    const output = `${stdout}${stderr ? `${stdout ? "\n" : ""}${stderr}` : ""}`;
    if (code !== 0) throw new Error(`${tool.name} exited ${code}: ${output}`);
    return output;
  } finally {
    clearTimeout(timer);
  }
}

export async function importConnections(home = homedir()): Promise<{
  connections: Record<string, McpConnection>;
  warnings: string[];
}> {
  const connections: Record<string, McpConnection> = {};
  const warnings: string[] = [];
  const claude = await jsonFile(`${home}/.claude.json`);
  importMap(claude?.mcpServers, connections, warnings, "claude");
  const codex = await textFile(`${home}/.codex/config.toml`);
  if (codex) importMap((Bun.TOML.parse(codex) as Record<string, unknown>).mcp_servers, connections, warnings, "codex");
  const opencode = await jsonFile(`${home}/.config/opencode/opencode.json`);
  if (isRecord(opencode?.mcp)) {
    for (const [name, value] of Object.entries(opencode.mcp)) {
      if (!isRecord(value)) continue;
      if (value.type === "local" && Array.isArray(value.command)) {
        const [command, ...args] = value.command;
        if (typeof command === "string") {
          connections[name] = cleanConnection(name, {
            name,
            command,
            args: args.filter((arg): arg is string => typeof arg === "string"),
            env: isRecord(value.environment) ? value.environment : {},
          }, warnings);
        }
      } else if (value.type === "remote" && typeof value.url === "string") {
        connections[name] = cleanConnection(name, {
          name,
          url: value.url,
          headers: isRecord(value.headers) ? value.headers : {},
        }, warnings);
      }
    }
  }
  return { connections, warnings };
}

export async function messageContent(
  message: string,
  cwd: string,
  imageAllowed: boolean,
): Promise<ContentBlock[]> {
  const blocks: ContentBlock[] = [];
  const attachments = [...message.matchAll(/@([^\s@]+)/g)];
  let text = message;
  for (const attachment of attachments) {
    const name = attachment[1];
    if (!name) continue;
    const path = resolve(cwd, name);
    if (!existsSync(path)) continue;
    text = text.replace(attachment[0], "").trim();
    const mimeType = mime(path);
    if (imageAllowed && mimeType.startsWith("image/")) {
      blocks.push({ type: "image", data: Buffer.from(await Bun.file(path).arrayBuffer()).toString("base64"), mimeType });
    } else {
      blocks.push({ type: "resource_link", uri: `file://${path}`, name: name.split("/").at(-1) ?? name, mimeType });
    }
  }
  return [{ type: "text", text }, ...blocks];
}

function executable(command: string): string | undefined {
  if (command.startsWith("~/")) return `${homedir()}/${command.slice(2)}`;
  if (isAbsolute(command)) return command;
  if (command.includes("/")) return undefined;
  return Bun.which(command) ?? undefined;
}

function interpolateHeaders(headers: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

function importMap(
  map: unknown,
  connections: Record<string, McpConnection>,
  warnings: string[],
  source: string,
): void {
  if (!isRecord(map)) return;
  for (const [name, value] of Object.entries(map)) {
    if (!isRecord(value)) continue;
    const connection: McpConnection = {
      name,
      command: typeof value.command === "string" ? value.command : undefined,
      args: Array.isArray(value.args) ? value.args.filter((arg): arg is string => typeof arg === "string") : [],
      env: isRecord(value.env) ? value.env as Record<string, string> : {},
      url: typeof value.url === "string" ? value.url : undefined,
      headers: isRecord(value.headers) ? value.headers as Record<string, string> : {},
    };
    connections[name] = cleanConnection(name, connection, warnings);
    if (connections[name]) warnings.push(`${source}/${name}: review before enabling`);
  }
}

function cleanConnection(name: string, connection: McpConnection, warnings: string[]): McpConnection {
  const env = Object.fromEntries(Object.entries(connection.env ?? {}).map(([key]) => [key, placeholder(key)]));
  const headers = Object.fromEntries(Object.entries(connection.headers ?? {}).map(([key]) => [key, placeholder(key)]));
  let redactNext = false;
  const args = (connection.args ?? []).map((argument, index) => {
    const secretFlag = /^--?[a-z0-9_-]*(?:token|secret|api[_-]?key|password|signature)[a-z0-9_-]*$/i.test(argument);
    if (secretFlag && !redactNext) {
      redactNext = true;
      return argument;
    }
    if (redactNext || looksSecret(argument)) {
      warnings.push(`${name}: redacted a secret-looking argument`);
      redactNext = false;
      return `\${ARG_${index + 1}}`;
    }
    return argument;
  });
  let url = connection.url;
  if (url && looksSecret(url)) {
    warnings.push(`${name}: redacted a secret-looking URL`);
    url = "${URL}";
  }
  return { ...connection, args, env, headers, url };
}

function looksSecret(value: string): boolean {
  return /(?:token|secret|api[_-]?key|bearer|password|signature|sig=|sk-[a-z0-9])/i.test(value);
}

function placeholder(name: string): string {
  return `\${${name.replace(/[^A-Za-z0-9_]/g, "_").toUpperCase()}}`;
}

async function jsonFile(path: string): Promise<Record<string, any> | undefined> {
  const text = await textFile(path);
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function textFile(path: string): Promise<string | undefined> {
  return readFile(path, "utf8").catch(() => undefined);
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function mime(path: string): string {
  const extension = path.split(".").at(-1)?.toLowerCase();
  return ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", txt: "text/plain", md: "text/markdown", json: "application/json" } as Record<string, string>)[extension ?? ""] ?? "application/octet-stream";
}

async function limitedOutput(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let output = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (output.length < 50_000) output += decoder.decode(value, { stream: true });
  }
  output += decoder.decode();
  return output.slice(0, 50_000);
}
