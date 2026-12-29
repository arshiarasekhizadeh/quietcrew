import type { ScheduledTask } from "../scheduler.ts";
import type { ProviderUsage } from "../providers.ts";
import type { StoredRun } from "../store.ts";
import type { AgentConfig } from "../config.ts";

export type AgentStatus = "idle" | "running" | "waiting" | "done" | "needs you" | "stopped";

export type AgentRole = {
  name: string;
  purpose: string;
  provider: string;
  model?: string;
  effort?: string;
  access: "read" | "edit";
  status: AgentStatus;
  activity?: string;
  instructions?: string;
  fallback?: string;
  use?: string[];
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
  label?: string;
  efforts: string[];
};

export type ModelCatalog = Record<string, ModelChoice[]>;

export type UsageLimit = ProviderUsage;

export type ConnectionInfo = {
  name: string;
  about: string;
  kind: "mcp" | "script";
  warning?: string;
};

export type PermissionPresentation = {
  id: string;
  title: string;
  command: string;
  canRun: boolean;
  respond(choice: "allow" | "run" | "deny"): void;
};

export type Backend = {
  send(message: string, onChunk: (text: string) => void): Promise<string>;
  cancel(): Promise<void>;
  models(): Promise<ModelCatalog>;
  team?(): AgentRole[];
  projectApprovals?(): AgentConfig[];
  approveProject?(agent: AgentConfig): Promise<void>;
  updateTeam?(team: AgentRole[]): Promise<void>;
  setTheme?(theme: string): Promise<void>;
  autoMode?(): boolean;
  setAutoMode?(enabled: boolean): Promise<void>;
  setPermissionHandler?(handler: (request: PermissionPresentation) => void): void;
  setEventHandler?(handler: (text: string) => void): void;
  usage?(): Promise<UsageLimit[]>;
  agentTranscript?(agent: string): string;
  sendToAgent?(agent: string, message: string, onChunk: (text: string) => void): Promise<string>;
  recover?(taskId: string): Promise<void>;
  connections?(): Promise<ConnectionInfo[]>;
  importConnections?(): Promise<ConnectionInfo[]>;
  run?(plan: Plan, onChange: (tasks: ScheduledTask[]) => void, continueDirty?: boolean): Promise<ScheduledTask[]>;
  summarize?(): Promise<string>;
  canFallback?(taskId: string): boolean;
  fallback?(taskId: string): Promise<void>;
  retry?(taskId: string): Promise<void>;
  skip?(taskId: string): Promise<void>;
  diff?(): Promise<string>;
  apply?(): Promise<void>;
  discard?(): Promise<void>;
  runs?(): Promise<StoredRun[]>;
  openRun?(run: StoredRun): Promise<void>;
  workflows?(): Promise<string[]>;
  saveWorkflow?(name: string, plan: Plan): Promise<void>;
  loadWorkflow?(name: string): Promise<Plan>;
  dispose(): Promise<void>;
};

export type AppProps = {
  backend: Backend;
  projectName?: string;
  cwd?: string;
  branch?: string;
  initialTheme?: string;
  onExit?: () => void;
};
