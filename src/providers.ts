import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";

export const providerNames = [
  "claude",
  "codex",
  "antigravity",
  "opencode",
] as const;
export type ProviderName = (typeof providerNames)[number];

export type ProviderDefinition = {
  name: ProviderName;
  executable: string;
  start: (adapterDirectory: string) => string[];
  environment: (executable: string, cwd: string, access?: "read" | "edit") => Record<string, string>;
  requiredMode: string;
  skipModeSet?: boolean;
  runsCommandsWithoutAsking?: boolean;
  loginCommand: string;
};

export const OPENCODE_CONFIG = {
  default_agent: "quietcrew",
  agents: {
    quietcrew: {
      mode: "primary",
      permissions: [
        { action: "*", resource: "*", effect: "ask" },
        { action: "read", resource: "*", effect: "allow" },
        { action: "read", resource: "*.env", effect: "ask" },
        { action: "read", resource: "*.env.*", effect: "ask" },
        { action: "glob", resource: "*", effect: "allow" },
        { action: "grep", resource: "*", effect: "allow" },
        { action: "subagent", resource: "*", effect: "deny" },
        { action: "external_directory", resource: "*", effect: "ask" },
      ],
    },
  },
} as const;

export function codexConfig(cwd: string, access: "read" | "edit" = "edit") {
  return {
    approvals_reviewer: "user",
    sandbox_mode: access === "read" ? "read-only" : "workspace-write",
    projects: {
      [cwd]: { trust_level: "untrusted" },
    },
  } as const;
}

export const providers: Record<ProviderName, ProviderDefinition> = {
  claude: {
    name: "claude",
    executable: "claude",
    start: (adapters) => [join(adapters, "node_modules/.bin/claude-agent-acp")],
    environment: (executable, _cwd) => ({ CLAUDE_CODE_EXECUTABLE: executable }),
    requiredMode: "default",
    loginCommand: "claude auth login",
  },
  codex: {
    name: "codex",
    executable: "codex",
    start: (adapters) => [join(adapters, "node_modules/.bin/codex-acp")],
    environment: (executable, cwd, access = "edit") => ({
      CODEX_PATH: executable,
      CODEX_CONFIG: JSON.stringify(codexConfig(cwd, access)),
    }),
    requiredMode: "workspace-write",
    skipModeSet: true,
    loginCommand: "codex login",
  },
  antigravity: {
    name: "antigravity",
    executable: "agy",
    start: () => ["agy", "acp"],
    environment: () => ({}),
    requiredMode: "default",
    runsCommandsWithoutAsking: true,
    loginCommand: "agy login",
  },
  opencode: {
    name: "opencode",
    executable: "opencode",
    start: () => ["opencode", "acp"],
    environment: () => ({
      OPENCODE_CONFIG_CONTENT: JSON.stringify(OPENCODE_CONFIG),
    }),
    requiredMode: "quietcrew",
    loginCommand: "opencode auth login",
  },
};

export function dataDirectory(env = process.env): string {
  return join(
    env.XDG_DATA_HOME || join(homedir(), ".local", "share"),
    "quietcrew",
  );
}

export function adapterDirectory(env = process.env): string {
  return join(dataDirectory(env), "adapters");
}

export async function installAdapters(env = process.env): Promise<string> {
  const directory = adapterDirectory(env);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(
    join(directory, "package.json"),
    `${JSON.stringify(
      {
        name: "quietcrew-adapters",
        private: true,
        type: "module",
        dependencies: {
          "@agentclientprotocol/claude-agent-acp": "0.120.1",
          "@agentclientprotocol/codex-acp": "2.18.0",
        },
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
  const result = Bun.spawnSync(
    ["npm", "install", "--omit=optional", "--save-exact"],
    { cwd: directory, env, stdout: "pipe", stderr: "pipe" },
  );
  if (result.exitCode !== 0) {
    throw new Error(`Adapter installation failed: ${result.stderr.toString()}`);
  }
  return directory;
}

export async function adapterMinimums(directory = adapterDirectory()): Promise<{
  claude: string;
  codex: string;
}> {
  const claudePackage = JSON.parse(
    await readFile(
      join(
        directory,
        "node_modules/@agentclientprotocol/claude-agent-acp/package.json",
      ),
      "utf8",
    ),
  ) as { minimumClaudeCodeVersion: string };
  const codexPackage = JSON.parse(
    await readFile(
      join(
        directory,
        "node_modules/@agentclientprotocol/codex-acp/package.json",
      ),
      "utf8",
    ),
  ) as { minimumCodexVersion: string };
  return {
    claude: claudePackage.minimumClaudeCodeVersion,
    codex: codexPackage.minimumCodexVersion,
  };
}

export function providerCommand(
  name: ProviderName,
  adapters = adapterDirectory(),
  cwd: string,
  access: "read" | "edit" = "edit",
): { command: string[]; env: Record<string, string> } {
  const definition = providers[name];
  const executable = Bun.which(definition.executable);
  if (!executable) throw new Error(`${definition.executable} is not installed`);
  return {
    command: definition.start(adapters),
    env: definition.environment(executable, cwd, access),
  };
}

export async function cliModels(name: ProviderName): Promise<string[]> {
  if (name !== "antigravity" && name !== "opencode") return [];
  const command = name === "antigravity" ? ["agy", "models"] : ["opencode", "models"];
  const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(`${command.join(" ")} failed: ${result.stderr.toString()}`);
  }
  return result.stdout
    .toString()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^Fetching\b/i.test(line) && !/^ID\s+/i.test(line))
    .map((line) => line.split("\t")[0] ?? line)
    .filter(Boolean);
}

export function apiKeyWarnings(env = process.env): string[] {
  return ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "CODEX_API_KEY"]
    .filter((key) => Boolean(env[key]))
    .map((key) => `${key} is set: usage may be billed to that key instead of the subscription`);
}

export function assertProviderAccess(
  name: ProviderName | (string & {}),
  access: "read" | "edit",
  allowUnsupervised = false,
): void {
  const unsupervised = providerNames.includes(name as ProviderName)
    ? providers[name as ProviderName].runsCommandsWithoutAsking === true
    : true;
  if (access === "edit" && unsupervised && !allowUnsupervised) {
    throw new Error(
      `${name} runs commands without asking; edit tasks require allow_unsupervised: true`,
    );
  }
}

export function versionAtLeast(actual: string, minimum: string): boolean {
  const a = actual.match(/\d+(?:\.\d+)*/)?.[0]?.split(".").map(Number) ?? [];
  const m = minimum.match(/\d+(?:\.\d+)*/)?.[0]?.split(".").map(Number) ?? [];
  for (let index = 0; index < Math.max(a.length, m.length); index += 1) {
    const difference = (a[index] ?? 0) - (m[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}
