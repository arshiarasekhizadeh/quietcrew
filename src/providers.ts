import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { AcpSession } from "./acp.ts";
import { configPaths, saveInitialConfig, parseConfig, ConfigLoader, type AgentConfig, type QuietcrewConfig } from "./config.ts";

export type ProviderUsage = {
  provider: string;
  label: string;
  used?: number;
  remaining?: number;
  limit?: number;
  unit?: string;
  percentRemaining?: number;
  resetsAt?: string;
  resetText?: string;
  error?: string;
};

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
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    throw new Error(`${command.join(" ")} failed: ${stderr}`);
  }
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^Fetching\b/i.test(line) && !/^ID\s+/i.test(line))
    .map((line) => line.split("\t")[0] ?? line)
    .filter(Boolean);
}

export type ProviderCatalog = {
  models: string[];
  labels?: Record<string, string>;
  effort?: string;
  efforts?: string[];
};

export async function loadProviderCatalog(name: ProviderName, cwd: string): Promise<ProviderCatalog> {
  const { command, env } = providerCommand(name, adapterDirectory(), cwd, "read");
  const session = await AcpSession.start({
    command,
    cwd,
    env,
    stderrPath: join(tmpdir(), `quietcrew-${name}-models.log`),
    onPermission: () => "deny",
  });
  try {
    await session.listOptions();
    // Without session/options the only reliable list is the one a session offers; CLI names can differ.
    if (!session.modelOptions.length) await session.newSession();
    const options = session.modelOptions;
    const models = options.length ? options.map((model) => model.id) : await cliModels(name);
    const labels = Object.fromEntries(options.map((model) => [model.id, model.label]));
    return { models, labels, effort: session.selectedConfig.effort, efforts: session.efforts };
  } finally {
    await session.dispose();
  }
}

export function detectInstalledProviders(which = Bun.which): ProviderName[] {
  return providerNames.filter((name) => Boolean(which(providers[name].executable)));
}

const teamPreferences = [
  { name: "lead", provider: "claude" as ProviderName, access: "read" as const, purpose: "Coordinates the crew" },
  { name: "builder", provider: "codex" as ProviderName, access: "edit" as const, purpose: "General code" },
  { name: "gameplay", provider: "codex" as ProviderName, access: "edit" as const, purpose: "Game code" },
  { name: "artist", provider: "antigravity" as ProviderName, access: "edit" as const, purpose: "Shaders, effects and Blender scripts" },
  { name: "reviewer", provider: "claude" as ProviderName, access: "read" as const, purpose: "Reviews work from other vendors" },
  { name: "scout", provider: "opencode" as ProviderName, access: "read" as const, purpose: "Research" },
];

export function proposeTeam(
  installed: ProviderName[],
  catalogs: Partial<Record<ProviderName, ProviderCatalog>>,
): AgentConfig[] {
  if (!installed.length) return [];
  return teamPreferences.flatMap((role) => {
    const provider = installed.includes(role.provider) ? role.provider : installed[0]!;
    const model = catalogs[provider]?.models[0];
    if (!model) return [];
    const unsupervised = providers[provider].runsCommandsWithoutAsking === true;
    const access = unsupervised ? "read" : role.access;
    return [{
      name: role.name,
      about: role.purpose,
      provider,
      model,
      effort: catalogs[provider]?.effort,
      access,
      fallback: undefined,
      use: [],
      instructions: role.purpose,
      path: join(configPaths().agents, `${role.name}.md`),
      hash: "",
      project: false,
      warnings: provider === "opencode" ? [openCodeModelWarning(model)].filter(Boolean) : [],
    } satisfies AgentConfig];
  });
}

export function openCodeModelWarning(model: string): string {
  if (model.startsWith("ollama/")) return "";
  const provider = model.split("/")[0];
  if (model.includes("free") || provider !== "opencode") return "This model sends your code to another company";
  return "";
}

export async function firstRunSetup(options: {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  installed?: ProviderName[];
  catalogs?: Partial<Record<ProviderName, ProviderCatalog>>;
  install?: boolean;
  confirm: (team: AgentConfig[]) => Promise<boolean>;
}): Promise<{ saved: boolean; team: AgentConfig[]; config: QuietcrewConfig }> {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const installed = options.installed ?? detectInstalledProviders();
  if (options.install !== false && (installed.includes("claude") || installed.includes("codex"))) {
    await installAdapters(env);
  }
  const catalogs = options.catalogs ?? Object.fromEntries(await Promise.all(
    installed.map(async (name) => [name, await loadProviderCatalog(name, cwd)]),
  ));
  const team = proposeTeam(installed, catalogs);
  const config = parseConfig("version: 1\n");
  if (!(await options.confirm(team))) return { saved: false, team, config };
  await saveInitialConfig(config, team, env);
  return { saved: true, team, config };
}

export async function doctorReport(options: {
  env?: NodeJS.ProcessEnv;
  installed?: ProviderName[];
} = {}): Promise<string[]> {
  const env = options.env ?? process.env;
  const installed = options.installed ?? detectInstalledProviders();
  const lines = installed.length
    ? installed.map((name) => `${name}: CLI detected`)
    : ["No supported provider CLIs detected. Quietcrew --demo still works."];
  lines.push(...apiKeyWarnings(env));
  const loader = new ConfigLoader(configPaths(env).config);
  await loader.load();
  if (loader.error) lines.push(`Config: ${loader.error}`);
  else if (loader.current) lines.push("Config: valid");
  else lines.push("Config: not created; first run required");
  lines.push("Antigravity: read-only by default; edit requires allow_unsupervised: true");
  return lines;
}

