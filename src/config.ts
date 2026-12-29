import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { watch as watchFile } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { z } from "zod";
import { providerNames, type ProviderName } from "./providers.ts";

const configSchema = z.object({
  version: z.literal(1),
  coordinator: z.string().default("lead"),
  max_parallel: z.number().int().min(1).max(12).default(3),
  theme: z.string().default("quiet"),
  symbols: z.enum(["unicode", "ascii"]).default("unicode"),
  bell: z.boolean().default(true),
  layout: z.object({
    sidebar: z.enum(["left", "right"]).default("right"),
    density: z.enum(["roomy", "compact"]).default("roomy"),
    show: z.array(z.enum(["status", "model", "limits"])).default(["status", "model", "limits"]),
  }).loose().default({ sidebar: "right", density: "roomy", show: ["status", "model", "limits"] }),
  keys: z.record(z.string(), z.string()).default({}),
  presets: z.record(z.string(), z.unknown()).default({}),
  mcp: z.record(z.string(), z.unknown()).default({}),
  tools: z.record(z.string(), z.unknown()).default({}),
  providers: z.record(z.string(), z.unknown()).default({}),
  projects: z.record(z.string(), z.unknown()).default({}),
  allow_unsupervised: z.boolean().default(false),
  auto_mode: z.boolean().default(false),
}).loose();

const agentSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]*$/),
  about: z.string().min(1),
  provider: z.string().min(1),
  model: z.string().optional(),
  effort: z.string().optional(),
  access: z.enum(["edit", "read"]),
  fallback: z.string().optional(),
  use: z.array(z.string()).default([]),
});

export type QuietcrewConfig = z.infer<typeof configSchema>;
export type AgentConfig = z.infer<typeof agentSchema> & {
  instructions: string;
  path: string;
  hash: string;
  project: boolean;
  warnings: string[];
};
export type ConfigPaths = {
  config: string;
  agents: string;
  themes: string;
  workflows: string;
  state: string;
};

export function configPaths(env = process.env, cwd = process.cwd()): ConfigPaths {
  const config = join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "quietcrew");
  return {
    config: join(config, "config.yaml"),
    agents: join(config, "agents"),
    themes: join(config, "themes"),
    workflows: join(config, "workflows"),
    state: join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "quietcrew"),
  };
}

export function parseConfig(source: string, file = "config.yaml"): QuietcrewConfig {
  let value: unknown;
  try {
    value = Bun.YAML.parse(source);
  } catch (error) {
    throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}. Fix the YAML; the last good settings were kept.`);
  }
  rejectReservedKeys(value, file);
  const result = configSchema.safeParse(value);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`).join("; ");
    throw new Error(`${file}: ${issues}. Fix these fields; the last good settings were kept.`);
  }
  return result.data;
}

export class ConfigLoader {
  current?: QuietcrewConfig;
  error?: string;
  private source = "";

  constructor(readonly file = configPaths().config) {}

