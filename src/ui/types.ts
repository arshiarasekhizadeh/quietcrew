import type { ScheduledTask } from "../scheduler.ts";
import type { ProviderUsage } from "../providers.ts";

export type AgentStatus = "idle" | "running" | "waiting" | "done" | "needs you" | "stopped";

export type AgentRole = {
  name: string;
  purpose: string;
  provider: string;
  model: string;
  effort: string;
  access: "read" | "edit";
  status: AgentStatus;
  activity?: string;
};

export type PlanTask = {
  id: string;
  title: string;
  agent: string;
  mode: "read" | "edit";
  after: string[];
  use: string[];
  instructions: string;
  model?: string;
  effort?: string;
};

export type Plan = {
  title: string;
  tasks: PlanTask[];
};

export type ChatItem = {
  id: number;
  author: "you" | "lead" | "quietcrew";
  text: string;
};

export type ModelChoice = {
  provider: string;
  id: string;
  efforts: string[];
};

export type ModelCatalog = Record<string, ModelChoice[]>;

export type UsageLimit = ProviderUsage;

export type Backend = {
  send(message: string, onChunk: (text: string) => void): Promise<string>;
  cancel(): Promise<void>;
  models(): Promise<ModelCatalog>;
  usage?(): Promise<UsageLimit[]>;
  run?(plan: Plan, onChange: (tasks: ScheduledTask[]) => void): Promise<ScheduledTask[]>;
  dispose(): Promise<void>;
};

export type AppProps = {
  backend: Backend;
  projectName?: string;
  branch?: string;
  initialTheme?: string;
  onExit?: () => void;
};