export function apiKeyWarnings(env = process.env): string[] {
  return ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "CODEX_API_KEY"]
    .filter((key) => Boolean(env[key]))
    .map((key) => `${key} is set: usage may be billed to that key instead of the subscription`);
}

export async function providerUsage(
  name: ProviderName,
  cwd: string,
  adapters = adapterDirectory(),
): Promise<ProviderUsage[]> {
  if (name === "opencode") return [{ provider: name, label: "OpenCode", error: "not reported" }];
  if (name === "antigravity") {
    const child = Bun.spawn(["agy", "usage", "--json"], { stdout: "pipe", stderr: "pipe" });
    const [stdout, , code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0) return [{ provider: name, label: "Antigravity", error: "usage unavailable" }];
    return normalizeUsage(name, JSON.parse(stdout));
  }
  const { command, env } = providerCommand(name, adapters, cwd, "read");
  const session = await AcpSession.start({
    command,
    cwd,
    env,
    stderrPath: join(tmpdir(), `quietcrew-${name}-quota.log`),
    onPermission: () => "deny",
  });
  try {
    // Claude reads subscription usage through a live query; before session/new
    // its ACP quota snapshot is always empty.
    if (name === "claude") await session.newSession();
    const raw = await session.quotaStatus();
    return raw === undefined
      ? [{ provider: name, label: name, error: "not reported" }]
      : normalizeUsage(name, raw);
  } finally {
    await session.dispose();
  }
}

export function normalizeUsage(provider: ProviderName, raw: unknown): ProviderUsage[] {
  const entries = usageEntries(raw);
  const normalized = entries.map((entry, index) => usageEntry(provider, entry, index));
  if (normalized.length) return normalized;
  const emptyPools = isRecord(raw) && Array.isArray(raw.pools) && raw.pools.length === 0;
  return [{
    provider,
    label: provider,
    error: emptyPools ? "no active limits reported" : "quota format not recognized",
  }];
}

function usageEntries(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw.filter(isRecord);
  if (!isRecord(raw)) return [];
  if (Array.isArray(raw.pools)) {
    return raw.pools.flatMap((pool) => {
      if (!isRecord(pool) || !Array.isArray(pool.meters)) return [];
      return pool.meters.filter(isRecord).map((meter) => ({
        poolLabel: stringField(pool, ["label"]),
        ...meter,
      }));
    });
  }
  if (isRecord(raw.command) && isRecord(raw.command.data) && Array.isArray(raw.command.data.groups)) {
    return raw.command.data.groups.flatMap((group) => {
      if (!isRecord(group) || !Array.isArray(group.buckets)) return [];
      return group.buckets.filter(isRecord).map((bucket) => ({
        groupLabel: stringField(group, ["name"]),
        ...bucket,
      }));
    });
  }
  for (const key of ["quotas", "limits", "usage", "rateLimits", "rate_limits"]) {
    const value = raw[key];
    if (Array.isArray(value)) return value.filter(isRecord);
    if (isRecord(value)) return [value];
  }
  return [raw];
}

function usageEntry(provider: ProviderName, raw: Record<string, unknown>, index: number): ProviderUsage {
  const window = stringField(raw, ["window"]);
  const group = stringField(raw, ["groupLabel", "poolLabel"]);
  const label = stringField(raw, ["label", "name", "type"])
    ?? (group && window ? `${group} ${window}` : window ?? `${provider} ${index + 1}`);
  const remaining = numberField(raw, ["remaining", "remainingRequests", "remainingTokens", "creditsRemaining", "remaining_requests", "remaining_tokens"]);
  const used = numberField(raw, ["used", "usedRequests", "usedTokens", "creditsUsed", "used_requests", "used_tokens"]);
  const limit = numberField(raw, ["limit", "total", "maximum", "max", "requestLimit", "tokenLimit"]);
  const usedPercent = numberField(raw, ["usedPercent", "used_percent"]);
  const remainingFraction = numberField(raw, ["remaining_fraction"]);
  const percentRemaining = numberField(raw, ["percentRemaining", "remainingPercent", "remainingPercentage", "remaining_percentage"])
    ?? (remainingFraction !== undefined ? remainingFraction * 100 : undefined)
    ?? (usedPercent !== undefined ? 100 - usedPercent : undefined)
    ?? (numberField(raw, ["utilization"]) !== undefined ? 100 - numberField(raw, ["utilization"])! : undefined);
  const resetsAt = stringField(raw, ["resetsAt", "resetAt", "reset", "resets_at", "reset_at", "reset_time"]);
  const resetSeconds = numberField(raw, ["resetInSeconds", "resetAfterSeconds", "reset_in_seconds"]);
  return {
    provider,
    label,
    used,
    remaining,
    limit,
    unit: stringField(raw, ["unit", "units"]),
    percentRemaining,
    resetsAt,
    resetText: resetSeconds !== undefined ? `resets in ${Math.ceil(resetSeconds / 60)} min` : stringField(raw, ["resetText", "resetDescription"]),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function numberField(raw: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) if (typeof raw[key] === "number") return raw[key] as number;
  return undefined;
}

function stringField(raw: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) if (typeof raw[key] === "string") return raw[key] as string;
  return undefined;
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