  async load(): Promise<QuietcrewConfig | undefined> {
    try {
      this.source = await readFile(this.file, "utf8");
      this.current = parseConfig(this.source, this.file);
      this.error = undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.error = error instanceof Error ? error.message : String(error);
      }
    }
    return this.current;
  }

  async reload(): Promise<QuietcrewConfig | undefined> {
    return this.load();
  }

  watch(onChange: (config: QuietcrewConfig | undefined, error?: string) => void): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watcher = watchFile(this.file, { persistent: false }, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void this.reload().then((config) => onChange(config, this.error));
      }, 50);
    });
    return () => {
      if (timer) clearTimeout(timer);
      watcher.close();
    };
  }

  async updateNested(section: "mcp" | "tools" | "presets", name: string, value: unknown): Promise<QuietcrewConfig> {
    if (!this.current) throw new Error("Load a valid config before editing it");
    if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`Invalid ${section} name ${name}`);
    const encoded = JSON.stringify(value);
    const lines = this.source.split("\n");
    // An empty section may be written as "{}" on its own line; entries cannot follow that.
    const empty = lines.findIndex((line, index) => /^\s+\{\}\s*$/.test(line) && new RegExp(`^${section}:\\s*$`).test(lines[index - 1] ?? ""));
    if (empty >= 0) lines.splice(empty, 1);
    const sectionLine = lines.findIndex((line) => new RegExp(`^${section}:`).test(line));
    const sectionEnd = sectionLine < 0 ? lines.length : lines.findIndex((line, index) => index > sectionLine && /^[^\s#][^:]*:/.test(line));
    const end = sectionEnd < 0 ? lines.length : sectionEnd;
    const entry = new RegExp(`^(  ${name}:).*$`);
    let replaced = false;
    for (let index = sectionLine < 0 ? lines.length : sectionLine + 1; index < end; index += 1) {
      if (entry.test(lines[index] ?? "")) {
        lines[index] = `  ${name}: ${encoded}`;
        replaced = true;
        break;
      }
    }
    if (!replaced) {
      if (sectionLine >= 0) {
        if (/\{.*\}/.test(lines[sectionLine] ?? "")) {
          const comment = (lines[sectionLine] ?? "").match(/(\s+#.*)$/)?.[1] ?? "";
          const existing = Object.entries((this.current[section] ?? {}) as Record<string, unknown>)
            .filter(([key]) => key !== name)
            .map(([key, item]) => `  ${key}: ${JSON.stringify(item)}`);
          lines.splice(sectionLine, end - sectionLine, `${section}:${comment}`, ...existing, `  ${name}: ${encoded}`);
        } else {
          lines.splice(end, 0, `  ${name}: ${encoded}`);
        }
      } else {
        lines.push(`${section}:`, `  ${name}: ${encoded}`);
      }
    }
    const updated = lines.join("\n");
    const config = parseConfig(updated, this.file);
    await atomicWrite(this.file, updated);
    this.source = updated;
    this.current = config;
    return config;
  }

  async update(patch: Record<string, string | number | boolean>): Promise<QuietcrewConfig> {
    if (!this.current) throw new Error("Load a valid config before editing it");
    const updated = updateYamlScalars(this.source, patch);
    const config = parseConfig(updated, this.file);
    await atomicWrite(this.file, updated);
    this.source = updated;
    this.current = config;
    return config;
  }
}

export function updateYamlScalars(
  source: string,
  patch: Record<string, string | number | boolean>,
): string {
  const lines = source.split("\n");
  const remaining = new Map(Object.entries(patch));
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index]?.match(/^([a-zA-Z_][a-zA-Z0-9_-]*):(\s*)([^#]*?)(\s*(?:#.*)?)$/);
    if (!match || !remaining.has(match[1] ?? "")) continue;
    const key = match[1]!;
    const value = remaining.get(key)!;
    lines[index] = `${key}:${match[2]}${yamlScalar(value)}${match[4]}`;
    remaining.delete(key);
  }
  for (const [key, value] of remaining) {
    const last = lines.length - 1;
    if (lines[last] === "") lines.splice(last, 0, `${key}: ${yamlScalar(value)}`);
    else lines.push(`${key}: ${yamlScalar(value)}`);
  }
  return lines.join("\n");
}

export function parseAgentFile(
  source: string,
  path: string,
  options: { project: boolean; globalNames?: Set<string> },
): AgentConfig {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) throw new Error(`${path}: add a YAML frontmatter block between --- lines`);
  let data: unknown;
  try {
    data = Bun.YAML.parse(match[1] ?? "");
  } catch (error) {
    throw new Error(`${path}: invalid YAML frontmatter: ${error instanceof Error ? error.message : String(error)}`);
  }
  rejectReservedKeys(data, path);
  if (options.project && data && typeof data === "object" && !Array.isArray(data)) {
    for (const key of ["command", "providers"]) {
      if (key in data) throw new Error(`${path}: project agents cannot set ${key}`);
    }
  }
  const parsed = agentSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(`${path}: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
  }
  const value = parsed.data;
  const warnings: string[] = [];
  if (options.project) {
    if (!providerNames.includes(value.provider as ProviderName)) {
      throw new Error(`${path}: project agents must use a built-in provider`);
    }
    for (const key of ["use", "fallback"] as const) {
      if (data && typeof data === "object" && key in data) {
        warnings.push(`${path}: ignored project-agent ${key}`);
        if (key === "use") value.use = [];
        else delete value.fallback;
      }
    }
    if (options.globalNames?.has(value.name)) {
      warnings.push(`${path}: global agent ${value.name} wins; project agent ignored`);
    }
  }
  return {
    ...value,
    instructions: match[2] ?? "",
    path,
    hash: createHash("sha256").update(source).digest("hex"),
    project: options.project,
    warnings,
  };
}

export async function loadAgents(cwd = process.cwd(), env = process.env): Promise<{
  agents: AgentConfig[];
  warnings: string[];
}> {
  const paths = configPaths(env, cwd);
  const global = await agentFiles(paths.agents, false);
  const names = new Set(global.map((agent) => agent.name));
  const project = await agentFiles(join(cwd, ".quietcrew", "agents"), true, names);
  return {
    agents: [...global, ...project.filter((agent) => !names.has(agent.name))],
    warnings: [...global, ...project].flatMap((agent) => agent.warnings),
  };
}

async function agentFiles(directory: string, project: boolean, globalNames?: Set<string>): Promise<AgentConfig[]> {
  const files = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const agents: AgentConfig[] = [];
  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith(".md")) continue;
    const path = join(directory, file.name);
    agents.push(parseAgentFile(await readFile(path, "utf8"), path, { project, globalNames }));
  }
  return agents;
}

export async function projectAgentApproved(agent: AgentConfig, stateRoot = configPaths().state): Promise<boolean> {
  const file = join(stateRoot, "project-agents.json");
  const approvals = JSON.parse(await readFile(file, "utf8").catch(() => "{}")) as Record<string, string>;
  return approvals[agent.path] === agent.hash;
}

export async function approveProjectAgent(agent: AgentConfig, stateRoot = configPaths().state): Promise<boolean> {
  const file = join(stateRoot, "project-agents.json");
  const approvals = JSON.parse(await readFile(file, "utf8").catch(() => "{}")) as Record<string, string>;
  const key = `${agent.path}`;
  if (approvals[key] === agent.hash) return false;
  approvals[key] = agent.hash;
  await atomicWrite(file, `${JSON.stringify(approvals, null, 2)}\n`);
  return true;
}

export async function updateAgentFile(agent: AgentConfig): Promise<void> {
  const source = await readFile(agent.path, "utf8");
  const match = source.match(/^(---\r?\n)([\s\S]*?)(\r?\n---\r?\n?)([\s\S]*)$/);
  if (!match) throw new Error(`${agent.path}: cannot safely update frontmatter`);
  let frontmatter = updateYamlScalars(match[2] ?? "", {
    about: agent.about,
    provider: agent.provider,
    access: agent.access,
    ...(agent.model ? { model: agent.model } : {}),
    ...(agent.effort ? { effort: agent.effort } : {}),
    ...(agent.fallback ? { fallback: agent.fallback } : {}),
  });
  if (!agent.fallback) frontmatter = frontmatter.replace(/^fallback:.*(?:\r?\n|$)/m, "");
  const use = `use: [${agent.use.join(", ")}]`;
  const lines = frontmatter.split("\n");
  const useLine = lines.findIndex((line) => /^use:/.test(line));
  if (useLine >= 0) {
    let end = useLine + 1;
    while (end < lines.length && /^\s/.test(lines[end] ?? "")) end += 1;
    lines.splice(useLine, end - useLine, use);
    frontmatter = lines.join("\n");
  } else {
    frontmatter = `${frontmatter.trimEnd()}\n${use}\n`;
  }
  await atomicWrite(agent.path, `${match[1]}${frontmatter}${match[3]}${agent.instructions}`);
}

export async function saveAgentFile(agent: AgentConfig, env = process.env): Promise<void> {
  const paths = configPaths(env);
  const { path: _path, hash: _hash, project: _project, warnings: _warnings, instructions, ...frontmatter } = agent;
  const yaml = Bun.YAML.stringify(frontmatter, null, 2);
  await atomicWrite(
    join(paths.agents, `${agent.name}.md`),
    `---\n${yaml}${yaml.endsWith("\n") ? "" : "\n"}---\n${instructions}`,
  );
}

export async function saveInitialConfig(
  config: QuietcrewConfig,
  agents: AgentConfig[],
  env = process.env,
): Promise<void> {
  const paths = configPaths(env);
  await atomicWrite(paths.config, Bun.YAML.stringify(config, null, 2));
  for (const agent of agents) await saveAgentFile(agent, env);
}

export async function atomicWrite(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await writeFile(temporary, content, { mode: 0o600 });
  await rename(temporary, path);
}

function yamlScalar(value: string | number | boolean): string {
  if (typeof value !== "string") return String(value);
  if (/^[A-Za-z_][A-Za-z0-9_./-]*$/.test(value) && !/^(?:true|false|null|yes|no|on|off)$/i.test(value)) {
    return value;
  }
  return JSON.stringify(value);
}

function rejectReservedKeys(value: unknown, file: string): void {
  if (!value || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value)) {
    if (["__proto__", "prototype", "constructor"].includes(key)) {
      throw new Error(`${file}: reserved key ${key} is not allowed`);
    }
    rejectReservedKeys(nested, file);
  }
}
